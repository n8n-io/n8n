import { testDb, testModules } from '@n8n/backend-test-utils';
import { TransactionRunner } from '@n8n/db';
import { Container } from '@n8n/di';
import type { Repository } from '@n8n/typeorm';
import { DataSource } from '@n8n/typeorm';

import { InstanceMonitoringReport } from '../../entities/instance-monitoring-report';
import { InstanceMonitoringReportRepository } from '../instance-monitoring-report.repository';

const REPORT_DATE = '2026-03-25';

const DATA_POINTS = [
	{ kind: 'cumulative', name: 'billableExecutions', value: 815 },
	{ kind: 'daily', name: 'billableExecutions', value: 42, date: REPORT_DATE },
] as InstanceMonitoringReport['dataPoints'];

describe('InstanceMonitoringReportRepository', () => {
	let repository: InstanceMonitoringReportRepository;
	let tableRepository: Repository<InstanceMonitoringReport>;

	beforeAll(async () => {
		await testModules.loadModules(['instance-reporting']);
		await testDb.init();
		repository = Container.get(InstanceMonitoringReportRepository);
		tableRepository = Container.get(DataSource).getRepository(InstanceMonitoringReport);
	});

	beforeEach(async () => {
		await testDb.truncate(['InstanceMonitoringReport']);
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	async function createOn(date: string | Date, dataPoints = DATA_POINTS) {
		const report = await repository.createPending(dataPoints, new Date(date), {});
		if (!report) throw new Error(`A report was already created on the day of ${String(date)}`);

		return report;
	}

	async function claim(id: string) {
		const claimedAt = await repository.claimForSend(id, {});
		if (!claimedAt) throw new Error('Could not claim the report');
		return claimedAt;
	}

	async function deliver(id: string, deliveredAt: Date) {
		await claim(id);
		return await repository.markDelivered(id, deliveredAt, {});
	}

	async function fail(id: string, message: string, failedAt: Date) {
		return await repository.recordFailure(id, await claim(id), message, failedAt, {});
	}

	describe('createPending', () => {
		test('records the measurement with a generated id, undelivered', async () => {
			const report = await createOn(new Date());

			expect(report.id).toEqual(expect.any(String));
			expect(report.deliveredAt).toBeNull();
			expect(report.attempts).toBe(0);
			expect(report.createdAt).toEqual(expect.any(Date));
			await expect(tableRepository.findOneByOrFail({ id: report.id })).resolves.toMatchObject({
				dataPoints: DATA_POINTS,
			});
		});

		test.each([
			['2026-03-25T00:00:00.000Z', '2026-03-25'],
			['2026-03-25T23:59:59.999Z', '2026-03-25'],
			['2026-03-26T01:30:00.000+02:00', '2026-03-25'],
			['2026-03-25T20:30:00.000-05:00', '2026-03-26'],
		])('stores the UTC day of %s as the report date %s', async (now, reportDate) => {
			const { id } = await createOn(now);

			await expect(tableRepository.findOneByOrFail({ id })).resolves.toMatchObject({ reportDate });
		});

		test('returns null for a second report on the same UTC day and keeps the first', async () => {
			const first = await createOn('2026-03-25T07:42:00.000Z');

			await expect(
				repository.createPending(DATA_POINTS, new Date('2026-03-25T23:59:00.000Z'), {}),
			).resolves.toBeNull();
			await expect(tableRepository.find()).resolves.toEqual([
				expect.objectContaining({ id: first.id }),
			]);
		});

		test('creates a report on the next UTC day', async () => {
			await createOn('2026-03-25T23:59:00.000Z');

			await createOn('2026-03-26T00:00:00.000Z');

			await expect(tableRepository.count()).resolves.toBe(2);
		});
	});

	describe('send claims', () => {
		test('claims a pending report once and releases only the matching claim', async () => {
			const { id } = await createOn(new Date());
			const claimedAt = await claim(id);
			await expect(repository.claimForSend(id, {})).resolves.toBeNull();
			await expect(repository.findPending({})).resolves.toMatchObject({ status: 'sending' });
			await expect(
				repository.releaseStaleSend(id, new Date(claimedAt.getTime() - 1), {}),
			).resolves.toBe(false);
			await expect(repository.releaseStaleSend(id, null, {})).resolves.toBe(false);
			await expect(repository.releaseStaleSend(id, claimedAt, {})).resolves.toBe(true);
			await expect(repository.findPending({})).resolves.toMatchObject({ status: 'pending' });
		});

		test('uses the database clock when the main clock is ahead', async () => {
			const { id } = await createOn(new Date());
			const databaseNow = await repository.readDbNow({});
			vi.useFakeTimers({ toFake: ['Date'] });
			vi.setSystemTime(new Date('2099-01-01T00:00:00.000Z'));

			const claimedAt = await claim(id);

			expect(claimedAt.getTime()).toBeGreaterThanOrEqual(databaseNow.getTime());
			expect(claimedAt.getTime() - databaseNow.getTime()).toBeLessThan(10_000);
			await expect(tableRepository.findOneByOrFail({ id })).resolves.toMatchObject({
				lastAttemptAt: claimedAt,
			});
		});

		test('releases a sending row with no claim timestamp', async () => {
			const { id } = await createOn(new Date());
			await tableRepository.update({ id }, { status: 'sending', lastAttemptAt: null });

			await expect(repository.releaseStaleSend(id, null, {})).resolves.toBe(true);
			await expect(repository.findPending({})).resolves.toMatchObject({ status: 'pending' });
		});

		test('ignores an old failure while a newer claim is active or delivered', async () => {
			const { id } = await createOn(new Date());
			vi.spyOn(repository, 'readDbNow')
				.mockResolvedValueOnce(new Date('2026-03-26T07:42:00.000Z'))
				.mockResolvedValueOnce(new Date('2026-03-26T07:57:00.000Z'));
			const firstClaim = await claim(id);
			await repository.releaseStaleSend(id, firstClaim, {});
			const secondClaim = await claim(id);
			const completedAt = new Date('2026-03-26T07:57:01.000Z');

			await expect(
				repository.recordFailure(id, firstClaim, 'Late failure', completedAt, {}),
			).resolves.toBe(false);
			await expect(tableRepository.findOneByOrFail({ id })).resolves.toMatchObject({
				status: 'sending',
				lastAttemptAt: secondClaim,
				attempts: 0,
				lastError: null,
			});

			await expect(repository.markDelivered(id, completedAt, {})).resolves.toBe(true);
			const delivered = await tableRepository.findOneByOrFail({ id });
			await expect(
				repository.recordFailure(id, firstClaim, 'Late failure', completedAt, {}),
			).resolves.toBe(false);
			await expect(
				repository.recordFailure(id, secondClaim, 'Reclaimed request failed', completedAt, {}),
			).resolves.toBe(false);
			await expect(tableRepository.findOneByOrFail({ id })).resolves.toEqual(delivered);
		});
	});

	describe('findPending', () => {
		async function createdOn(date: string) {
			const report = await createOn(date);
			await tableRepository.update({ id: report.id }, { createdAt: new Date(date) });

			return report;
		}

		test('returns nothing when no report was generated yet', async () => {
			await expect(repository.findPending({})).resolves.toBeNull();
		});

		test('returns the pending report with the numbers it measured', async () => {
			const created = await createOn(new Date());

			const pending = await repository.findPending({});

			expect(pending?.id).toBe(created.id);
			expect(pending?.status).toBe('pending');
			expect(pending?.dataPoints).toEqual(DATA_POINTS);
		});

		test('returns nothing once the newest report is delivered', async () => {
			const created = await createOn(new Date());
			await deliver(created.id, new Date());

			await expect(repository.findPending({})).resolves.toBeNull();
		});

		test('returns nothing when an older pending row sits under a newer delivered one', async () => {
			// Earlier versions left a failed report pending for good. The newer report
			// already covers that orphan's days, so a resend would report them two
			// times. Filtering on `status` in the query would return the orphan here.
			await createdOn('2026-03-20T07:42:00.000Z');
			const newer = await createdOn('2026-03-25T07:42:00.000Z');
			await deliver(newer.id, new Date());

			await expect(repository.findPending({})).resolves.toBeNull();
		});

		test('returns the newest row when it is pending, ignoring an older delivered one', async () => {
			const older = await createdOn('2026-03-20T07:42:00.000Z');
			await deliver(older.id, new Date());
			const newer = await createdOn('2026-03-25T07:42:00.000Z');

			await expect(repository.findPending({})).resolves.toMatchObject({ id: newer.id });
		});

		test('carries the last attempt time, so the wait between attempts survives a restart', async () => {
			const created = await createOn(new Date());
			const failedAt = new Date('2026-03-26T07:42:00.000Z');
			await fail(created.id, 'Network error', failedAt);

			const pending = await repository.findPending({});

			expect(pending?.lastAttemptAt?.toISOString()).toBe(failedAt.toISOString());
		});
	});

	describe('hasSettledToday', () => {
		test('is false when no report was generated yet', async () => {
			await expect(repository.hasSettledToday(new Date(), {})).resolves.toBe(false);
		});

		test("is false while today's report is still pending", async () => {
			await createOn(new Date());

			await expect(repository.hasSettledToday(new Date(), {})).resolves.toBe(false);
		});

		test("is false while today's report is sending", async () => {
			const { id } = await createOn(new Date());
			await claim(id);

			await expect(repository.hasSettledToday(new Date(), {})).resolves.toBe(false);
		});

		test("is true once today's report was delivered", async () => {
			const created = await createOn(new Date());
			await deliver(created.id, new Date());

			await expect(repository.hasSettledToday(new Date(), {})).resolves.toBe(true);
		});

		test("is true once today's report ran out of attempts", async () => {
			// Otherwise the day would get a second report with a second budget.
			const created = await createOn(new Date());
			await repository.markSkipped(created.id, {});

			await expect(repository.hasSettledToday(new Date(), {})).resolves.toBe(true);
		});

		test("ignores an earlier day's delivered report", async () => {
			const delivered = await createOn(new Date());
			await deliver(delivered.id, new Date());

			const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);

			await expect(repository.hasSettledToday(tomorrow, {})).resolves.toBe(false);
		});

		test('reads the UTC day the report was created on', async () => {
			const delivered = await createOn('2026-03-25T23:59:00.000Z');
			await deliver(delivered.id, new Date());

			await expect(
				repository.hasSettledToday(new Date('2026-03-25T00:00:00.000Z'), {}),
			).resolves.toBe(true);
			await expect(
				repository.hasSettledToday(new Date('2026-03-26T00:01:00.000Z'), {}),
			).resolves.toBe(false);
		});
	});

	describe('findLastCoveredDay', () => {
		function daily(date: string, value: number): InstanceMonitoringReport['dataPoints'] {
			return [{ kind: 'daily', name: 'billableExecutions', value, date }];
		}

		test('is null when nothing was ever delivered', async () => {
			await createOn(new Date());

			await expect(repository.findLastCoveredDay({})).resolves.toBeNull();
		});

		test('returns the latest daily date a delivered report carried', async () => {
			const delivered = await createOn(new Date(), [
				{ kind: 'daily', name: 'billableExecutions', value: 1, date: '2026-03-24' },
				{ kind: 'daily', name: 'billableExecutions', value: 2, date: REPORT_DATE },
			]);
			await deliver(delivered.id, new Date());

			await expect(repository.findLastCoveredDay({})).resolves.toBe(REPORT_DATE);
		});

		test('ignores failed reports, so their days are reported again', async () => {
			// The receiver answers 201 only once it saved the report, so a failure means
			// nothing was saved and the day is still owed. Reports pile up because the
			// scheduler creates a fresh one each day.
			const delivered = await createOn('2026-03-23T07:42:00.000Z', daily('2026-03-22', 1));
			await deliver(delivered.id, new Date());

			const failed = await createOn('2026-03-24T07:42:00.000Z', daily('2026-03-23', 2));
			await fail(failed.id, 'Network error', new Date());
			await createOn('2026-03-25T07:42:00.000Z', daily('2026-03-24', 3));

			await expect(repository.findLastCoveredDay({})).resolves.toBe('2026-03-22');
		});
	});

	describe('findLastDeliveryTime', () => {
		test('is null when nothing was ever delivered', async () => {
			await createOn(new Date());

			await expect(repository.findLastDeliveryTime({})).resolves.toBeNull();
		});

		test('returns the latest delivery time across delivered reports', async () => {
			const earlier = await createOn('2026-03-24T07:41:00.000Z');
			await deliver(earlier.id, new Date('2026-03-24T07:42:00.000Z'));

			const latest = await createOn('2026-03-25T07:42:00.000Z');
			const latestDeliveredAt = new Date('2026-03-25T07:42:13.000Z');
			await deliver(latest.id, latestDeliveredAt);

			const lastDelivery = await repository.findLastDeliveryTime({});

			expect(lastDelivery?.toISOString()).toBe(latestDeliveredAt.toISOString());
		});

		test('ignores reports that never reached the receiver', async () => {
			const delivered = await createOn('2026-03-24T07:41:00.000Z');
			const deliveredAt = new Date('2026-03-24T07:42:00.000Z');
			await deliver(delivered.id, deliveredAt);

			const failed = await createOn('2026-03-25T07:42:00.000Z');
			await fail(failed.id, 'Network error', new Date());
			const skipped = await createOn('2026-03-26T07:42:00.000Z');
			await repository.markSkipped(skipped.id, {});
			await createOn('2026-03-27T07:42:00.000Z');

			const lastDelivery = await repository.findLastDeliveryTime({});

			expect(lastDelivery?.toISOString()).toBe(deliveredAt.toISOString());
		});
	});

	describe('markSkipped', () => {
		test('settles a pending report as skipped', async () => {
			const { id } = await createOn(new Date());

			await repository.markSkipped(id, {});

			await expect(tableRepository.findOneByOrFail({ id })).resolves.toMatchObject({
				status: 'skipped_after_max_retries',
			});
		});

		test('leaves a report delivered when another process delivered it first', async () => {
			const { id } = await createOn(new Date());
			await deliver(id, new Date());

			await repository.markSkipped(id, {});

			await expect(tableRepository.findOneByOrFail({ id })).resolves.toMatchObject({
				status: 'delivered',
			});
		});
	});

	describe('markDelivered', () => {
		test.each(['pending', 'sending', 'skipped_after_max_retries'] as const)(
			'records acceptance from %s and keeps its days covered',
			async (status) => {
				const { id } = await createOn(new Date());
				await tableRepository.update({ id }, { status, attempts: 3, lastError: 'Network error' });
				const deliveredAt = new Date('2026-03-26T07:42:00.000Z');

				await expect(repository.markDelivered(id, deliveredAt, {})).resolves.toBe(true);

				await expect(tableRepository.findOneByOrFail({ id })).resolves.toMatchObject({
					status: 'delivered',
					attempts: 4,
					deliveredAt,
					lastAttemptAt: deliveredAt,
					lastError: null,
				});
				await expect(repository.findLastCoveredDay({})).resolves.toBe(REPORT_DATE);
			},
		);

		test('keeps an already delivered report unchanged on another acceptance', async () => {
			const { id } = await createOn(new Date());
			await deliver(id, new Date('2026-03-26T07:42:00.000Z'));
			const delivered = await tableRepository.findOneByOrFail({ id });

			await expect(
				repository.markDelivered(id, new Date('2026-03-26T07:57:00.000Z'), {}),
			).resolves.toBe(false);
			await expect(tableRepository.findOneByOrFail({ id })).resolves.toEqual(delivered);
		});

		test('stamps the delivery time, counts the attempt and clears any earlier error', async () => {
			const { id } = await createOn(new Date());
			await fail(id, 'Network error', new Date());
			const deliveredAt = new Date('2026-03-26T07:42:00.000Z');

			await deliver(id, deliveredAt);

			const stored = await tableRepository.findOneByOrFail({ id });
			expect(stored.deliveredAt?.toISOString()).toBe(deliveredAt.toISOString());
			expect(stored.attempts).toBe(2);
			expect(stored.lastError).toBeNull();
		});
	});

	describe('recordFailure', () => {
		test('counts the attempt and keeps the report undelivered', async () => {
			const { id } = await createOn(new Date());

			await fail(id, 'Network error', new Date());
			await fail(id, 'Still down', new Date());

			await expect(tableRepository.findOneByOrFail({ id })).resolves.toMatchObject({
				attempts: 2,
				lastError: 'Still down',
				deliveredAt: null,
			});
		});
	});

	describe('transaction context', () => {
		test('routes reads and writes through the supplied transaction and rolls back on failure', async () => {
			const failure = new Error('Roll back report changes');
			const day = new Date('2026-03-25T07:42:00.000Z');
			const deliveredAt = new Date('2026-03-25T08:00:00.000Z');

			await expect(
				Container.get(TransactionRunner).run({}, async (ctx) => {
					const created = await repository.createPending(DATA_POINTS, day, ctx);
					expect((await repository.findPending(ctx))?.id).toBe(created?.id);

					const claimedAt = await repository.claimForSend(created!.id, ctx);
					expect(await repository.releaseStaleSend(created!.id, claimedAt, ctx)).toBe(true);

					const secondClaim = await repository.claimForSend(created!.id, ctx);
					const dbNow = await repository.readDbNow(ctx);
					expect(
						await repository.recordFailure(created!.id, secondClaim!, 'Network error', dbNow, ctx),
					).toBe(true);

					expect(await repository.markDelivered(created!.id, deliveredAt, ctx)).toBe(true);
					expect(await repository.hasSettledToday(day, ctx)).toBe(true);
					expect(await repository.findLastCoveredDay(ctx)).toBe(REPORT_DATE);
					expect((await repository.findLastDeliveryTime(ctx))?.toISOString()).toBe(
						deliveredAt.toISOString(),
					);

					const skipped = await repository.createPending(
						DATA_POINTS,
						new Date('2026-03-26T07:42:00.000Z'),
						ctx,
					);
					expect(await repository.markSkipped(skipped!.id, ctx)).toBe(true);

					throw failure;
				}),
			).rejects.toBe(failure);

			await expect(tableRepository.count()).resolves.toBe(0);
		});
	});
});
