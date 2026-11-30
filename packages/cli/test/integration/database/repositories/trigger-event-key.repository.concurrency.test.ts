import { createWorkflow, testDb } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import {
	parseDbTime,
	TransactionRunner,
	TRIGGER_EVENT_KEY_PRUNE_GRACE_MS,
	TriggerEventKey,
	TriggerEventKeyRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { sleep } from '@n8n/utils/sleep';

const PARALLEL_CLAIMS = 8;
const TEST_TIMEOUT_MS = 20_000;

type StructuredQuery = (
	sql: string,
	parameters?: unknown[],
	structured?: boolean,
) => Promise<{ records: unknown[] }>;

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

describe('TriggerEventKeyRepository concurrency', () => {
	let repository: TriggerEventKeyRepository;
	let transactionRunner: TransactionRunner;
	let workflowId: string;

	const dataSource = () => Container.get(DataSource);

	const claimInput = (key: string) => ({ key, workflowId, windowSeconds: 60 });

	beforeAll(async () => {
		Container.get(GlobalConfig).database.postgresdb.poolSize = 4;
		await testDb.init();
		repository = Container.get(TriggerEventKeyRepository);
		transactionRunner = Container.get(TransactionRunner);
	});

	beforeEach(async () => {
		await testDb.truncate(['TriggerEventKey', 'ExecutionEntity', 'WorkflowEntity']);
		workflowId = (await createWorkflow()).id;
	});

	afterEach(() => {
		vi.restoreAllMocks();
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
			'claims a new key once and reports the second claim as a duplicate',
			async () => {
				const first = await withTimeout(repository.claim(claimInput('insert-key'), {}), 'first');
				const second = await withTimeout(repository.claim(claimInput('insert-key'), {}), 'second');

				expect(first).toEqual({ kind: 'claimed' });
				expect(second).toEqual({ kind: 'duplicate', outcome: 'in-progress' });
				expect(await dataSource().getRepository(TriggerEventKey).count()).toBe(1);
			},
			TEST_TIMEOUT_MS,
		);

		it.skipIf(Container.get(GlobalConfig).database.type !== 'postgresdb')(
			'returns a row from the insert only for the inserting claim',
			async () => {
				const returned: unknown[][] = [];
				const driver = dataSource().driver;
				const createQueryRunner = driver.createQueryRunner.bind(driver);
				vi.spyOn(driver, 'createQueryRunner').mockImplementation((mode) => {
					const runner = createQueryRunner(mode);
					const query = (runner.query as StructuredQuery).bind(runner);
					vi.spyOn(runner, 'query').mockImplementation((async (
						sql: string,
						parameters?: unknown[],
						structured?: boolean,
					) => {
						const result = await query(sql, parameters, structured);
						if (/^\s*INSERT INTO/i.test(sql)) returned.push(result.records);
						return result;
					}) as typeof runner.query);
					return runner;
				});

				await withTimeout(repository.claim(claimInput('insert-key'), {}), 'first');
				await withTimeout(repository.claim(claimInput('insert-key'), {}), 'second');

				expect(returned).toEqual([[{ key: 'insert-key' }], []]);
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
		it.skipIf(Container.get(GlobalConfig).database.type !== 'postgresdb')(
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
				const tableName = dataSource().getMetadata(TriggerEventKey).tableName;
				const isDeleteBlocked = async () => {
					const rows: unknown[] = await dataSource().query(
						"SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query ILIKE $1",
						[`DELETE FROM%${tableName}%`],
					);
					return rows.length > 0;
				};
				await withTimeout(
					(async () => {
						while (!(await isDeleteBlocked())) await sleep(20);
					})(),
					'prune delete to block',
				);
				releaseTakeOver();

				const [takeOverResult, pruned] = await withTimeout(
					Promise.all([takeOver, prune]),
					'take-over and prune',
				);

				expect(takeOverResult).toEqual({ kind: 'claimed' });
				expect(pruned).toBe(0);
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
