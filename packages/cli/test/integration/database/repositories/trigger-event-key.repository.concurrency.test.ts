import { createWorkflow, testDb } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import {
	dbNowPlusMsLiteral,
	parseDbTime,
	TransactionRunner,
	TRIGGER_EVENT_KEY_PRUNE_GRACE_MS,
	TriggerEventKey,
	TriggerEventKeyRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

const PARALLEL_CLAIMS = 8;
const TEST_TIMEOUT_MS = 20_000;

const withTimeout = async <T>(promise: Promise<T>, label: string): Promise<T> => {
	let timer: NodeJS.Timeout | undefined;
	const timeout = new Promise<never>((_resolve, reject) => {
		timer = setTimeout(() => reject(new Error(`${label} timed out`)), TEST_TIMEOUT_MS - 5_000);
	});
	try {
		return await Promise.race([promise, timeout]);
	} finally {
		clearTimeout(timer);
	}
};

const sleep = async (ms: number) => await new Promise((resolve) => setTimeout(resolve, ms));

describe('TriggerEventKeyRepository concurrency', () => {
	let repository: TriggerEventKeyRepository;
	let transactionRunner: TransactionRunner;
	let workflowId: string;
	let isPostgres: boolean;

	const dataSource = () => Container.get(DataSource);

	const claimInput = (key: string) => ({ key, workflowId, windowSeconds: 60 });

	beforeAll(async () => {
		Container.get(GlobalConfig).database.postgresdb.poolSize = 4;
		await testDb.init();
		repository = Container.get(TriggerEventKeyRepository);
		transactionRunner = Container.get(TransactionRunner);
		isPostgres = Container.get(GlobalConfig).database.type === 'postgresdb';
	});

	beforeEach(async () => {
		await testDb.truncate(['TriggerEventKey', 'ExecutionEntity', 'WorkflowEntity']);
		workflowId = (await createWorkflow()).id;
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	describe('concurrent claims of one key', () => {
		it(
			'claims exactly once across parallel transactions on a new key',
			async () => {
				const results = await withTimeout(
					Promise.all(
						Array.from({ length: PARALLEL_CLAIMS }, async () => {
							return await transactionRunner.run(
								{},
								async (ctx) => await repository.claim(claimInput('same-key'), ctx),
							);
						}),
					),
					'parallel claims',
				);

				expect(results.filter((result) => result.kind === 'claimed')).toHaveLength(1);
				expect(results.filter((result) => result.kind === 'duplicate')).toEqual(
					Array.from({ length: PARALLEL_CLAIMS - 1 }, () => ({
						kind: 'duplicate',
						outcome: 'in-progress',
					})),
				);
				expect(await dataSource().getRepository(TriggerEventKey).count()).toBe(1);
			},
			TEST_TIMEOUT_MS,
		);

		it(
			'claims exactly once for each key when several keys race together',
			async () => {
				const keys = ['key-a', 'key-b', 'key-c'];

				const results = await withTimeout(
					Promise.all(
						keys.flatMap((key) =>
							Array.from({ length: 4 }, async () => {
								return await transactionRunner.run(
									{},
									async (ctx) => await repository.claim(claimInput(key), ctx),
								);
							}),
						),
					),
					'parallel claims over several keys',
				);

				expect(results.filter((result) => result.kind === 'claimed')).toHaveLength(keys.length);
				expect(await dataSource().getRepository(TriggerEventKey).count()).toBe(keys.length);
			},
			TEST_TIMEOUT_MS,
		);

		it(
			'lets exactly one of two parallel take-overs of an expired row claim it',
			async () => {
				await dataSource()
					.getRepository(TriggerEventKey)
					.insert({
						key: 'expired-key',
						workflowId,
						executionId: null,
						status: null,
						windowSeconds: 60,
						expiresAt: new Date(Date.now() - 60_000),
					});

				const results = await withTimeout(
					Promise.all(
						Array.from({ length: 2 }, async () => {
							return await transactionRunner.run(
								{},
								async (ctx) => await repository.claim(claimInput('expired-key'), ctx),
							);
						}),
					),
					'parallel take-overs',
				);

				expect(results.filter((result) => result.kind === 'claimed')).toHaveLength(1);
				expect(results.filter((result) => result.kind === 'duplicate')).toHaveLength(1);
			},
			TEST_TIMEOUT_MS,
		);
	});

	describe('conflicting insert', () => {
		it(
			'reports a new row only for the inserting statement',
			async () => {
				const runInsert = async (key: string) => {
					return await dataSource().transaction(async (tx) => {
						const query = tx
							.createQueryBuilder()
							.insert()
							.into(TriggerEventKey)
							.values({
								key,
								workflowId,
								executionId: null,
								status: null,
								windowSeconds: 60,
								expiresAt: () => dbNowPlusMsLiteral(isPostgres, 60_000),
							})
							.orIgnore();
						if (isPostgres) query.returning('"key"');
						const [sql, parameters] = query.getQueryAndParameters();
						const result = await tx.queryRunner!.query(sql, parameters, true);
						return { affected: result.affected ?? 0, records: result.records as unknown[] };
					});
				};

				const first = await withTimeout(runInsert('insert-key'), 'first insert');
				const second = await withTimeout(runInsert('insert-key'), 'second insert');

				expect(first.affected).toBe(1);
				expect(second.affected).toBe(0);
				if (isPostgres) {
					expect(first.records).toEqual([{ key: 'insert-key' }]);
					expect(second.records).toEqual([]);
				}
				expect(await dataSource().getRepository(TriggerEventKey).count()).toBe(1);
			},
			TEST_TIMEOUT_MS,
		);

		it(
			'claims nothing when the key exists',
			async () => {
				await repository.claim(claimInput('existing-key'), {});

				const result = await repository.claim(claimInput('existing-key'), {});

				expect(result).toEqual({ kind: 'duplicate', outcome: 'in-progress' });
			},
			TEST_TIMEOUT_MS,
		);
	});

	describe('prune against a take-over', () => {
		it(
			'does not delete a row that a take-over renewed',
			async () => {
				const staleExpiry = new Date(Date.now() - TRIGGER_EVENT_KEY_PRUNE_GRACE_MS - 60_000);
				await dataSource().getRepository(TriggerEventKey).insert({
					key: 'stale-key',
					workflowId,
					executionId: null,
					status: null,
					windowSeconds: 60,
					expiresAt: staleExpiry,
				});

				let releaseTakeOver: () => void = () => {};
				const gate = new Promise<void>((resolve) => {
					releaseTakeOver = resolve;
				});
				let takeOverHolding: () => void = () => {};
				const holding = new Promise<void>((resolve) => {
					takeOverHolding = resolve;
				});

				const takeOver = transactionRunner.run({}, async (ctx) => {
					const result = await repository.claim(claimInput('stale-key'), ctx);
					takeOverHolding();
					await gate;
					return result;
				});

				await withTimeout(holding, 'take-over start');
				const prune = repository.deleteExpired(100, {});
				await sleep(300);
				releaseTakeOver();

				const [takeOverResult] = await withTimeout(
					Promise.all([takeOver, prune]),
					'take-over and prune',
				);

				expect(takeOverResult).toEqual({ kind: 'claimed' });
				const row = await dataSource()
					.getRepository(TriggerEventKey)
					.findOneBy({ key: 'stale-key' });
				expect(row).not.toBeNull();
				expect(parseDbTime(row!.expiresAt).getTime()).toBeGreaterThan(Date.now());
			},
			TEST_TIMEOUT_MS,
		);
	});
});
