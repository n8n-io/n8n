import { Logger } from '@n8n/backend-common';
import { DurableLeaseService, type LeaseTransaction } from '@n8n/backend-module-durable-leases';
import { testDb } from '@n8n/backend-test-utils';
import { GlobalConfig, LeasesConfig } from '@n8n/config';
import {
	Lease as LeaseEntity,
	LeaseKindRepository,
	LeaseRepository,
	LeaseSessionRepository,
	TransactionRunner,
	type OperationContext,
	type RunOptions,
} from '@n8n/db';
import { Container } from '@n8n/di';
import type { Lease, LeaseMetrics, LeaseSpec } from '@n8n/leases';
import { DataSource } from '@n8n/typeorm';
import { sleep } from '@n8n/utils/sleep';
import { InstanceSettings } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

type LeaseMetricsSink = ConstructorParameters<typeof DurableLeaseService>[7];

type TriggerLease = Lease<LeaseTransaction, 'workflow-trigger'>;

type Run = <T>(
	context: OperationContext,
	fn: (ctx: OperationContext) => Promise<T>,
	options?: RunOptions,
) => Promise<T>;

type Fault = <T>(
	realRun: Run,
	isClaim: (ctx: OperationContext) => boolean,
	context: OperationContext,
	fn: (ctx: OperationContext) => Promise<T>,
	options?: RunOptions,
) => Promise<T>;

const isPostgres = process.env.DB_TYPE === 'postgresdb';

const WAIT = { timeout: 5000, interval: 20 };

const COMMIT_DELAY_MS = 500;

const SPEC: LeaseSpec<'workflow-trigger'> = {
	key: { workflowId: 'workflow-1', nodeId: 'node-1' },
	data: {},
};

describe('lease claim recovery', () => {
	let service: DurableLeaseService;
	let leases: LeaseRepository;
	let backgroundCommit: Promise<unknown> | undefined;

	/** Replaces `run` for the first transaction that assigns leases to a session. */
	const faultFirstClaim = (fault: Fault): void => {
		const runner = Container.get(TransactionRunner);
		const realRun: Run = runner.run.bind(runner);
		const assign = vi.spyOn(leases, 'assignToSession');
		const isClaim = (ctx: OperationContext): boolean =>
			assign.mock.calls.length === 1 && assign.mock.calls[0][3] === ctx;
		vi.spyOn(runner, 'run').mockImplementation(
			async (context, fn, options) => await fault(realRun, isClaim, context, fn, options),
		);
	};

	/** Registers the kind and records each holder with the row as it was at its start. */
	const holdLeases = async () => {
		const holds: { signal: AbortSignal; row: LeaseEntity }[] = [];
		await service.registerKind({
			name: 'workflow-trigger',
			options: { maxFailedStarts: 1, startTimeoutSeconds: 60 },
			source: {
				listDesired: async () => [SPEC],
				pageDesired: async () => ({ specs: [SPEC], nextCursor: undefined }),
			},
			handler: {
				hold: async (lease: TriggerLease) => {
					const row = await Container.get(DataSource)
						.getRepository(LeaseEntity)
						.findOneByOrFail({ workflowId: lease.key.workflowId });
					holds.push({ signal: lease.signal, row });
					await lease.ready();
					await new Promise<void>((resolve) =>
						lease.signal.addEventListener('abort', () => resolve(), { once: true }),
					);
				},
			},
		});
		return holds;
	};

	beforeAll(async () => {
		// With one connection, a recovery without the kind lock would still wait for the open claim.
		Container.get(GlobalConfig).database.postgresdb.poolSize = 4;
		await testDb.init();
		Object.assign(Container.get(LeasesConfig), {
			leaseSeconds: 8,
			renewSeconds: 1,
			renewJitterRatio: 0,
			marginSeconds: 1,
			handoverSeconds: 8,
			claimPollMs: 100,
			claimPollJitterRatio: 0,
			heldLeaseCheckTimeoutMs: 500,
			disarmGraceSeconds: 1,
			shutdownGraceSeconds: 1,
		} satisfies Partial<LeasesConfig>);
		leases = Container.get(LeaseRepository);
	});

	beforeEach(async () => {
		await testDb.truncate(['Lease', 'LeaseSession', 'LeaseKind']);
		backgroundCommit = undefined;
		service = new DurableLeaseService(
			Container.get(Logger),
			Container.get(InstanceSettings),
			Container.get(LeasesConfig),
			Container.get(LeaseKindRepository),
			Container.get(LeaseSessionRepository),
			leases,
			Container.get(TransactionRunner),
			mock<LeaseMetricsSink>({ resolve: () => mock<LeaseMetrics>({ recording: false }) }),
		);
	});

	afterEach(async () => {
		await backgroundCommit;
		await service.stop();
		vi.restoreAllMocks();
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	it('writes the last allowed start failure once its release reaches the database, and starts the lease no more', async () => {
		vi.spyOn(leases, 'releaseIfStillHeld').mockRejectedValueOnce(new Error('database unavailable'));
		let startCount = 0;
		await service.registerKind({
			name: 'workflow-trigger',
			options: { maxFailedStarts: 1, startTimeoutSeconds: 60 },
			source: {
				listDesired: async () => [SPEC],
				pageDesired: async () => ({ specs: [SPEC], nextCursor: undefined }),
			},
			handler: {
				hold: async () => {
					startCount++;
					throw new Error('arming failed');
				},
			},
		});

		await vi.waitFor(async () => {
			const row = await Container.get(DataSource)
				.getRepository(LeaseEntity)
				.findOneByOrFail({ workflowId: SPEC.key.workflowId });
			expect(row).toMatchObject({ leaseSessionId: null, lastError: 'arming failed' });
		}, WAIT);
		await sleep(1000);

		expect(startCount).toBe(1);
	});

	it('runs a lease again after its claim committed but returned an error', async () => {
		let lostSessionId: unknown;
		faultFirstClaim(async (realRun, isClaim, context, fn, options) => {
			let claimed = false;
			const result = await realRun(
				context,
				async (ctx) => {
					const value = await fn(ctx);
					claimed = isClaim(ctx);
					return value;
				},
				options,
			);
			if (claimed) {
				lostSessionId = vi.mocked(leases.assignToSession).mock.calls[0][1];
				throw new Error('commit answer lost');
			}
			return result;
		});

		const holds = await holdLeases();

		await vi.waitFor(() => expect(holds).toHaveLength(1), WAIT);
		expect(holds[0].row).toMatchObject({
			leaseSessionId: lostSessionId,
			failedStartAttempts: 1,
		});
	});

	it('runs a lease once after its claim rolled back', async () => {
		faultFirstClaim(
			async (realRun, isClaim, context, fn, options) =>
				await realRun(
					context,
					async (ctx) => {
						const value = await fn(ctx);
						if (isClaim(ctx)) throw new Error('claim rolled back');
						return value;
					},
					options,
				),
		);
		const heldChecks = vi.spyOn(leases, 'fetchHeldIdsAndTokens');

		const holds = await holdLeases();
		await vi.waitFor(() => expect(holds).not.toHaveLength(0), WAIT);
		const checksAtStart = heldChecks.mock.calls.length;
		// The third check starts after the second one has ended.
		await vi.waitFor(
			() => expect(heldChecks.mock.calls.length).toBeGreaterThanOrEqual(checksAtStart + 3),
			WAIT,
		);

		expect(leases.assignToSession).toHaveBeenCalledTimes(2);
		expect(holds.map((hold) => hold.signal.aborted)).toEqual([false]);
	});

	it.skipIf(!isPostgres)('waits for a claim commit that is still in progress', async () => {
		faultFirstClaim(async (realRun, isClaim, context, fn, options) => {
			let loseAnswer: (error: Error) => void = () => {};
			const answerLost = new Promise<never>((_resolve, reject) => (loseAnswer = reject));
			const transaction = realRun(
				context,
				async (ctx) => {
					const value = await fn(ctx);
					if (isClaim(ctx)) {
						backgroundCommit = transaction;
						loseAnswer(new Error('commit answer lost'));
						await sleep(COMMIT_DELAY_MS);
					}
					return value;
				},
				options,
			);
			return await Promise.race([transaction, answerLost]);
		});

		const holds = await holdLeases();

		await vi.waitFor(() => expect(holds).toHaveLength(1), WAIT);
	});
});
