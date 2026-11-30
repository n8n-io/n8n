import { createHash } from 'node:crypto';

import { createWorkflow, testDb } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import {
	dbNowLiteral,
	ExecutionEntity,
	parseDbTime,
	TransactionRunner,
	TriggerEventKey,
	TriggerEventKeyRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { UserError } from '@n8n/errors';
import { DataSource } from '@n8n/typeorm';
import type { ExecutionStatus } from 'n8n-workflow';

import { createExecution } from '../../shared/db/executions';

describe('TriggerEventKeyRepository', () => {
	let repository: TriggerEventKeyRepository;
	let workflowId: string;
	let workflow: Awaited<ReturnType<typeof createWorkflow>>;

	const dataSource = () => Container.get(DataSource);

	const findRow = async (key: string) =>
		await dataSource().getRepository(TriggerEventKey).findOneBy({ key });

	const readDbNow = async () => {
		const isPostgres = Container.get(GlobalConfig).database.type === 'postgresdb';
		const [row]: { dbNow: Date | string }[] = await dataSource().query(
			`SELECT ${dbNowLiteral(isPostgres)} AS "dbNow"`,
		);
		return parseDbTime(row.dbNow).getTime();
	};

	const seedRow = async (
		key: string,
		options: {
			executionId?: string | null;
			status?: ExecutionStatus | null;
			expiresInMs?: number;
			windowSeconds?: number;
		} = {},
	) => {
		const now = await readDbNow();
		await dataSource()
			.getRepository(TriggerEventKey)
			.insert({
				key,
				workflowId,
				executionId: options.executionId ?? null,
				status: options.status ?? null,
				windowSeconds: options.windowSeconds ?? 60,
				expiresAt: new Date(now + (options.expiresInMs ?? 60_000)),
			});
	};

	const createOwner = async (status: ExecutionStatus) => {
		const execution = await createExecution({ status, finished: status === 'success' }, workflow);
		return execution.id;
	};

	const claimInput = (key: string, extra: Record<string, unknown> = {}) => ({
		key,
		workflowId,
		windowSeconds: 60,
		...extra,
	});

	const expectNoOwner = (row: TriggerEventKey | null) => {
		expect(row).not.toBeNull();
		expect(row?.executionId ?? null).toBeNull();
		expect(row?.status ?? null).toBeNull();
	};

	beforeAll(async () => {
		Container.get(GlobalConfig).database.postgresdb.poolSize = 4;
		await testDb.init();
		repository = Container.get(TriggerEventKeyRepository);
	});

	beforeEach(async () => {
		await testDb.truncate(['TriggerEventKey', 'ExecutionEntity', 'WorkflowEntity']);
		workflow = await createWorkflow();
		workflowId = workflow.id;
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	describe('schema', () => {
		it('creates the table with indexes on executionId and expiresAt and no foreign key', async () => {
			const runner = dataSource().createQueryRunner();
			try {
				const tableName = dataSource().getMetadata(TriggerEventKey).tableName;
				const table = await runner.getTable(tableName);

				expect(table).toBeDefined();
				expect(table?.columns.map((column) => column.name).sort()).toEqual(
					['executionId', 'expiresAt', 'key', 'status', 'windowSeconds', 'workflowId'].sort(),
				);
				expect(table?.primaryColumns.map((column) => column.name)).toEqual(['key']);
				const indexed = table?.indices.map((index) => index.columnNames.join(','));
				expect(indexed).toEqual(expect.arrayContaining(['executionId', 'expiresAt']));
				expect(table?.foreignKeys).toHaveLength(0);

				const column = (name: string) => table?.findColumnByName(name);
				const varchar = /^(character varying|varchar)$/;
				expect(column('key')?.type).toMatch(varchar);
				expect(column('key')?.length).toBe('255');
				expect(column('key')?.isNullable).toBe(false);
				expect(column('key')?.isPrimary).toBe(true);
				expect(column('workflowId')?.type).toMatch(varchar);
				expect(column('workflowId')?.length).toBe('36');
				expect(column('workflowId')?.isNullable).toBe(false);
				expect(column('executionId')?.type).toMatch(varchar);
				expect(column('executionId')?.length).toBe('36');
				expect(column('executionId')?.isNullable).toBe(true);
				expect(column('status')?.type).toMatch(varchar);
				expect(column('status')?.length).toBe('16');
				expect(column('status')?.isNullable).toBe(true);
				expect(column('windowSeconds')?.type).toMatch(/^(integer|int)$/);
				expect(column('windowSeconds')?.isNullable).toBe(false);
				expect(column('expiresAt')?.type).toMatch(
					/^(timestamp with time zone|timestamp|datetime)$/,
				);
				expect(column('expiresAt')?.isNullable).toBe(false);
			} finally {
				await runner.release();
			}
		});
	});

	describe('claim of a new key', () => {
		it('inserts an unowned row that expires one window after the database time', async () => {
			const before = await readDbNow();

			const result = await repository.claim(claimInput('new-key', { windowSeconds: 120 }), {});

			const after = await readDbNow();
			expect(result).toEqual({ kind: 'claimed' });
			const row = await findRow('new-key');
			expectNoOwner(row);
			expect(row?.workflowId).toBe(workflowId);
			expect(row?.windowSeconds).toBe(120);
			const expiresAt = parseDbTime(row!.expiresAt).getTime();
			expect(expiresAt).toBeGreaterThanOrEqual(before + 120_000);
			expect(expiresAt).toBeLessThanOrEqual(after + 120_000);
		});
	});

	describe('claim of an existing key', () => {
		it('rule 1: takes over a live row when redelivered is false', async () => {
			const owner = await createOwner('running');
			await seedRow('k', { executionId: owner });

			const result = await repository.claim(claimInput('k', { redelivered: false }), {});

			expect(result).toEqual({ kind: 'claimed' });
			expectNoOwner(await findRow('k'));
		});

		it('rule 1 beats a finished owner whose status is accepted', async () => {
			const owner = await createOwner('success');
			await seedRow('k', { executionId: owner, status: 'success' });

			const result = await repository.claim(claimInput('k', { redelivered: false }), {});

			expect(result).toEqual({ kind: 'claimed' });
		});

		it('does not apply rule 1 when redelivered is true', async () => {
			const owner = await createOwner('running');
			await seedRow('k', { executionId: owner });

			const result = await repository.claim(claimInput('k', { redelivered: true }), {});

			expect(result).toEqual({ kind: 'duplicate', outcome: 'in-progress' });
		});

		it('does not apply rule 1 when redelivered is undefined', async () => {
			const owner = await createOwner('running');
			await seedRow('k', { executionId: owner });

			const result = await repository.claim(claimInput('k'), {});

			expect(result).toEqual({ kind: 'duplicate', outcome: 'in-progress' });
		});

		it('rule 2: takes over a row whose window has passed', async () => {
			const owner = await createOwner('running');
			await seedRow('k', { executionId: owner, expiresInMs: -1000 });

			const result = await repository.claim(claimInput('k', { redelivered: true }), {});

			expect(result).toEqual({ kind: 'claimed' });
			expectNoOwner(await findRow('k'));
		});

		it('rule 2 beats an accepted final status', async () => {
			const owner = await createOwner('success');
			await seedRow('k', { executionId: owner, status: 'success', expiresInMs: -1000 });

			const result = await repository.claim(claimInput('k', { redelivered: true }), {});

			expect(result).toEqual({ kind: 'claimed' });
		});

		it('rule 3: reports succeeded when the key row status is accepted', async () => {
			const owner = await createOwner('success');
			await seedRow('k', { executionId: owner, status: 'success' });

			const result = await repository.claim(claimInput('k', { redelivered: true }), {});

			expect(result).toEqual({ kind: 'duplicate', outcome: 'succeeded' });
			expect((await findRow('k'))?.executionId).toBe(owner);
		});

		it('rule 3: reports succeeded when the owner execution finished with an accepted status', async () => {
			const owner = await createOwner('success');
			await seedRow('k', { executionId: owner });

			const result = await repository.claim(claimInput('k', { redelivered: true }), {});

			expect(result).toEqual({ kind: 'duplicate', outcome: 'succeeded' });
		});

		it('rule 3: honours a custom acceptedStatuses list', async () => {
			const owner = await createOwner('error');
			await seedRow('k', { executionId: owner, status: 'error' });

			const result = await repository.claim(
				claimInput('k', { redelivered: true, acceptedStatuses: ['success', 'error'] }),
				{},
			);

			expect(result).toEqual({ kind: 'duplicate', outcome: 'succeeded' });
		});

		it('rule 4: takes over when the key row status is not accepted', async () => {
			const owner = await createOwner('error');
			await seedRow('k', { executionId: owner, status: 'error' });

			const result = await repository.claim(claimInput('k', { redelivered: true }), {});

			expect(result).toEqual({ kind: 'claimed' });
			expectNoOwner(await findRow('k'));
		});

		it.each<ExecutionStatus>(['error', 'canceled'])(
			'rule 4: takes over when the owner execution ended as %s and the key row has no status',
			async (status) => {
				const owner = await createOwner(status);
				await seedRow('k', { executionId: owner });

				const result = await repository.claim(claimInput('k', { redelivered: true }), {});

				expect(result).toEqual({ kind: 'claimed' });
			},
		);

		it('rule 4: the key row status wins over the owner execution status', async () => {
			const owner = await createOwner('success');
			await seedRow('k', { executionId: owner, status: 'error' });

			const result = await repository.claim(claimInput('k', { redelivered: true }), {});

			expect(result).toEqual({ kind: 'claimed' });
		});

		it('rule 5: takes over when the owner execution crashed', async () => {
			const owner = await createOwner('crashed');
			await seedRow('k', { executionId: owner });

			const result = await repository.claim(claimInput('k', { redelivered: true }), {});

			expect(result).toEqual({ kind: 'claimed' });
			expectNoOwner(await findRow('k'));
		});

		it('rule 5: takes over when the owner execution is gone', async () => {
			await seedRow('k', { executionId: '2147480000' });

			const result = await repository.claim(claimInput('k', { redelivered: true }), {});

			expect(result).toEqual({ kind: 'claimed' });
		});

		it.each<ExecutionStatus>(['new', 'running', 'waiting', 'unknown'])(
			'rule 6: reports in-progress when the owner execution is %s',
			async (status) => {
				const owner = await createOwner(status);
				await seedRow('k', { executionId: owner });

				const result = await repository.claim(claimInput('k', { redelivered: true }), {});

				expect(result).toEqual({ kind: 'duplicate', outcome: 'in-progress' });
				expect((await findRow('k'))?.executionId).toBe(owner);
			},
		);

		it('strips crashed from acceptedStatuses', async () => {
			const owner = await createOwner('crashed');
			await seedRow('k', { executionId: owner, status: 'crashed' });

			const result = await repository.claim(
				claimInput('k', { redelivered: true, acceptedStatuses: ['crashed'] }),
				{},
			);

			expect(result).toEqual({ kind: 'claimed' });
		});

		it.each<ExecutionStatus>(['new', 'running', 'unknown', 'waiting'])(
			'ignores non-terminal %s in acceptedStatuses',
			async (status) => {
				const owner = await createOwner('success');
				await seedRow('k', { executionId: owner, status: 'success' });

				const result = await repository.claim(
					claimInput('k', { redelivered: true, acceptedStatuses: [status] }),
					{},
				);

				expect(result).toEqual({ kind: 'claimed' });
			},
		);

		it.each(['abc', '1e3', '-5', '12.5', '99999999999999999999'])(
			'treats the owner id %s as gone and takes over',
			async (executionId) => {
				await seedRow('k', { executionId });

				const result = await repository.claim(claimInput('k', { redelivered: true }), {});

				expect(result).toEqual({ kind: 'claimed' });
				expectNoOwner(await findRow('k'));
			},
		);

		it('reports succeeded when the owner is gone but the key row status is accepted', async () => {
			await seedRow('k', { executionId: '2147480000', status: 'success' });

			const result = await repository.claim(claimInput('k', { redelivered: true }), {});

			expect(result).toEqual({ kind: 'duplicate', outcome: 'succeeded' });
		});

		it('still sees an owner execution that was soft-deleted', async () => {
			const owner = await createOwner('running');
			await dataSource().getRepository(ExecutionEntity).softDelete({ id: owner });
			await seedRow('k', { executionId: owner });

			const result = await repository.claim(claimInput('k', { redelivered: true }), {});

			expect(result).toEqual({ kind: 'duplicate', outcome: 'in-progress' });
		});
	});

	describe('take-over', () => {
		it('clears the owner and status and resets the window', async () => {
			const owner = await createOwner('error');
			await seedRow('k', {
				executionId: owner,
				status: 'error',
				windowSeconds: 30,
				expiresInMs: 5_000,
			});
			const before = await readDbNow();

			await repository.claim(claimInput('k', { redelivered: true, windowSeconds: 90 }), {});

			const after = await readDbNow();
			const row = await findRow('k');
			expectNoOwner(row);
			expect(row?.windowSeconds).toBe(90);
			const expiresAt = parseDbTime(row!.expiresAt).getTime();
			expect(expiresAt).toBeGreaterThanOrEqual(before + 90_000);
			expect(expiresAt).toBeLessThanOrEqual(after + 90_000);
		});

		it('takes over a row that has no owner yet', async () => {
			await seedRow('k', { executionId: null, expiresInMs: -1000 });

			const result = await repository.claim(claimInput('k', { redelivered: true }), {});

			expect(result).toEqual({ kind: 'claimed' });
		});
	});

	describe('conflicting row deleted before the lock', () => {
		it.skipIf(Container.get(GlobalConfig).database.type !== 'postgresdb')(
			'retries the insert once and claims',
			async () => {
				await seedRow('k');
				const queryRunnerPrototype = Object.getPrototypeOf(dataSource().createQueryRunner());
				const original = queryRunnerPrototype.query as (...args: unknown[]) => Promise<unknown>;
				let inserts = 0;
				vi.spyOn(queryRunnerPrototype, 'query').mockImplementation(async function (
					this: unknown,
					...args: unknown[]
				) {
					const result = await original.apply(this, args);
					const sql = String(args[0]);
					if (/^\s*insert/i.test(sql) && sql.includes('trigger_event_key')) {
						inserts++;
						if (inserts === 1)
							await dataSource().getRepository(TriggerEventKey).delete({ key: 'k' });
					}
					return result;
				});

				const result = await repository.claim(claimInput('k', { redelivered: true }), {});

				expect(result).toEqual({ kind: 'claimed' });
				expect(inserts).toBe(2);
				expectNoOwner(await findRow('k'));
			},
		);
	});

	describe('transactions', () => {
		it('joins the transaction of the context it is given', async () => {
			await expect(
				Container.get(TransactionRunner).run({}, async (ctx) => {
					await repository.claim(claimInput('k'), ctx);
					throw new Error('roll back');
				}),
			).rejects.toThrow('roll back');

			expect(await findRow('k')).toBeNull();
			expect(await repository.claim(claimInput('k'), {})).toEqual({ kind: 'claimed' });
		});

		it('rolls a take-over back with the caller transaction', async () => {
			const owner = await createOwner('error');
			await seedRow('k', { executionId: owner, status: 'error' });

			await expect(
				Container.get(TransactionRunner).run({}, async (ctx) => {
					expect(await repository.claim(claimInput('k', { redelivered: true }), ctx)).toEqual({
						kind: 'claimed',
					});
					throw new Error('roll back');
				}),
			).rejects.toThrow('roll back');

			const row = await findRow('k');
			expect(row?.executionId).toBe(owner);
			expect(row?.status).toBe('error');
		});
	});

	describe('claim validation', () => {
		it('rejects an empty key', async () => {
			await expect(repository.claim(claimInput(''), {})).rejects.toThrow(UserError);
		});

		describe('a key over 255 characters', () => {
			const prefix = `t1:${'w'.repeat(36)}:${'n'.repeat(36)}:`;
			const longKey = (suffix: string) => `${prefix}${suffix.repeat(300)}`;
			const storedKeys = async () =>
				(await dataSource().getRepository(TriggerEventKey).find()).map((row) => row.key);

			it('is stored shortened to at most 255 characters and keeps its prefix', async () => {
				const key = longKey('a');

				expect(await repository.claim(claimInput(key), {})).toEqual({ kind: 'claimed' });

				const [stored] = await storedKeys();
				expect(stored.length).toBeLessThanOrEqual(255);
				expect(stored.startsWith(prefix)).toBe(true);
				expect(await findRow(key)).toBeNull();
			});

			it('is stored under the same shortened key every time', async () => {
				const key = longKey('a');

				await repository.claim(claimInput(key), {});
				await testDb.truncate(['TriggerEventKey']);
				await repository.claim(claimInput(key), {});

				const [again] = await storedKeys();
				const expected = `${key.slice(0, 190)}:${createHash('sha256').update(key).digest('hex')}`;
				expect(again).toBe(expected);
			});

			it('stores two different long keys with the same prefix under different keys', async () => {
				const first = await repository.claim(claimInput(longKey('a')), {});
				const second = await repository.claim(claimInput(longKey('b')), {});

				expect(first).toEqual({ kind: 'claimed' });
				expect(second).toEqual({ kind: 'claimed' });
				const stored = await storedKeys();
				expect(new Set(stored).size).toBe(2);
				expect(stored.every((key) => key.length <= 255)).toBe(true);
			});

			it('detects a duplicate of the same long key', async () => {
				const key = longKey('a');
				await repository.claim(claimInput(key), {});

				const result = await repository.claim(claimInput(key), {});

				expect(result).toEqual({ kind: 'duplicate', outcome: 'in-progress' });
				expect(await storedKeys()).toHaveLength(1);
			});
		});

		it('accepts a key of 255 characters', async () => {
			const key = 'a'.repeat(255);

			expect(await repository.claim(claimInput(key), {})).toEqual({ kind: 'claimed' });
		});

		it.each([0, -1, 1.5, Number.NaN])('rejects windowSeconds %s', async (windowSeconds) => {
			await expect(repository.claim(claimInput('k', { windowSeconds }), {})).rejects.toThrow(
				UserError,
			);
		});

		it('clamps windowSeconds to 3600', async () => {
			const before = await readDbNow();

			await repository.claim(claimInput('k', { windowSeconds: 7200 }), {});

			const row = await findRow('k');
			expect(row?.windowSeconds).toBe(3600);
			expect(parseDbTime(row!.expiresAt).getTime()).toBeLessThan(before + 3600_000 + 60_000);
		});

		it('keeps windowSeconds 3600 and clamps 3601', async () => {
			await repository.claim(claimInput('at', { windowSeconds: 3600 }), {});
			await repository.claim(claimInput('over', { windowSeconds: 3601 }), {});

			expect((await findRow('at'))?.windowSeconds).toBe(3600);
			expect((await findRow('over'))?.windowSeconds).toBe(3600);
		});

		it('rejects Infinity as windowSeconds', async () => {
			await expect(
				repository.claim(claimInput('k', { windowSeconds: Number.POSITIVE_INFINITY }), {}),
			).rejects.toThrow(UserError);
		});

		it('defaults acceptedStatuses to success only', async () => {
			const owner = await createOwner('error');
			await seedRow('k', { executionId: owner, status: 'error' });

			expect(await repository.claim(claimInput('k', { redelivered: true }), {})).toEqual({
				kind: 'claimed',
			});
		});
	});

	describe('setOwner', () => {
		it('sets the owner of an unowned row', async () => {
			await repository.claim(claimInput('k'), {});
			const owner = await createOwner('running');

			await repository.setOwner('k', owner, {});

			expect((await findRow('k'))?.executionId).toBe(owner);
		});

		it('sets the owner of a row claimed with a key over 255 characters', async () => {
			const key = `t1:${'w'.repeat(36)}:${'n'.repeat(36)}:${'a'.repeat(300)}`;
			await repository.claim(claimInput(key), {});
			const owner = await createOwner('running');

			await repository.setOwner(key, owner, {});

			const [stored] = await dataSource().getRepository(TriggerEventKey).find();
			expect(stored.executionId).toBe(owner);
		});

		it('throws when the row already has an owner', async () => {
			const first = await createOwner('running');
			const second = await createOwner('running');
			await seedRow('k', { executionId: first });

			await expect(repository.setOwner('k', second, {})).rejects.toThrow();

			expect((await findRow('k'))?.executionId).toBe(first);
		});
	});

	describe('setOutcome', () => {
		it('stores the status and renews the window from the database time', async () => {
			const owner = await createOwner('success');
			await seedRow('k', { executionId: owner, windowSeconds: 300, expiresInMs: 1_000 });
			const before = await readDbNow();

			await repository.setOutcome(owner, 'success', {});

			const after = await readDbNow();
			const row = await findRow('k');
			expect(row?.status).toBe('success');
			const expiresAt = parseDbTime(row!.expiresAt).getTime();
			expect(expiresAt).toBeGreaterThanOrEqual(before + 300_000);
			expect(expiresAt).toBeLessThanOrEqual(after + 300_000);
		});

		it('updates only the row owned by the execution', async () => {
			const owner = await createOwner('success');
			const other = await createOwner('running');
			await seedRow('mine', { executionId: owner });
			await seedRow('theirs', { executionId: other });
			const theirsBefore = await findRow('theirs');

			await repository.setOutcome(owner, 'error', {});

			expect((await findRow('mine'))?.status).toBe('error');
			const theirsAfter = await findRow('theirs');
			expect(theirsAfter?.status ?? null).toBeNull();
			expect(theirsAfter?.expiresAt).toEqual(theirsBefore?.expiresAt);
		});

		it('does nothing when no row belongs to the execution', async () => {
			const owner = await createOwner('success');
			await seedRow('k', { executionId: null });

			await expect(repository.setOutcome(owner, 'success', {})).resolves.toBeUndefined();

			expect((await findRow('k'))?.status ?? null).toBeNull();
		});
	});

	describe('deleteExpired', () => {
		const minute = 60_000;

		it('deletes only rows expired more than ten minutes ago', async () => {
			await seedRow('old', { expiresInMs: -11 * minute });
			await seedRow('recent', { expiresInMs: -9 * minute });
			await seedRow('live', { expiresInMs: minute });

			const deleted = await repository.deleteExpired(100, {});

			expect(deleted).toBe(1);
			expect(await findRow('old')).toBeNull();
			expect(await findRow('recent')).not.toBeNull();
			expect(await findRow('live')).not.toBeNull();
		});

		it('deletes at most batchSize rows per call until drained', async () => {
			for (let index = 0; index < 5; index++) {
				await seedRow(`old-${index}`, { expiresInMs: -20 * minute });
			}

			expect(await repository.deleteExpired(2, {})).toBe(2);
			expect(await repository.deleteExpired(2, {})).toBe(2);
			expect(await repository.deleteExpired(2, {})).toBe(1);
			expect(await repository.deleteExpired(2, {})).toBe(0);
			expect(await dataSource().getRepository(TriggerEventKey).count()).toBe(0);
		});
	});
});
