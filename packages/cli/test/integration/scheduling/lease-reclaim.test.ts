import { Logger } from '@n8n/backend-common';
import { DurableLeaseService, type LeaseTransaction } from '@n8n/backend-module-durable-leases';
import { testDb } from '@n8n/backend-test-utils';
import { LeasesConfig } from '@n8n/config';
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
import { InstanceSettings } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

type LeaseMetricsSink = ConstructorParameters<typeof DurableLeaseService>[7];

type TriggerLease = Lease<LeaseTransaction, 'workflow-trigger'>;

type Run = <T>(
	context: OperationContext,
	fn: (ctx: OperationContext) => Promise<T>,
	options?: RunOptions,
) => Promise<T>;

const WAIT = { timeout: 8000, interval: 20 };
const CLAIM_ROUNDS = 5;

const SPEC: LeaseSpec<'workflow-trigger'> = {
	key: { workflowId: 'workflow-1', nodeId: 'node-1' },
	data: {},
};

describe('lease reclaim by the same instance', () => {
	let service: DurableLeaseService;
	let leases: LeaseRepository;
	let starts: LeaseEntity[];

	const rows = () => Container.get(DataSource).getRepository(LeaseEntity);

	const untilAborted = async (lease: TriggerLease) =>
		await new Promise<void>((resolve) =>
			lease.signal.addEventListener('abort', () => resolve(), { once: true }),
		);

	/** Registers the kind and records the row of each start; `body` runs once the lease is ready. */
	const holdLeases = async (body: (lease: TriggerLease) => Promise<void> = untilAborted) =>
		await service.registerKind({
			name: 'workflow-trigger',
			options: { maxFailedStarts: 1, startTimeoutSeconds: 60 },
			source: {
				listDesired: async () => [SPEC],
				pageDesired: async () => ({ specs: [SPEC], nextCursor: undefined }),
			},
			handler: {
				hold: async (lease: TriggerLease) => {
					starts.push(await rows().findOneByOrFail({ workflowId: lease.key.workflowId }));
					await lease.ready();
					await body(lease);
				},
			},
		});

	const waitForStarts = async (count: number) =>
		await vi.waitFor(() => expect(starts).toHaveLength(count), WAIT);

	const waitForClaimRounds = async (count: number) => {
		const { calls } = vi.mocked(leases.hasClaimableWithoutLocking).mock;
		const target = calls.length + count;
		await vi.waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(target), WAIT);
	};

	beforeAll(async () => {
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
			backoffBaseSeconds: 1,
		} satisfies Partial<LeasesConfig>);
		leases = Container.get(LeaseRepository);
	});

	beforeEach(async () => {
		await testDb.truncate(['Lease', 'LeaseSession', 'LeaseKind']);
		starts = [];
		vi.spyOn(leases, 'hasClaimableWithoutLocking');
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
		await service.stop();
		vi.restoreAllMocks();
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	it('runs one holder again after a release failed', async () => {
		vi.spyOn(leases, 'releaseIfStillHeld').mockRejectedValueOnce(new Error('database unavailable'));
		await holdLeases(async (lease) => {
			if (starts.length === 1) throw new Error('crashed');
			await untilAborted(lease);
		});

		await waitForStarts(2);
		await waitForClaimRounds(CLAIM_ROUNDS);

		expect(starts).toHaveLength(2);
		expect(starts[1].leaseSessionId).toBe(starts[0].leaseSessionId);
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
			const row = await rows().findOneByOrFail({ workflowId: SPEC.key.workflowId });
			expect(row).toMatchObject({ leaseSessionId: null, lastError: 'arming failed' });
		}, WAIT);
		await waitForClaimRounds(CLAIM_ROUNDS);

		expect(startCount).toBe(1);
	});

	it('does not start a lease again while its holder runs or stops', async () => {
		let finishStop: () => void = () => {};
		const stopped = new Promise<void>((resolve) => (finishStop = resolve));
		let stopping = false;
		await holdLeases(async (lease) => {
			await untilAborted(lease);
			stopping = true;
			await stopped;
		});
		try {
			await waitForStarts(1);
			await waitForClaimRounds(CLAIM_ROUNDS);
			expect(starts).toHaveLength(1);

			await rows().update({ workflowId: SPEC.key.workflowId }, { revokedAt: new Date() });
			await vi.waitFor(() => expect(stopping).toBe(true), WAIT);
			await waitForClaimRounds(CLAIM_ROUNDS);
			expect(starts).toHaveLength(1);
		} finally {
			finishStop();
		}

		await waitForStarts(2);
	});

	it('runs a lease on its last allowed start attempt after its claim committed but returned an error', async () => {
		const runner = Container.get(TransactionRunner);
		const realRun: Run = runner.run.bind(runner);
		const assign = vi.spyOn(leases, 'assignToSession');
		vi.spyOn(runner, 'run').mockImplementation(async (context, fn, options) => {
			let isFirstClaim = false;
			const result = await realRun(
				context,
				async (ctx) => {
					const value = await fn(ctx);
					isFirstClaim = assign.mock.calls.length === 1 && assign.mock.calls[0][3] === ctx;
					return value;
				},
				options,
			);
			if (isFirstClaim) throw new Error('commit answer lost');
			return result;
		});

		await holdLeases();
		await waitForStarts(1);

		expect(starts[0].leaseSessionId).toBe(assign.mock.calls[0][1]);
	});

	describe('when the first claim hangs', () => {
		let endHang: () => void;

		/** Runs `hang` in the first claim: inside its transaction, or after its commit. */
		const hangFirstClaim = (place: 'before commit' | 'after commit') => {
			const hang = new Promise<void>((resolve) => (endHang = resolve));
			const runner = Container.get(TransactionRunner);
			const realRun: Run = runner.run.bind(runner);
			const assign = vi.spyOn(leases, 'assignToSession');
			vi.spyOn(runner, 'run').mockImplementation(async (context, fn, options) => {
				let isFirstClaim = false;
				const result = await realRun(
					context,
					async (ctx) => {
						const value = await fn(ctx);
						isFirstClaim = assign.mock.calls.length === 1 && assign.mock.calls[0][3] === ctx;
						if (isFirstClaim && place === 'before commit') await hang;
						return value;
					},
					options,
				);
				if (isFirstClaim && place === 'after commit') await hang;
				return result;
			});
		};

		afterEach(() => endHang());

		it('runs the lease once when the commit never answers', async () => {
			hangFirstClaim('after commit');

			await holdLeases();
			await waitForStarts(1);
			await waitForClaimRounds(CLAIM_ROUNDS);

			expect(starts).toHaveLength(1);
		});

		it.runIf(process.env.DB_TYPE === 'postgresdb')(
			'runs the lease when the claim keeps its transaction open',
			async () => {
				hangFirstClaim('before commit');

				await holdLeases();

				await waitForStarts(1);
			},
		);
	});
});
