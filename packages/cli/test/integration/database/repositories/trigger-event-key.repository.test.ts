import assert from 'node:assert';
import { createHash } from 'node:crypto';

import { createWorkflow, testDb } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import {
	dbTxNowLiteral,
	ExecutionEntity,
	parseDbTime,
	TransactionRunner,
	TriggerEventKey,
	TriggerEventKeyRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';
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
			`SELECT ${dbTxNowLiteral(isPostgres)} AS "dbNow"`,
		);
		return parseDbTime(row.dbNow).getTime();
	};

	const seedRow = async (
		key: string,
		options: {
			executionId?: string | null;
			claimId?: string | null;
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
				claimId: options.claimId ?? null,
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

	describe('claim of a new key', () => {
		it('inserts an unowned row that holds the claim token and expires after the claim timeout', async () => {
			const before = await readDbNow();

			const result = await repository.claim(claimInput('new-key', { windowSeconds: 600 }), {});

			const after = await readDbNow();
			expect(result).toEqual({ kind: 'claimed', claimId: expect.any(String) });
			const row = await findRow('new-key');
			expectNoOwner(row);
			expect(row?.claimId).toBe(result.kind === 'claimed' ? result.claimId : undefined);
			expect(row?.workflowId).toBe(workflowId);
			expect(row?.windowSeconds).toBe(600);
			const expiresAt = parseDbTime(row!.expiresAt).getTime();
			expect(expiresAt).toBeGreaterThanOrEqual(before + 120_000);
			expect(expiresAt).toBeLessThanOrEqual(after + 120_000);
		});
	});

	describe('claim timeout', () => {
		it('holds a claim for the claim timeout when the window is shorter', async () => {
			const before = await readDbNow();

			await repository.claim(claimInput('short', { windowSeconds: 5 }), {});

			const after = await readDbNow();
			const expiresAt = parseDbTime((await findRow('short'))!.expiresAt).getTime();
			expect(expiresAt).toBeGreaterThanOrEqual(before + 120_000);
			expect(expiresAt).toBeLessThanOrEqual(after + 120_000);
		});
	});

	describe('claim of an existing key', () => {
		it('rule 1: takes over a live row when redelivered is false', async () => {
			const owner = await createOwner('running');
			await seedRow('k', { executionId: owner });

			const result = await repository.claim(claimInput('k', { redelivered: false }), {});

			expect(result).toEqual({ kind: 'claimed', claimId: expect.any(String) });
			expectNoOwner(await findRow('k'));
		});

		it('rule 1 beats a finished owner whose status is accepted', async () => {
			const owner = await createOwner('success');
			await seedRow('k', { executionId: owner, status: 'success' });

			const result = await repository.claim(claimInput('k', { redelivered: false }), {});

			expect(result).toEqual({ kind: 'claimed', claimId: expect.any(String) });
		});

		it.each([true, undefined])(
			'does not apply rule 1 when redelivered is %s',
			async (redelivered) => {
				const owner = await createOwner('running');
				await seedRow('k', { executionId: owner });

				const result = await repository.claim(claimInput('k', { redelivered }), {});

				expect(result).toEqual({ kind: 'duplicate', outcome: 'in-progress' });
			},
		);

		it('rule 2: takes over a row whose window has passed', async () => {
			const owner = await createOwner('running');
			await seedRow('k', { executionId: owner, expiresInMs: -1000 });

			const result = await repository.claim(claimInput('k', { redelivered: true }), {});

			expect(result).toEqual({ kind: 'claimed', claimId: expect.any(String) });
			expectNoOwner(await findRow('k'));
		});

		it('rule 2 beats an accepted final status', async () => {
			const owner = await createOwner('success');
			await seedRow('k', { executionId: owner, status: 'success', expiresInMs: -1000 });

			const result = await repository.claim(claimInput('k', { redelivered: true }), {});

			expect(result).toEqual({ kind: 'claimed', claimId: expect.any(String) });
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

		it('rule 3: accepts the owner execution status from a custom acceptedStatuses list', async () => {
			const owner = await createOwner('error');
			await seedRow('k', { executionId: owner });

			const result = await repository.claim(
				claimInput('k', { redelivered: true, acceptedStatuses: ['error'] }),
				{},
			);

			expect(result).toEqual({ kind: 'duplicate', outcome: 'succeeded' });
		});

		it.each<ExecutionStatus>(['error', 'canceled'])(
			'rule 4: takes over when the owner execution ended as %s and the key row has no status',
			async (status) => {
				const owner = await createOwner(status);
				await seedRow('k', { executionId: owner });

				const result = await repository.claim(claimInput('k', { redelivered: true }), {});

				expect(result).toEqual({ kind: 'claimed', claimId: expect.any(String) });
			},
		);

		it('rule 4: the key row status wins over the owner execution status', async () => {
			const owner = await createOwner('success');
			await seedRow('k', { executionId: owner, status: 'error' });

			const result = await repository.claim(claimInput('k', { redelivered: true }), {});

			expect(result).toEqual({ kind: 'claimed', claimId: expect.any(String) });
		});

		it('rule 5: takes over when the owner execution crashed', async () => {
			const owner = await createOwner('crashed');
			await seedRow('k', { executionId: owner });

			const result = await repository.claim(claimInput('k', { redelivered: true }), {});

			expect(result).toEqual({ kind: 'claimed', claimId: expect.any(String) });
			expectNoOwner(await findRow('k'));
		});

		it.each<ExecutionStatus>(['running', 'waiting'])(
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

			expect(result).toEqual({ kind: 'claimed', claimId: expect.any(String) });
		});

		it.each(['abc', '2147480000', '2147483648'])(
			'rule 5: takes over when the owner id %s matches no execution',
			async (executionId) => {
				await seedRow('k', { executionId });

				const result = await repository.claim(claimInput('k', { redelivered: true }), {});

				expect(result).toEqual({ kind: 'claimed', claimId: expect.any(String) });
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
			expect(expiresAt).toBeGreaterThanOrEqual(before + 120_000);
			expect(expiresAt).toBeLessThanOrEqual(after + 120_000);
		});

		it('takes over a row that has no owner yet', async () => {
			await seedRow('k', { executionId: null, expiresInMs: -1000 });

			const result = await repository.claim(claimInput('k', { redelivered: true }), {});

			expect(result).toEqual({ kind: 'claimed', claimId: expect.any(String) });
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

				expect(result).toEqual({ kind: 'claimed', claimId: expect.any(String) });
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
			expect(await repository.claim(claimInput('k'), {})).toEqual({
				kind: 'claimed',
				claimId: expect.any(String),
			});
		});

		it('rolls a take-over back with the caller transaction', async () => {
			const owner = await createOwner('error');
			await seedRow('k', { executionId: owner, status: 'error' });

			await expect(
				Container.get(TransactionRunner).run({}, async (ctx) => {
					expect(await repository.claim(claimInput('k', { redelivered: true }), ctx)).toEqual({
						kind: 'claimed',
						claimId: expect.any(String),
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
			await expect(repository.claim(claimInput(''), {})).rejects.toThrow(UnexpectedError);
		});

		describe('a key over 255 characters', () => {
			const prefix = `t1:${'w'.repeat(36)}:${'n'.repeat(36)}:`;
			const longKey = (suffix: string) => `${prefix}${suffix.repeat(300)}`;
			const storedKeys = async () =>
				(await dataSource().getRepository(TriggerEventKey).find()).map((row) => row.key);

			it('is stored as its first 190 characters and its SHA-256 digest', async () => {
				const key = longKey('a');

				expect(await repository.claim(claimInput(key), {})).toEqual({
					kind: 'claimed',
					claimId: expect.any(String),
				});

				const expected = `${key.slice(0, 190)}:${createHash('sha256').update(key).digest('hex')}`;
				expect(expected).toHaveLength(255);
				expect(await storedKeys()).toEqual([expected]);
			});

			it('detects a duplicate of the same long key', async () => {
				const key = longKey('a');
				await repository.claim(claimInput(key), {});

				const result = await repository.claim(claimInput(key), {});

				expect(result).toEqual({ kind: 'duplicate', outcome: 'in-progress' });
				expect(await storedKeys()).toHaveLength(1);
			});
		});

		it('stores a key of 255 characters unchanged', async () => {
			const key = 'a'.repeat(255);

			expect(await repository.claim(claimInput(key), {})).toEqual({
				kind: 'claimed',
				claimId: expect.any(String),
			});

			expect(await findRow(key)).not.toBeNull();
		});

		it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 31])(
			'rejects windowSeconds %s',
			async (windowSeconds) => {
				await expect(repository.claim(claimInput('k', { windowSeconds }), {})).rejects.toThrow(
					UnexpectedError,
				);
			},
		);

		it('keeps a window longer than one hour', async () => {
			await repository.claim(claimInput('day', { windowSeconds: 86_400 }), {});

			expect((await findRow('day'))?.windowSeconds).toBe(86_400);
		});
	});

	describe('claim of a key held by a pending claim', () => {
		it('returns an in-progress duplicate while the claim has not expired', async () => {
			await seedRow('k', { claimId: 'pending' });

			const result = await repository.claim(claimInput('k', { redelivered: true }), {});

			expect(result).toEqual({ kind: 'duplicate', outcome: 'in-progress' });
			expect((await findRow('k'))?.claimId).toBe('pending');
		});

		it('takes over a claim that expired without an execution', async () => {
			await seedRow('k', { claimId: 'abandoned', expiresInMs: -1_000 });

			const result = await repository.claim(claimInput('k', { redelivered: true }), {});

			expect(result).toEqual({ kind: 'claimed', claimId: expect.any(String) });
			const row = await findRow('k');
			expect(row?.claimId).not.toBe('abandoned');
			expect(row?.claimId).toBe(result.kind === 'claimed' ? result.claimId : undefined);
		});
	});

	describe('attach', () => {
		it('gives the key to the execution, clears the claim and starts the window', async () => {
			const claimed = await repository.claim(claimInput('k', { windowSeconds: 300 }), {});
			assert(claimed.kind === 'claimed');
			const owner = await createOwner('running');
			const before = await readDbNow();

			expect(await repository.attach('k', claimed.claimId, owner, {})).toBe(true);

			const after = await readDbNow();
			const row = await findRow('k');
			expect(row?.executionId).toBe(owner);
			expect(row?.claimId).toBeNull();
			const expiresAt = parseDbTime(row!.expiresAt).getTime();
			expect(expiresAt).toBeGreaterThanOrEqual(before + 300_000);
			expect(expiresAt).toBeLessThanOrEqual(after + 300_000);
		});

		it('attaches a claim of a key over 255 characters', async () => {
			const key = `t1:${'w'.repeat(36)}:${'n'.repeat(36)}:${'a'.repeat(300)}`;
			const claimed = await repository.claim(claimInput(key), {});
			assert(claimed.kind === 'claimed');
			const owner = await createOwner('running');

			expect(await repository.attach(key, claimed.claimId, owner, {})).toBe(true);

			const [stored] = await dataSource().getRepository(TriggerEventKey).find();
			expect(stored.executionId).toBe(owner);
		});

		it('returns false and changes nothing when another claim took the key', async () => {
			await seedRow('k', { claimId: 'theirs' });
			const owner = await createOwner('running');

			expect(await repository.attach('k', 'mine', owner, {})).toBe(false);

			const row = await findRow('k');
			expect(row?.claimId).toBe('theirs');
			expect(row?.executionId).toBeNull();
		});
	});

	describe('release', () => {
		it('deletes the row of its own pending claim', async () => {
			const claimed = await repository.claim(claimInput('k'), {});
			assert(claimed.kind === 'claimed');

			await repository.release('k', claimed.claimId, {});

			expect(await findRow('k')).toBeNull();
		});

		it('keeps a row that another claim holds', async () => {
			await seedRow('k', { claimId: 'theirs' });

			await repository.release('k', 'mine', {});

			expect((await findRow('k'))?.claimId).toBe('theirs');
		});

		it('keeps a row that an execution owns', async () => {
			const claimed = await repository.claim(claimInput('k'), {});
			assert(claimed.kind === 'claimed');
			const owner = await createOwner('running');
			await repository.attach('k', claimed.claimId, owner, {});

			await repository.release('k', claimed.claimId, {});

			expect((await findRow('k'))?.executionId).toBe(owner);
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
