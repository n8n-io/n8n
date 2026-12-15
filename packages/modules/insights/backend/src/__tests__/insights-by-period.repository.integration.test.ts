import { DatabaseConfig, GlobalConfig } from '@n8n/config';
import {
	createTeamProject,
	createWorkflow,
	linkUserToProject,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import type { Project, User, WorkflowEntity } from '@n8n/db';
import {
	DbConnectionOptions,
	DbLockService,
	SharedWorkflowRepository,
	TransactionRunner,
} from '@n8n/db';
import { Container } from '@n8n/di';
import type { EntityManager, QueryRunner, SelectQueryBuilder } from '@n8n/typeorm';
import { DataSource } from '@n8n/typeorm';
import { sleep } from '@n8n/utils/sleep';
import { DateTime } from 'luxon';

import {
	createCompactedInsightsEvent,
	createMetadata,
	createRawInsightsEvent,
} from '../testing/db-utils';
import { InsightsByPeriod } from '../insights-by-period.entity';
import {
	type InsightsAccessFilter,
	InsightsByPeriodRepository,
} from '../insights-by-period.repository';
import { InsightsConfig } from '../insights.config';
import { InsightsRaw } from '../insights-raw.entity';
import { PeriodUnitToNumber, TypeToNumber } from '../insights-shared';
import { createMember } from './test-users';

const isPostgres = Container.get(GlobalConfig).database.type === 'postgresdb';

/** Hold the source locks until the second connection issues its write. */
function pauseFirstTransactionAfterRead(manager: EntityManager) {
	let reached!: (trx: EntityManager) => void;
	let resume!: () => void;
	const reachedPromise = new Promise<EntityManager>((resolve) => (reached = resolve));
	const resumePromise = new Promise<void>((resolve) => (resume = resolve));
	const transaction = manager.transaction.bind(manager);
	let intercepted = false;
	const pausingTransaction = async (run: (trx: EntityManager) => Promise<unknown>) => {
		if (intercepted) return await transaction(run);
		intercepted = true;
		return await transaction(async (trx) => {
			const query = trx.query.bind(trx);
			vi.spyOn(trx, 'query').mockImplementation(async (sql: string, parameters?: unknown[]) => {
				const result: unknown = await query(sql, parameters);
				if (sql.includes('CREATE TEMPORARY TABLE')) {
					reached(trx);
					await resumePromise;
				}
				return result;
			});
			return await run(trx);
		});
	};
	const spy = vi
		.spyOn(manager, 'transaction')
		.mockImplementation(pausingTransaction as typeof manager.transaction);
	return { reached: reachedPromise, resume, restore: () => spy.mockRestore() };
}

describe('InsightsByPeriodRepository', () => {
	beforeAll(async () => {
		await testModules.loadModules(['insights'], {
			insights: async () => await import('../insights.module.js'),
		});
		await testDb.init();
	});

	describe('getInsightsByTime', () => {
		test.each([
			'2023-10-01T00:00:00Z',
			'2023-10-01T00:00:00.000Z',
			'2023-10-01T00:00:00+00:00',
			'2023-10-01T00:00:00.000+00:00',
			'2023-10-01 00:00:00',
			'2023-10-01 00:00:00.000',
			'2023-10-01 00:00:00+00',
			'2023-10-01 00:00:00-02',
			'2023-10-01 00:00:00-00',
		])(
			'should parse correctly valid date %s when calling insights by time',
			async (periodStart) => {
				// ARRANGE
				const insightsByPeriodRepository = Container.get(InsightsByPeriodRepository);

				// Mock the manager.queryBuilder.getRawMany to return a mocked value
				const mockResult = [{ periodStart, runTime: 0, succeeded: 0, failed: 0, timeSaved: 0 }];

				const queryBuilderMock = {
					addCommonTableExpression: vi.fn().mockReturnThis(),
					select: vi.fn().mockReturnThis(),
					innerJoin: vi.fn().mockReturnThis(),
					where: vi.fn().mockReturnThis(),
					andWhere: vi.fn().mockReturnThis(),
					groupBy: vi.fn().mockReturnThis(),
					orderBy: vi.fn().mockReturnThis(),
					getRawMany: vi.fn().mockResolvedValue(mockResult),
				};

				vi.spyOn(Container.get(DataSource).manager, 'createQueryBuilder').mockReturnValueOnce(
					queryBuilderMock as unknown as SelectQueryBuilder<InsightsByPeriod>,
				);

				const result = await insightsByPeriodRepository.getInsightsByTime(
					{
						startDate: new Date('2023-10-01T00:00:00Z'),
						endDate: new Date('2023-10-02T00:00:00Z'),
						periodUnit: 'day',
						insightTypes: ['success', 'failure', 'time_saved_min'],
					},
					{},
				);

				// ASSERT
				expect(result[0]?.periodStart).not.toBeNull();
				expect(new Date(result[0]?.periodStart).toString()).not.toBe('Invalid Date');
			},
		);
	});

	describe('getInsightsByTime timezone-aware bucketing (LIGO-808)', () => {
		// Some tests query without a projectId, so rows from other tests must not stay in the table
		beforeEach(async () => {
			await testDb.truncate(['InsightsByPeriod', 'InsightsMetadata', 'WorkflowEntity', 'Project']);
		});

		test('groups a caller-local day into a single bucket instead of splitting it across the UTC day boundary', async () => {
			// ARRANGE
			const insightsByPeriodRepository = Container.get(InsightsByPeriodRepository);
			const project = await createTeamProject();
			const workflow = await createWorkflow({ nodes: [] }, project);
			await createMetadata(workflow);

			// Far enough in the past to land unambiguously in the "past range" branch of the date
			// range CTE, and within Berlin summer time (UTC+2) so local midnight is 22:00 UTC the
			// previous day - the case that previously produced an extra prior-day chart bar.
			const localDayStart = DateTime.now()
				.setZone('Europe/Berlin')
				.minus({ days: 400 })
				.startOf('day');
			const localDayEnd = localDayStart.endOf('day');

			// Hourly-compacted rows spread across the Berlin-local day, straddling the UTC day
			// boundary: the first row is UTC-previous-day, the rest are UTC-same-day.
			await createCompactedInsightsEvent(workflow, {
				type: 'success',
				value: 1,
				periodUnit: 'hour',
				periodStart: localDayStart.plus({ hours: 1 }),
			});
			await createCompactedInsightsEvent(workflow, {
				type: 'success',
				value: 1,
				periodUnit: 'hour',
				periodStart: localDayStart.plus({ hours: 12 }),
			});
			await createCompactedInsightsEvent(workflow, {
				type: 'success',
				value: 1,
				periodUnit: 'hour',
				periodStart: localDayStart.plus({ hours: 23 }),
			});

			// ACT
			const result = await insightsByPeriodRepository.getInsightsByTime(
				{
					periodUnit: 'day',
					insightTypes: ['success'],
					startDate: localDayStart.toJSDate(),
					endDate: localDayEnd.toJSDate(),
					timeZone: 'Europe/Berlin',
				},
				{},
			);

			// ASSERT
			expect(result).toHaveLength(1);
			expect(result[0]?.succeeded).toBe(3);
			expect(DateTime.fromISO(result[0].periodStart).toUTC().toISO()).toBe(
				localDayStart.toUTC().toISO(),
			);
		});

		test('keeps UTC-day bucketing when no timeZone is passed', async () => {
			// ARRANGE
			const insightsByPeriodRepository = Container.get(InsightsByPeriodRepository);
			const project = await createTeamProject();
			const workflow = await createWorkflow({ nodes: [] }, project);
			await createMetadata(workflow);

			const utcDayStart = DateTime.utc().minus({ days: 420 }).startOf('day');

			await createCompactedInsightsEvent(workflow, {
				type: 'success',
				value: 1,
				periodUnit: 'hour',
				periodStart: utcDayStart.plus({ hours: 1 }),
			});
			await createCompactedInsightsEvent(workflow, {
				type: 'success',
				value: 1,
				periodUnit: 'hour',
				periodStart: utcDayStart.plus({ hours: 23 }),
			});

			// ACT
			const result = await insightsByPeriodRepository.getInsightsByTime(
				{
					periodUnit: 'day',
					insightTypes: ['success'],
					startDate: utcDayStart.toJSDate(),
					endDate: utcDayStart.endOf('day').toJSDate(),
				},
				{},
			);

			// ASSERT
			expect(result).toHaveLength(1);
			expect(result[0]?.succeeded).toBe(2);
			expect(DateTime.fromISO(result[0].periodStart).toUTC().toISO()).toBe(
				utcDayStart.toUTC().toISO(),
			);
		});

		test('buckets a caller-local day into a single bucket when the range crosses a DST transition', async () => {
			// ARRANGE
			const insightsByPeriodRepository = Container.get(InsightsByPeriodRepository);
			const project = await createTeamProject();
			const workflow = await createWorkflow({ nodes: [] }, project);
			await createMetadata(workflow);

			// Europe/Berlin ended summer time on 2023-10-29 (CEST/UTC+2 -> CET/UTC+1). A range
			// starting before and ending after the transition spans two different offsets. The
			// three rows below all fall on the same local day 2023-10-30 (CET), whose local
			// midnight is 2023-10-29 23:00 UTC. The first and last sit either side of the
			// +120min boundary the range start would imply, so an anchored-offset bucketing
			// wrongly splits this single local day into two chart bars.
			const startDate = DateTime.fromISO('2023-10-25T00:00:00', { zone: 'Europe/Berlin' });
			const endDate = DateTime.fromISO('2023-10-31T23:59:59', { zone: 'Europe/Berlin' });
			const localDay = DateTime.fromISO('2023-10-30T00:00:00', { zone: 'Europe/Berlin' });

			for (const localMinutes of [30, 12 * 60, 23 * 60 + 30]) {
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: 1,
					periodUnit: 'hour',
					periodStart: localDay.plus({ minutes: localMinutes }),
				});
			}

			// ACT
			const result = await insightsByPeriodRepository.getInsightsByTime(
				{
					periodUnit: 'day',
					insightTypes: ['success'],
					startDate: startDate.toJSDate(),
					endDate: endDate.toJSDate(),
					timeZone: 'Europe/Berlin',
				},
				{},
			);

			// ASSERT
			expect(result).toHaveLength(1);
			expect(result[0]?.succeeded).toBe(3);
			expect(DateTime.fromISO(result[0].periodStart).toUTC().toISO()).toBe(
				localDay.toUTC().toISO(),
			);
		});

		test('gives each caller-local day after a DST transition its own local-midnight bucket key', async () => {
			// ARRANGE
			const insightsByPeriodRepository = Container.get(InsightsByPeriodRepository);
			const project = await createTeamProject();
			const workflow = await createWorkflow({ nodes: [] }, project);
			await createMetadata(workflow);

			// Europe/Berlin ended summer time on 2023-10-29. The range starts in CEST (UTC+2), so
			// days after the transition have local midnight at 23:00 UTC, not 22:00 UTC. The client
			// formats the key in its own zone, so a key one hour early shows as the previous day.
			const startDate = DateTime.fromISO('2023-10-25T00:00:00', { zone: 'Europe/Berlin' });
			const endDate = DateTime.fromISO('2023-10-31T23:59:59', { zone: 'Europe/Berlin' });
			const localDays = ['2023-10-28', '2023-10-29', '2023-10-30'].map((day) =>
				DateTime.fromISO(`${day}T00:00:00`, { zone: 'Europe/Berlin' }),
			);

			for (const localDay of localDays) {
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: 1,
					periodUnit: 'hour',
					periodStart: localDay.plus({ hours: 12 }),
				});
			}

			// ACT
			const result = await insightsByPeriodRepository.getInsightsByTime(
				{
					periodUnit: 'day',
					insightTypes: ['success'],
					startDate: startDate.toJSDate(),
					endDate: endDate.toJSDate(),
					timeZone: 'Europe/Berlin',
					projectId: project.id,
				},
				{},
			);

			// ASSERT
			expect(
				result.map((row) => DateTime.fromISO(row.periodStart).setZone('Europe/Berlin').toISODate()),
			).toEqual(['2023-10-28', '2023-10-29', '2023-10-30']);
			expect(result.map((row) => DateTime.fromISO(row.periodStart).toUTC().toISO())).toEqual(
				localDays.map((localDay) => localDay.toUTC().toISO()),
			);
		});
		test('buckets caller-local weeks across a DST transition', async () => {
			// ARRANGE
			const insightsByPeriodRepository = Container.get(InsightsByPeriodRepository);
			const project = await createTeamProject();
			const workflow = await createWorkflow({ nodes: [] }, project);
			await createMetadata(workflow);

			// The week of Monday 2023-10-23 contains the Europe/Berlin DST end on Sunday 2023-10-29.
			// Its last local hour (23:30 CET) is 22:30 UTC, which the range-start offset (+120min)
			// would push into the next week.
			const startDate = DateTime.fromISO('2023-10-16T00:00:00', { zone: 'Europe/Berlin' });
			const endDate = DateTime.fromISO('2023-11-12T23:59:59', { zone: 'Europe/Berlin' });
			const weekBeforeChange = DateTime.fromISO('2023-10-23T00:00:00', { zone: 'Europe/Berlin' });
			const weekAfterChange = DateTime.fromISO('2023-10-30T00:00:00', { zone: 'Europe/Berlin' });

			for (const periodStart of [
				weekBeforeChange.plus({ days: 2, hours: 12 }),
				DateTime.fromISO('2023-10-29T23:30:00', { zone: 'Europe/Berlin' }),
				weekAfterChange.plus({ days: 2, hours: 12 }),
			]) {
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: 1,
					periodUnit: 'hour',
					periodStart,
				});
			}

			// ACT
			const result = await insightsByPeriodRepository.getInsightsByTime(
				{
					periodUnit: 'week',
					insightTypes: ['success'],
					startDate: startDate.toJSDate(),
					endDate: endDate.toJSDate(),
					timeZone: 'Europe/Berlin',
					projectId: project.id,
				},
				{},
			);

			// ASSERT
			expect(
				result.map((row) => ({
					periodStart: DateTime.fromISO(row.periodStart).toUTC().toISO(),
					succeeded: row.succeeded,
				})),
			).toEqual([
				{ periodStart: weekBeforeChange.toUTC().toISO(), succeeded: 2 },
				{ periodStart: weekAfterChange.toUTC().toISO(), succeeded: 1 },
			]);
		});
	});

	describe('Avoid deadlock error', () => {
		let defaultBatchSize: number;
		beforeAll(() => {
			// Store the original config value
			const insightsConfig = Container.get(InsightsConfig);
			defaultBatchSize = insightsConfig.compactionBatchSize;

			// Set a smaller batch size to trigger the deadlock error
			insightsConfig.compactionBatchSize = 3;
		});

		afterAll(() => {
			// Reset the config to its original state
			const insightsConfig = Container.get(InsightsConfig);
			insightsConfig.compactionBatchSize = defaultBatchSize;
		});

		test('should not throw deadlock error on concurrent compaction', async () => {
			// ARRANGE
			const insightsConfig = Container.get(InsightsConfig);
			const insightsByPeriodRepository = Container.get(InsightsByPeriodRepository);
			const transactionSpy = vi.spyOn(Container.get(DataSource).manager, 'transaction');
			const project = await createTeamProject();
			const workflow = await createWorkflow({ nodes: [] }, project);
			await createMetadata(workflow);

			// Create test data
			const promises = [];
			for (let i = 0; i < 100; i++) {
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: 1,
					periodUnit: 'hour',
					periodStart: DateTime.now().minus({ day: 91, hour: i + 1 }),
				});
			}

			// ACT
			for (let i = 0; i < 10; i++) {
				promises.push(
					insightsByPeriodRepository.compactPeriodDataIntoPeriod(
						{
							periodUnitToCompactFrom: 'hour',
							periodUnitToCompactInto: 'day',
							compactionBatchSize: insightsConfig.compactionBatchSize,
							maxAgeInDays: insightsConfig.compactionHourlyToDailyThresholdDays,
						},
						{},
					),
				);
			}

			// ASSERT
			// await all promises concurrently
			await expect(Promise.all(promises)).resolves.toBeDefined();
			expect(transactionSpy).toHaveBeenCalledTimes(1);
		});
	});

	describe('concurrent compaction across processes', () => {
		test.skipIf(!isPostgres)(
			'moves every source row once when two repository instances compact at the same time',
			async () => {
				// ARRANGE
				await testDb.truncate([
					'InsightsRaw',
					'InsightsByPeriod',
					'InsightsMetadata',
					'WorkflowEntity',
					'Project',
				]);
				const dataSource = Container.get(DataSource);
				const project = await createTeamProject();
				const workflow = await createWorkflow({ nodes: [] }, project);
				await createMetadata(workflow);
				const hour = DateTime.utc(2000, 1, 1, 0);
				for (let minute = 0; minute < 3; minute++) {
					await createRawInsightsEvent(workflow, {
						type: 'success',
						value: 1,
						timestamp: hour.plus({ minute }),
					});
				}
				const otherInstance = new DataSource(Container.get(DbConnectionOptions).getOptions());
				await otherInstance.initialize();
				const runners = [
					Container.get(InsightsByPeriodRepository),
					new InsightsByPeriodRepository(
						otherInstance,
						Container.get(TransactionRunner),
						Container.get(SharedWorkflowRepository),
						new DbLockService(otherInstance, Container.get(DatabaseConfig)),
					),
				];
				const compact = async (repository: InsightsByPeriodRepository) =>
					await repository.compactRawDataIntoHour(500, {});
				const pause = pauseFirstTransactionAfterRead(dataSource.manager);

				// ACT
				let compacted: number[];
				try {
					const first = compact(runners[0]);
					await pause.reached;
					const second = compact(runners[1]);
					await Promise.race([second, sleep(250)]);
					pause.resume();
					compacted = await Promise.all([first, second]);
				} finally {
					pause.restore();
					await otherInstance.destroy();
				}

				// ASSERT
				expect(compacted[0] + compacted[1]).toBe(3);
				await expect(dataSource.getRepository(InsightsRaw).count()).resolves.toBe(0);
				const hourly = await dataSource.getRepository(InsightsByPeriod).find();
				expect(hourly).toHaveLength(1);
				expect(hourly[0].value).toBe(3);
			},
		);
	});

	describe.runIf(isPostgres)('hourly compaction with concurrent writes', () => {
		const hour = DateTime.utc(2000, 1, 1, 7);
		let writer: DataSource;
		let workflow: WorkflowEntity;
		let metaId: number;

		beforeAll(async () => {
			writer = new DataSource(Container.get(DbConnectionOptions).getOptions());
			await writer.initialize();
		});

		afterAll(async () => {
			await writer.destroy();
		});

		beforeEach(async () => {
			await testDb.truncate(['InsightsByPeriod', 'InsightsMetadata', 'WorkflowEntity', 'Project']);
			workflow = await createWorkflow({}, await createTeamProject());
			const bucket = await createCompactedInsightsEvent(workflow, {
				type: 'success',
				value: 10,
				periodUnit: 'hour',
				periodStart: hour,
			});
			metaId = bucket.metaId;
		});

		async function addToHour(manager: EntityManager) {
			const table = writer.driver.escape(writer.getMetadata(InsightsByPeriod).tableName);
			await manager.query(
				`INSERT INTO ${table} AS bucket ("metaId", type, "periodUnit", "periodStart", value)
				 VALUES ($1, $2, $3, $4, 3)
				 ON CONFLICT ("metaId", type, "periodUnit", "periodStart")
				 DO UPDATE SET value = bucket.value + excluded.value`,
				[metaId, TypeToNumber.success, PeriodUnitToNumber.hour, hour.toJSDate()],
			);
		}

		async function compact() {
			return await Container.get(InsightsByPeriodRepository).compactPeriodDataIntoPeriod(
				{
					periodUnitToCompactFrom: 'hour',
					periodUnitToCompactInto: 'day',
					compactionBatchSize: 500,
					maxAgeInDays: 90,
				},
				{},
			);
		}

		// The caller releases the lock and awaits the pending operation to check its result.
		async function waitForLockOrCompletion(holder: EntityManager, pending: Promise<unknown>) {
			let done = false;
			const markDone = () => {
				done = true;
			};
			void pending.then(markDone, markDone);
			await vi.waitUntil(
				async () => {
					if (done) return true;
					const [row] = await holder.query<Array<{ blocked: boolean }>>(
						`SELECT EXISTS (
							SELECT 1 FROM pg_stat_activity
							WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))
						) AS blocked`,
					);
					return row.blocked;
				},
				{ timeout: 5000 },
			);
		}

		test('keeps the source hour if the daily update fails', async () => {
			const table = writer.driver.escape(writer.getMetadata(InsightsByPeriod).tableName);
			const day = await createCompactedInsightsEvent(workflow, {
				type: 'success',
				value: 1,
				periodUnit: 'day',
				periodStart: hour.startOf('day'),
			});
			await writer.query(`UPDATE ${table} SET value = 9223372036854775807 WHERE id = $1`, [day.id]);

			await expect(compact()).rejects.toMatchObject({ code: '22003' });

			await writer.query(`UPDATE ${table} SET value = 1 WHERE id = $1`, [day.id]);
			await expect(compact()).resolves.toBe(1);
			expect(await writer.getRepository(InsightsByPeriod).find()).toMatchObject([
				{ periodUnit: 'day', value: 11 },
			]);
		});

		test('retains an increment to an hour that compaction has already claimed', async () => {
			const dataSource = Container.get(DataSource);
			const pause = pauseFirstTransactionAfterRead(dataSource.manager);
			const compaction = compact();
			let write: Promise<void> | undefined;
			try {
				const holder = await Promise.race([
					pause.reached,
					compaction.then(() => {
						throw new Error('Compaction finished before it claimed the hourly batch');
					}),
				]);
				write = addToHour(writer.manager);
				await waitForLockOrCompletion(holder, write);
			} finally {
				pause.resume();
				pause.restore();
				await Promise.all([compaction, write]);
			}

			const buckets = dataSource.getRepository(InsightsByPeriod);
			const rows = await buckets.find({ order: { periodStart: 'ASC' } });
			expect(rows.reduce((sum, row) => sum + row.value, 0)).toBe(13);
			expect(rows).toMatchObject([
				{ periodUnit: 'day', value: 10 },
				{ periodUnit: 'hour', value: 3, periodStart: hour.toJSDate() },
			]);
			await expect(compact()).resolves.toBe(1);
			expect(await buckets.find()).toMatchObject([{ periodUnit: 'day', value: 13 }]);
		});

		test('skips a locked hour and compacts the other hour on the same day', async () => {
			await createCompactedInsightsEvent(workflow, {
				type: 'success',
				value: 20,
				periodUnit: 'hour',
				periodStart: hour.plus({ hours: 1 }),
			});

			let compaction!: Promise<number>;
			await writer.transaction(async (holder) => {
				await addToHour(holder);
				compaction = compact();
				await waitForLockOrCompletion(holder, compaction);
			});

			const buckets = Container.get(DataSource).getRepository(InsightsByPeriod);
			await expect(compaction).resolves.toBe(1);
			expect(await buckets.find({ order: { periodStart: 'ASC' } })).toMatchObject([
				{ periodUnit: 'day', value: 20 },
				{ periodUnit: 'hour', value: 13, periodStart: hour.toJSDate() },
			]);
			await expect(compact()).resolves.toBe(1);
			expect(await buckets.find()).toMatchObject([{ periodUnit: 'day', value: 33 }]);
		});
	});

	describe('concurrent pruning across processes', () => {
		let repository: InsightsByPeriodRepository;
		let otherInstance: DataSource;
		let table: string;

		beforeAll(async () => {
			if (!isPostgres) return;
			repository = Container.get(InsightsByPeriodRepository);
			const dataSource = Container.get(DataSource);
			const { schema, tableName } = dataSource.getMetadata(InsightsByPeriod);
			const esc = (name: string): string => dataSource.manager.connection.driver.escape(name);
			table = schema ? `${esc(schema)}.${esc(tableName)}` : esc(tableName);
			otherInstance = new DataSource(Container.get(DbConnectionOptions).getOptions());
			await otherInstance.initialize();
		});

		afterAll(async () => {
			if (otherInstance?.isInitialized) await otherInstance.destroy();
			// Later blocks query a recent window and do not truncate, so leave none of these rows.
			if (isPostgres) {
				await truncateInsights();
			}
		});

		async function truncateInsights(): Promise<void> {
			await testDb.truncate([
				'InsightsRaw',
				'InsightsByPeriod',
				'InsightsMetadata',
				'WorkflowEntity',
				'Project',
			]);
		}

		async function seedRows(): Promise<{ old: number; fresh: number }> {
			await truncateInsights();
			const project = await createTeamProject();
			const workflow = await createWorkflow({ nodes: [] }, project);
			const { metaId } = await createMetadata(workflow);
			const now = DateTime.utc();
			const row = (periodStart: DateTime): InsightsByPeriod => {
				const event = new InsightsByPeriod();
				event.metaId = metaId;
				event.type = 'success';
				event.value = 1;
				event.periodUnit = 'hour';
				event.periodStart = periodStart.startOf('hour').toJSDate();
				return event;
			};
			const old = Array.from({ length: 200 }, (_, hour) =>
				row(now.minus({ days: 11, hours: hour })),
			);
			const fresh = Array.from({ length: 24 }, (_, hour) =>
				row(now.minus({ days: 1, hours: hour })),
			);
			await Container.get(DataSource)
				.getRepository(InsightsByPeriod)
				.save([...old, ...fresh]);
			return { old: old.length, fresh: fresh.length };
		}

		async function holdTransaction(sql: string): Promise<QueryRunner> {
			const holder = otherInstance.createQueryRunner();
			await holder.connect();
			await holder.startTransaction();
			try {
				await holder.query(sql);
			} catch (error) {
				await releaseHolder(holder);
				throw error;
			}
			return holder;
		}

		/** `release()` alone returns an open transaction to the pool, whose locks outlive the test. */
		async function releaseHolder(holder: QueryRunner): Promise<void> {
			try {
				if (holder.isTransactionActive) {
					await holder.rollbackTransaction();
				}
			} finally {
				await holder.release();
			}
		}

		test.skipIf(!isPostgres)(
			'waits for the rows another transaction is deleting and then finds nothing left',
			async () => {
				// ARRANGE
				const seeded = await seedRows();
				const holder = await holdTransaction(
					`DELETE FROM ${table} WHERE "periodStart" <= now() - interval '10 days'`,
				);

				// ACT
				let affected: number | null | undefined;
				try {
					const pending = repository.pruneOldData(10, {});
					const outcome = await Promise.race([
						pending.then(() => 'finished'),
						sleep(300).then(() => 'blocked'),
					]);
					expect(outcome).toBe('blocked');
					await holder.commitTransaction();
					({ affected } = await pending);
				} finally {
					await releaseHolder(holder);
				}

				// ASSERT
				expect(affected).toBe(0);
				await expect(
					Container.get(DataSource).getRepository(InsightsByPeriod).count(),
				).resolves.toBe(seeded.fresh);
			},
		);

		test.skipIf(!isPostgres)(
			'deletes only the old rows the other transaction left behind',
			async () => {
				// ARRANGE
				const seeded = await seedRows();
				const holder = await holdTransaction(
					`DELETE FROM ${table} WHERE id IN (SELECT id FROM ${table} WHERE "periodStart" <= now() - interval '10 days' LIMIT 100)`,
				);

				// ACT
				let affected: number | null | undefined;
				try {
					const pending = repository.pruneOldData(10, {});
					await sleep(300);
					await holder.commitTransaction();
					({ affected } = await pending);
				} finally {
					await releaseHolder(holder);
				}

				// ASSERT
				expect(affected).toBe(seeded.old - 100);
				await expect(
					Container.get(DataSource).getRepository(InsightsByPeriod).count(),
				).resolves.toBe(seeded.fresh);
			},
		);
	});

	describe('getEarliestDataDate', () => {
		async function truncateInsights(): Promise<void> {
			await testDb.truncate(['InsightsByPeriod', 'InsightsMetadata', 'WorkflowEntity', 'Project']);
		}

		beforeEach(async () => {
			await truncateInsights();
		});

		// Later blocks query a recent window, so leave none of these rows.
		afterAll(async () => {
			await truncateInsights();
		});

		test('returns the oldest period start of any bucket size as a UTC instant', async () => {
			const repository = Container.get(InsightsByPeriodRepository);
			const workflow = await createWorkflow({}, await createTeamProject());
			for (const [periodUnit, periodStart] of [
				['hour', '2026-06-01T10:00:00'],
				['day', '2026-04-08'],
				['week', '2026-03-16'],
			] as const) {
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: 1,
					periodUnit,
					periodStart: DateTime.fromISO(periodStart, { zone: 'utc' }),
				});
			}

			await expect(repository.getEarliestDataDate({})).resolves.toEqual(
				new Date('2026-03-16T00:00:00.000Z'),
			);
		});
	});

	describe('billable executions', () => {
		let repository: InsightsByPeriodRepository;

		async function truncateInsights(): Promise<void> {
			await testDb.truncate(['InsightsByPeriod', 'InsightsMetadata', 'WorkflowEntity', 'Project']);
		}

		async function seed(
			workflow: WorkflowEntity,
			rows: Array<[InsightsByPeriod['type'], number, string, InsightsByPeriod['periodUnit']?]>,
		) {
			for (const [type, value, periodStart, periodUnit = 'hour'] of rows) {
				await createCompactedInsightsEvent(workflow, {
					type,
					value,
					periodUnit,
					periodStart: DateTime.fromISO(periodStart, { zone: 'utc' }),
				});
			}
		}

		async function newWorkflow() {
			return await createWorkflow({}, await createTeamProject());
		}

		beforeEach(async () => {
			repository = Container.get(InsightsByPeriodRepository);
			await truncateInsights();
		});

		afterAll(async () => {
			await truncateInsights();
		});

		describe('getDailyBillableExecutions', () => {
			const startDate = new Date('2026-03-20T00:00:00.000Z');
			const endDate = new Date('2026-03-21T00:00:00.000Z');

			test('sums billable executions per UTC day across workflows', async () => {
				await seed(await newWorkflow(), [
					['billable', 3, '2026-03-20T10:00:00'],
					['billable', 1, '2026-03-20T11:00:00'],
				]);
				await seed(await newWorkflow(), [['billable', 2, '2026-03-20T15:00:00']]);

				await expect(
					repository.getDailyBillableExecutions({ startDate, endDate }, {}),
				).resolves.toEqual([{ day: '2026-03-20', billable: 6 }]);
			});

			test('does not count succeeded, failed, runtime and time saved rows', async () => {
				await seed(await newWorkflow(), [
					['success', 5, '2026-03-20T10:00:00'],
					['failure', 2, '2026-03-20T10:00:00'],
					['runtime_ms', 500, '2026-03-20T10:00:00'],
					['time_saved_min', 30, '2026-03-20T10:00:00'],
					['billable', 4, '2026-03-20T10:00:00'],
					['success', 7, '2026-03-21T10:00:00'],
				]);

				await expect(
					repository.getDailyBillableExecutions({ startDate, endDate }, {}),
				).resolves.toEqual([{ day: '2026-03-20', billable: 4 }]);
			});

			test('groups rows by UTC day and includes the whole end day but not the day after it', async () => {
				await seed(await newWorkflow(), [
					['billable', 100, '2026-03-19T23:00:00'],
					['billable', 1, '2026-03-20T00:00:00'],
					['billable', 2, '2026-03-20T23:00:00'],
					['billable', 4, '2026-03-21T23:00:00'],
					['billable', 8, '2026-03-22T00:00:00'],
				]);

				await expect(
					repository.getDailyBillableExecutions({ startDate, endDate }, {}),
				).resolves.toEqual([
					{ day: '2026-03-20', billable: 3 },
					{ day: '2026-03-21', billable: 4 },
				]);
			});

			test('counts hourly and daily period rows in their UTC day', async () => {
				await seed(await newWorkflow(), [
					['billable', 1, '2026-03-20T10:00:00', 'hour'],
					['billable', 2, '2026-03-20', 'day'],
					['billable', 5, '2026-03-21', 'day'],
				]);

				await expect(
					repository.getDailyBillableExecutions({ startDate, endDate }, {}),
				).resolves.toEqual([
					{ day: '2026-03-20', billable: 3 },
					{ day: '2026-03-21', billable: 5 },
				]);
			});

			test('includes the whole end day when the end date is today', async () => {
				vi.useFakeTimers({ toFake: ['Date'] });
				vi.setSystemTime(new Date('2026-03-21T12:00:00.000Z'));
				onTestFinished(() => {
					vi.useRealTimers();
				});
				await seed(await newWorkflow(), [
					['billable', 1, '2026-03-20T10:00:00'],
					['billable', 2, '2026-03-21T15:00:00'],
				]);

				await expect(
					repository.getDailyBillableExecutions({ startDate, endDate }, {}),
				).resolves.toEqual([
					{ day: '2026-03-20', billable: 1 },
					{ day: '2026-03-21', billable: 2 },
				]);
			});

			test('returns no row for a day without billable executions', async () => {
				await seed(await newWorkflow(), [
					['billable', 1, '2026-03-20T10:00:00'],
					['success', 3, '2026-03-21T10:00:00'],
					['billable', 2, '2026-03-22T10:00:00'],
				]);

				const days = await repository.getDailyBillableExecutions(
					{
						startDate,
						endDate: new Date('2026-03-22T00:00:00.000Z'),
					},
					{},
				);

				expect(days.map(({ day }) => day)).toEqual(['2026-03-20', '2026-03-22']);
			});
		});

		describe('getFirstBillableDay', () => {
			test('returns the UTC day of the earliest billable row', async () => {
				await seed(await newWorkflow(), [
					['success', 2, '2026-03-15T10:00:00'],
					['success', 3, '2026-03-17T23:00:00'],
					['billable', 2, '2026-03-17T23:00:00'],
					['billable', 4, '2026-03-19T10:00:00', 'day'],
				]);

				await expect(repository.getFirstBillableDay({})).resolves.toBe('2026-03-17');
			});

			test('returns null without billable rows', async () => {
				await seed(await newWorkflow(), [
					['success', 2, '2026-03-15T10:00:00'],
					['failure', 1, '2026-03-16T10:00:00'],
				]);

				await expect(repository.getFirstBillableDay({})).resolves.toBeNull();
			});
		});

		describe.runIf(isPostgres)('Postgres session time zone other than UTC', () => {
			const day = new Date('2026-03-20T00:00:00.000Z');

			async function seedAroundUtcDay(type: InsightsByPeriod['type']) {
				await seed(await newWorkflow(), [
					[type, 1000, '2026-03-19T23:00:00'],
					[type, 1, '2026-03-20T01:00:00'],
					[type, 10, '2026-03-20T12:00:00'],
					[type, 100, '2026-03-20T23:00:00'],
					[type, 10000, '2026-03-21T00:00:00'],
				]);
			}

			async function setSessionTimeZone(timeZone: string) {
				expect(Container.get(GlobalConfig).database.postgresdb.poolSize).toBe(1);
				const dataSource = Container.get(DataSource);
				await dataSource.query(`SET TIME ZONE '${timeZone}'`);
				onTestFinished(async () => {
					await dataSource.query('RESET TIME ZONE');
				});
			}

			test.each(['Asia/Tokyo', 'America/New_York'])(
				'getDailyBillableExecutions sums exactly the rows of the UTC day on %s',
				async (timeZone) => {
					await seedAroundUtcDay('billable');
					await setSessionTimeZone(timeZone);

					await expect(
						repository.getDailyBillableExecutions({ startDate: day, endDate: day }, {}),
					).resolves.toEqual([{ day: '2026-03-20', billable: 111 }]);
				},
			);

			test.each(['Asia/Tokyo', 'America/New_York'])(
				'getInsightsByTime in UTC sums exactly the rows of the UTC day on %s',
				async (timeZone) => {
					await seedAroundUtcDay('success');
					await setSessionTimeZone(timeZone);

					const result = await repository.getInsightsByTime(
						{
							periodUnit: 'day',
							insightTypes: ['success'],
							startDate: day,
							endDate: day,
							timeZone: 'UTC',
						},
						{},
					);

					expect(result).toHaveLength(1);
					expect(result[0]?.succeeded).toBe(111);
					expect(DateTime.fromISO(result[0].periodStart).toUTC().toISO()).toBe(
						'2026-03-20T00:00:00.000Z',
					);
				},
			);

			test.each(['Asia/Tokyo', 'America/New_York'])(
				'getInsightsByTime without a time zone buckets by UTC day on %s',
				async (timeZone) => {
					await seedAroundUtcDay('success');
					await setSessionTimeZone(timeZone);

					const result = await repository.getInsightsByTime(
						{
							periodUnit: 'day',
							insightTypes: ['success'],
							startDate: day,
							endDate: day,
						},
						{},
					);

					expect(result).toEqual([
						expect.objectContaining({ periodStart: '2026-03-20T00:00:00.000Z', succeeded: 111 }),
					]);
				},
			);
		});
	});

	describe('access filter', () => {
		let member: User;
		let accessibleProject: Project;
		let accessibleWorkflow: WorkflowEntity;
		let accessibleInsight: InsightsByPeriod;
		let inaccessibleProject: Project;
		let inaccessibleWorkflow: WorkflowEntity;
		let inaccessibleInsight: InsightsByPeriod;
		let accessFilter: InsightsAccessFilter;
		let startDate: Date;
		let endDate: Date;

		beforeAll(async () => {
			member = await createMember();

			accessibleProject = await createTeamProject();
			await linkUserToProject(member, accessibleProject, 'project:viewer');
			accessibleWorkflow = await createWorkflow({ id: 'a-accessible-wf' }, accessibleProject);

			inaccessibleProject = await createTeamProject();
			inaccessibleWorkflow = await createWorkflow({ id: 'z-inaccessible-wf' }, inaccessibleProject);

			const now = DateTime.utc();
			startDate = now.minus({ days: 7 }).toJSDate();
			endDate = now.toJSDate();

			[accessibleInsight, inaccessibleInsight] = await Promise.all([
				createCompactedInsightsEvent(accessibleWorkflow, {
					type: 'success',
					value: 4,
					periodUnit: 'day',
					periodStart: now.minus({ days: 1 }),
				}),
				createCompactedInsightsEvent(inaccessibleWorkflow, {
					type: 'success',
					value: 10,
					periodUnit: 'day',
					periodStart: now.minus({ days: 1 }),
				}),
			]);

			accessFilter = {
				user: member,
				projectRoles: ['project:viewer'],
				workflowRoles: ['workflow:owner'],
			};
		});

		describe('getPreviousAndCurrentPeriodTypeAggregates', () => {
			test('should aggregate both workflows when no access filter is applied', async () => {
				const insightsByPeriodRepository = Container.get(InsightsByPeriodRepository);

				const rows = await insightsByPeriodRepository.getPreviousAndCurrentPeriodTypeAggregates(
					{
						startDate,
						endDate,
					},
					{},
				);

				const currentSuccessTotal = rows.find(
					(row) => row.period === 'current' && row.type === TypeToNumber.success,
				)?.total_value;

				expect(Number(currentSuccessTotal)).toBe(
					accessibleInsight.value + inaccessibleInsight.value,
				);
			});

			test('should exclude workflows outside the access filter', async () => {
				const insightsByPeriodRepository = Container.get(InsightsByPeriodRepository);

				const rows = await insightsByPeriodRepository.getPreviousAndCurrentPeriodTypeAggregates(
					{
						startDate,
						endDate,
						accessFilter,
					},
					{},
				);

				const currentSuccessTotal = rows.find(
					(row) => row.period === 'current' && row.type === TypeToNumber.success,
				)?.total_value;

				expect(Number(currentSuccessTotal)).toBe(accessibleInsight.value);
			});
		});

		describe('getInsightsByWorkflow', () => {
			test('should return both workflows when no access filter is applied', async () => {
				const insightsByPeriodRepository = Container.get(InsightsByPeriodRepository);

				const { count, rows } = await insightsByPeriodRepository.getInsightsByWorkflow(
					{
						startDate,
						endDate,
					},
					{},
				);

				expect(count).toBe(2);
				// Default sort is total:desc, so inaccessibleWorkflow (10) comes before accessibleWorkflow (4)
				expect(rows.map((row) => row.workflowId)).toEqual([
					inaccessibleWorkflow.id,
					accessibleWorkflow.id,
				]);
			});

			test('should exclude workflows outside the access filter', async () => {
				const insightsByPeriodRepository = Container.get(InsightsByPeriodRepository);

				const { count, rows } = await insightsByPeriodRepository.getInsightsByWorkflow(
					{
						startDate,
						endDate,
						accessFilter,
					},
					{},
				);

				expect(count).toBe(1);
				expect(rows).toHaveLength(1);
				expect(rows[0].workflowId).toBe(accessibleWorkflow.id);
				expect(rows[0].succeeded).toBe(accessibleInsight.value);
			});
		});

		describe('getInsightsByTime', () => {
			test('should aggregate both workflows when no access filter is applied', async () => {
				const insightsByPeriodRepository = Container.get(InsightsByPeriodRepository);

				const rows = await insightsByPeriodRepository.getInsightsByTime(
					{
						startDate,
						endDate,
						periodUnit: 'day',
						insightTypes: ['success'],
					},
					{},
				);

				const totalSucceeded = rows.reduce((sum, row) => sum + (row.succeeded ?? 0), 0);

				expect(totalSucceeded).toBe(accessibleInsight.value + inaccessibleInsight.value);
			});

			test('should exclude workflows outside the access filter', async () => {
				const insightsByPeriodRepository = Container.get(InsightsByPeriodRepository);

				const rows = await insightsByPeriodRepository.getInsightsByTime(
					{
						startDate,
						endDate,
						periodUnit: 'day',
						insightTypes: ['success'],
						accessFilter,
					},
					{},
				);

				const totalSucceeded = rows.reduce((sum, row) => sum + (row.succeeded ?? 0), 0);

				expect(totalSucceeded).toBe(accessibleInsight.value);
			});
		});
	});

	describe('transaction participation', () => {
		const createEvent = (
			metaId: number,
			type: InsightsByPeriod['type'],
			value: number,
			periodUnit: InsightsByPeriod['periodUnit'],
			periodStart: Date,
		) => {
			const event = new InsightsByPeriod();
			event.metaId = metaId;
			event.type = type;
			event.value = value;
			event.periodUnit = periodUnit;
			event.periodStart = periodStart;
			return event;
		};

		async function truncateInsights(): Promise<void> {
			await testDb.truncate(['InsightsByPeriod', 'InsightsMetadata', 'WorkflowEntity', 'Project']);
		}

		beforeEach(async () => {
			await truncateInsights();
		});

		afterAll(async () => {
			await truncateInsights();
		});

		test('reads, writes, and deletes inside an active transaction', async () => {
			const repository = Container.get(InsightsByPeriodRepository);
			const transactionRunner = Container.get(TransactionRunner);
			const project = await createTeamProject();
			const workflow = await createWorkflow({}, project);
			const otherWorkflow = await createWorkflow({}, project);
			const metadata = await createMetadata(workflow);
			const otherMetadata = await createMetadata(otherWorkflow);
			const dayStart = new Date('2025-01-10T00:00:00.000Z');
			const dayEnd = new Date('2025-01-11T00:00:00.000Z');

			await transactionRunner.run({}, async (ctx) => {
				const saved = await repository.saveFixtureEvent(
					createEvent(metadata.metaId, 'success', 3, 'day', dayStart),
					ctx,
				);
				expect(saved.id).toBeGreaterThan(0);

				await repository.saveFixtureEvent(
					createEvent(metadata.metaId, 'billable', 2, 'day', dayStart),
					ctx,
				);
				await repository.saveFixtureEvent(
					createEvent(otherMetadata.metaId, 'success', 4, 'day', dayStart),
					ctx,
				);

				const byWorkflow = await repository.findFixtureByWorkflowIdWithMetadata(workflow.id, ctx);
				expect(byWorkflow).toHaveLength(2);
				expect(byWorkflow.every((row) => row.metadata.workflowId === workflow.id)).toBe(true);

				await expect(repository.getEarliestDataDate(ctx)).resolves.toEqual(dayStart);
				await expect(repository.getFirstBillableDay(ctx)).resolves.toBe('2025-01-10');
				await expect(
					repository.getDailyBillableExecutions({ startDate: dayStart, endDate: dayEnd }, ctx),
				).resolves.toEqual([{ day: '2025-01-10', billable: 2 }]);

				const aggregates = await repository.getPreviousAndCurrentPeriodTypeAggregates(
					{ startDate: dayStart, endDate: dayEnd },
					ctx,
				);
				expect(
					Number(
						aggregates.find((row) => row.period === 'current' && row.type === TypeToNumber.success)
							?.total_value,
					),
				).toBe(7);

				const workflowRows = await repository.getInsightsByWorkflow(
					{ startDate: dayStart, endDate: dayEnd },
					ctx,
				);
				expect(workflowRows.count).toBe(2);

				const timeRows = await repository.getInsightsByTime(
					{ periodUnit: 'day', insightTypes: ['success'], startDate: dayStart, endDate: dayEnd },
					ctx,
				);
				expect(timeRows).toHaveLength(1);
				expect(timeRows[0].succeeded).toBe(7);

				const pruned = await repository.pruneOldData(1, ctx);
				expect(pruned.affected).toBe(3);
			});

			await expect(Container.get(DataSource).getRepository(InsightsByPeriod).count()).resolves.toBe(
				0,
			);
		});

		test('rolls back writes when the transaction throws', async () => {
			const repository = Container.get(InsightsByPeriodRepository);
			const transactionRunner = Container.get(TransactionRunner);
			const workflow = await createWorkflow({}, await createTeamProject());
			const metadata = await createMetadata(workflow);
			const existing = await repository.saveFixtureEvent(
				createEvent(metadata.metaId, 'success', 1, 'day', new Date('2024-01-10T00:00:00.000Z')),
				{},
			);

			await expect(
				transactionRunner.run({}, async (ctx) => {
					await repository.saveFixtureEvent(
						createEvent(metadata.metaId, 'success', 5, 'day', new Date('2025-01-10T00:00:00.000Z')),
						ctx,
					);
					await repository.pruneOldData(1, ctx);
					throw new Error('rollback');
				}),
			).rejects.toThrow('rollback');

			const remaining = await Container.get(DataSource).getRepository(InsightsByPeriod).find();
			expect(remaining).toHaveLength(1);
			expect(remaining[0].id).toBe(existing.id);
		});
	});
});
