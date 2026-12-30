import type { Logger } from '@n8n/backend-common';
import type {
	LeaseKindRepository,
	LeaseRepository,
	LeaseSessionRepository,
	OperationContext,
	StoredLeaseKey,
	TransactionRunner,
} from '@n8n/db';
import type { LeaseMetrics } from '@n8n/leases';
import { mock } from 'vitest-mock-extended';

import type { HeldLease } from '../held-lease';
import type { FenceBound } from '../fence-bound';
import { LeaseClaimer } from '../lease-claimer';
import type { SessionClock } from '../lease-session-manager';

describe('LeaseClaimer', () => {
	const POLL_MS = 2000;
	const JITTER_RATIO = 0.25;
	const BATCH = 2;
	const CHECK_TIMEOUT_MS = 1000;
	const HANDOVER_SECONDS = 45;
	const MARGIN_SECONDS = 2;
	const START_TIMEOUT_SECONDS = 60;
	const DISARM_GRACE_SECONDS = 10;
	const SHUTDOWN_GRACE_SECONDS = 4;
	const FAIL_SAFE_MS = 36_500;
	const txCtx = { trx: 'transaction' } as unknown as OperationContext;

	let leases: ReturnType<typeof mock<LeaseRepository>>;
	let kinds: ReturnType<typeof mock<LeaseKindRepository>>;
	let sessions: ReturnType<typeof mock<LeaseSessionRepository>>;
	let logger: ReturnType<typeof mock<Logger>>;
	let metrics: ReturnType<typeof mock<LeaseMetrics>>;
	let session: { currentSessionId: string | undefined; remainingMs: number | undefined };
	let txRunner: { run: ReturnType<typeof vi.fn> };
	let hold: ReturnType<typeof vi.fn<(lease: HeldLease) => Promise<void>>>;
	let claimer: LeaseClaimer;

	const clock: SessionClock = {
		monotonicMs: () => performance.now(),
		wallMs: () => 1_800_000_000_000,
	};

	const untilAborted = async (lease: HeldLease) =>
		await new Promise<void>((resolve) =>
			lease.signal.addEventListener('abort', () => resolve(), { once: true }),
		);

	const ROW_IDS: Record<string, number> = { a: 1, b: 2, c: 3 };

	const row = (key: string, failedStartAttempts = 0, revokedAt: Date | null = null) => ({
		id: ROW_IDS[key],
		key: { workflowId: key },
		data: { name: key },
		failedStartAttempts,
		revokedAt,
		lockedAt: new Date('2027-01-01T00:00:10.000Z'),
	});

	const heldLeases = () => hold.mock.calls.map(([lease]) => lease);

	const build = ({
		fenceBound = { type: 'none' },
		claimPollJitterRatio = JITTER_RATIO,
		maxFailedStarts = 5,
		startTimeoutSeconds = START_TIMEOUT_SECONDS,
		heldLeaseCheckTimeoutMs = CHECK_TIMEOUT_MS,
	}: {
		fenceBound?: FenceBound;
		claimPollJitterRatio?: number;
		maxFailedStarts?: number | null;
		startTimeoutSeconds?: number;
		heldLeaseCheckTimeoutMs?: number;
	} = {}) =>
		new LeaseClaimer({
			kind: 'test-kind',
			maxFailedStarts,
			startTimeoutSeconds,
			config: {
				claimPollMs: POLL_MS,
				claimPollJitterRatio,
				claimBatch: BATCH,
				heldLeaseCheckTimeoutMs,
				backoffBaseSeconds: 5,
				backoffMaxSeconds: 300,
				runtimeBackoffSeconds: 10,
				renewSeconds: 5,
				renewJitterRatio: 0.1,
				handoverSeconds: HANDOVER_SECONDS,
				marginSeconds: MARGIN_SECONDS,
				disarmGraceSeconds: DISARM_GRACE_SECONDS,
				shutdownGraceSeconds: SHUTDOWN_GRACE_SECONDS,
			},
			leases,
			kinds,
			sessions,
			txRunner: txRunner as unknown as TransactionRunner,
			session,
			fenceBound,
			clock,
			hold,
			logger,
			metrics,
		});

	const startAndPoll = async (id = 'session-1', ms = POLL_MS * 1.2) => {
		session.currentSessionId = id;
		claimer.onSessionStarted(id);
		await vi.advanceTimersByTimeAsync(ms);
	};

	const beat = async (id = 'session-1') => {
		claimer.onSessionRenewed(id);
		await vi.advanceTimersByTimeAsync(0);
	};

	beforeEach(() => {
		vi.useFakeTimers();
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		leases = mock<LeaseRepository>();
		leases.hasClaimableWithoutLocking.mockResolvedValue(false);
		leases.lockAndFetchClaimable.mockResolvedValue([]);
		leases.assignToSession.mockResolvedValue();
		leases.releaseIfStillHeld.mockResolvedValue(true);
		kinds = mock<LeaseKindRepository>();
		kinds.lockAndFetchTokenCounter.mockResolvedValue(10);
		kinds.advanceTokenCounter.mockResolvedValue();
		sessions = mock<LeaseSessionRepository>();
		sessions.existsUnexpired.mockResolvedValue(true);
		logger = mock<Logger>();
		metrics = mock<LeaseMetrics>({ recording: true });
		session = { currentSessionId: undefined, remainingMs: undefined };
		txRunner = {
			run: vi.fn(
				async (_ctx: OperationContext, fn: (ctx: OperationContext) => Promise<unknown>) =>
					await fn(txCtx),
			),
		};
		hold = vi.fn(untilAborted);
		claimer = build();
	});

	afterEach(async () => {
		await claimer.stop();
		vi.restoreAllMocks();
		vi.clearAllTimers();
		vi.useRealTimers();
	});

	describe('polling', () => {
		it('starts no transaction when nothing is claimable', async () => {
			await startAndPoll();

			expect(leases.hasClaimableWithoutLocking).toHaveBeenCalledWith(
				expect.objectContaining({
					leaseKind: 'test-kind',
					claimingSessionId: 'session-1',
					maxFailedStartAttempts: 5,
				}),
				{},
			);
			expect(txRunner.run).not.toHaveBeenCalled();
		});

		it('passes no attempt limit when the kind has none', async () => {
			claimer = build({ maxFailedStarts: null });

			await startAndPoll();

			expect(leases.hasClaimableWithoutLocking).toHaveBeenCalledWith(
				expect.objectContaining({ maxFailedStartAttempts: null }),
				{},
			);
		});

		it('runs no round while there is no session', async () => {
			claimer.onSessionStarted('session-1');
			await vi.advanceTimersByTimeAsync(POLL_MS * 3);

			expect(leases.hasClaimableWithoutLocking).not.toHaveBeenCalled();
			expect(txRunner.run).not.toHaveBeenCalled();
		});

		it('starts the poll loop once, also across two sessions', async () => {
			claimer.onSessionStarted('session-1');
			claimer.onSessionStarted('session-2');
			await vi.advanceTimersByTimeAsync(0);

			expect(vi.getTimerCount()).toBe(1);
		});

		it('starts no loop after stop', async () => {
			await claimer.stop();

			claimer.onSessionStarted('session-1');
			await vi.advanceTimersByTimeAsync(POLL_MS * 3);

			expect(vi.getTimerCount()).toBe(0);
			expect(leases.hasClaimableWithoutLocking).not.toHaveBeenCalled();
		});

		it('logs a warning and polls again when a round throws', async () => {
			leases.hasClaimableWithoutLocking.mockRejectedValueOnce(new Error('database unavailable'));

			await startAndPoll('session-1', POLL_MS * 2.5);

			expect(logger.warn).toHaveBeenCalledWith(
				'Lease claim round failed',
				expect.objectContaining({ kind: 'test-kind' }),
			);
			expect(metrics.recordError.mock.calls).toEqual([['test-kind', 'claim-round']]);
			expect(leases.hasClaimableWithoutLocking).toHaveBeenCalledTimes(2);
		});

		it.each([
			{ random: 0, delayMs: POLL_MS * (1 - JITTER_RATIO) },
			{ random: 1, delayMs: POLL_MS * (1 + JITTER_RATIO) },
		])(
			'polls after $delayMs ms when the jitter source returns $random',
			async ({ random, delayMs }) => {
				vi.spyOn(Math, 'random').mockReturnValue(random);
				session.currentSessionId = 'session-1';
				claimer.onSessionStarted('session-1');

				await vi.advanceTimersByTimeAsync(delayMs - 1);
				expect(leases.hasClaimableWithoutLocking).not.toHaveBeenCalled();

				await vi.advanceTimersByTimeAsync(1);
				expect(leases.hasClaimableWithoutLocking).toHaveBeenCalledTimes(1);

				await vi.advanceTimersByTimeAsync(delayMs);
				expect(leases.hasClaimableWithoutLocking).toHaveBeenCalledTimes(2);
			},
		);

		it('polls after exactly the poll interval when the jitter ratio is 0', async () => {
			vi.spyOn(Math, 'random').mockReturnValue(1);
			claimer = build({ claimPollJitterRatio: 0 });
			session.currentSessionId = 'session-1';
			claimer.onSessionStarted('session-1');

			await vi.advanceTimersByTimeAsync(POLL_MS - 1);
			expect(leases.hasClaimableWithoutLocking).not.toHaveBeenCalled();

			await vi.advanceTimersByTimeAsync(1);
			expect(leases.hasClaimableWithoutLocking).toHaveBeenCalledTimes(1);
		});
	});

	describe('claim round', () => {
		beforeEach(() => {
			leases.hasClaimableWithoutLocking.mockResolvedValueOnce(true);
		});

		it('advances no counter and assigns nothing when no row is locked', async () => {
			leases.lockAndFetchClaimable.mockResolvedValue([]);

			await startAndPoll();

			expect(kinds.lockAndFetchTokenCounter).toHaveBeenCalledWith('test-kind', txCtx);
			expect(leases.lockAndFetchClaimable).toHaveBeenCalledTimes(1);
			expect(kinds.advanceTokenCounter).not.toHaveBeenCalled();
			expect(leases.assignToSession).not.toHaveBeenCalled();
			expect(hold).not.toHaveBeenCalled();
		});

		it('checks the kind lock, then the session, then locks the rows, inside one transaction', async () => {
			leases.lockAndFetchClaimable.mockResolvedValue([row('a')]);

			await startAndPoll();

			expect(txRunner.run).toHaveBeenCalledTimes(1);
			expect(txRunner.run).toHaveBeenCalledWith({}, expect.any(Function));
			expect(sessions.existsUnexpired).toHaveBeenCalledWith('session-1', txCtx);
			const order = (mockFn: { mock: { invocationCallOrder: number[] } }) =>
				mockFn.mock.invocationCallOrder[0];
			expect(order(kinds.lockAndFetchTokenCounter)).toBeLessThan(order(sessions.existsUnexpired));
			expect(order(sessions.existsUnexpired)).toBeLessThan(order(leases.lockAndFetchClaimable));
			expect(order(leases.lockAndFetchClaimable)).toBeLessThan(order(kinds.advanceTokenCounter));
			expect(order(kinds.advanceTokenCounter)).toBeLessThan(order(leases.assignToSession));
		});

		it('claims nothing when the kind row is missing', async () => {
			kinds.lockAndFetchTokenCounter.mockResolvedValue(undefined);

			await startAndPoll();

			expect(sessions.existsUnexpired).not.toHaveBeenCalled();
			expect(leases.lockAndFetchClaimable).not.toHaveBeenCalled();
			expect(kinds.advanceTokenCounter).not.toHaveBeenCalled();
			expect(leases.assignToSession).not.toHaveBeenCalled();
			expect(hold).not.toHaveBeenCalled();
		});

		it('claims nothing when the session is not alive by database time', async () => {
			sessions.existsUnexpired.mockResolvedValue(false);

			await startAndPoll();

			expect(sessions.existsUnexpired).toHaveBeenCalledWith('session-1', txCtx);
			expect(leases.lockAndFetchClaimable).not.toHaveBeenCalled();
			expect(kinds.advanceTokenCounter).not.toHaveBeenCalled();
			expect(leases.assignToSession).not.toHaveBeenCalled();
			expect(hold).not.toHaveBeenCalled();
		});

		it('assigns tokens above the counter, one per row in order, and advances the counter by as many', async () => {
			kinds.lockAndFetchTokenCounter.mockResolvedValue(10);
			leases.lockAndFetchClaimable.mockResolvedValue([row('a', 0), row('b', 2)]);

			await startAndPoll();

			expect(kinds.advanceTokenCounter).toHaveBeenCalledWith('test-kind', 2, txCtx);
			expect(leases.assignToSession).toHaveBeenCalledWith(
				'test-kind',
				'session-1',
				[
					{ id: 1, fencingToken: 11, failedStartAttempts: 1, backoffSeconds: 5 },
					{ id: 2, fencingToken: 12, failedStartAttempts: 3, backoffSeconds: 20 },
				],
				txCtx,
			);
		});

		it('passes the hand-over deadline from config in the claimable filter', async () => {
			leases.lockAndFetchClaimable.mockResolvedValue([row('a')]);

			await startAndPoll();

			expect(leases.hasClaimableWithoutLocking).toHaveBeenCalledWith(
				expect.objectContaining({ handoverSeconds: HANDOVER_SECONDS }),
				{},
			);
			expect(leases.lockAndFetchClaimable).toHaveBeenCalledWith(
				expect.objectContaining({ handoverSeconds: HANDOVER_SECONDS }),
				BATCH,
				txCtx,
			);
		});

		it('takes at most one batch, passing the batch size as the limit', async () => {
			leases.lockAndFetchClaimable.mockResolvedValue([row('a')]);

			await startAndPoll();

			expect(leases.lockAndFetchClaimable).toHaveBeenCalledWith(
				expect.objectContaining({ leaseKind: 'test-kind', claimingSessionId: 'session-1' }),
				BATCH,
				txCtx,
			);
		});

		it('claims again at once when the batch is full', async () => {
			leases.hasClaimableWithoutLocking.mockReset();
			leases.hasClaimableWithoutLocking.mockResolvedValueOnce(true).mockResolvedValueOnce(true);
			leases.hasClaimableWithoutLocking.mockResolvedValue(false);
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a'), row('b')]);
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('c')]);

			await startAndPoll('session-1', POLL_MS);

			expect(leases.lockAndFetchClaimable).toHaveBeenCalledTimes(2);
			expect(heldLeases().map((lease) => lease.key.workflowId)).toEqual(['a', 'b', 'c']);
		});

		it('waits for the next poll when the batch is not full', async () => {
			leases.hasClaimableWithoutLocking.mockReset();
			leases.hasClaimableWithoutLocking.mockResolvedValueOnce(true).mockResolvedValueOnce(true);
			leases.hasClaimableWithoutLocking.mockResolvedValue(false);
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a')]);
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('b')]);

			await startAndPoll('session-1', POLL_MS);

			expect(leases.lockAndFetchClaimable).toHaveBeenCalledTimes(1);
			expect(heldLeases().map((lease) => lease.key.workflowId)).toEqual(['a']);

			await vi.advanceTimersByTimeAsync(POLL_MS);

			expect(heldLeases().map((lease) => lease.key.workflowId)).toEqual(['a', 'b']);
		});

		it('starts one holder per claimed row, after the transaction commits', async () => {
			kinds.lockAndFetchTokenCounter.mockResolvedValue(10);
			leases.lockAndFetchClaimable.mockResolvedValue([row('a'), row('b')]);
			let holdersAtCommit: number | undefined;
			txRunner.run.mockImplementation(async (_ctx, fn) => {
				const result = await fn(txCtx);
				holdersAtCommit = hold.mock.calls.length;
				return result;
			});

			await startAndPoll();

			expect(holdersAtCommit).toBe(0);
			expect(hold).toHaveBeenCalledTimes(2);
			const [first, second] = heldLeases();
			expect(first).toMatchObject({
				kind: 'test-kind',
				key: { workflowId: 'a' },
				fencingToken: 11,
				data: { name: 'a' },
			});
			expect(second).toMatchObject({
				kind: 'test-kind',
				key: { workflowId: 'b' },
				fencingToken: 12,
			});
			expect(first.signal.aborted).toBe(false);
		});

		it('starts no holder and polls again when the assignment fails', async () => {
			leases.lockAndFetchClaimable.mockResolvedValue([row('a')]);
			leases.assignToSession.mockRejectedValueOnce(new Error('database unavailable'));

			await startAndPoll('session-1', POLL_MS * 2.5);

			expect(kinds.advanceTokenCounter).toHaveBeenCalledTimes(1);
			expect(hold).not.toHaveBeenCalled();
			expect(logger.warn).toHaveBeenCalledWith(
				'Lease claim round failed',
				expect.objectContaining({ kind: 'test-kind' }),
			);
			expect(leases.hasClaimableWithoutLocking).toHaveBeenCalledTimes(2);
		});

		const loseCommitAnswer = () =>
			txRunner.run.mockImplementationOnce(
				async (_ctx: OperationContext, fn: (ctx: OperationContext) => Promise<unknown>) => {
					await fn(txCtx);
					throw new Error('commit answer lost');
				},
			);

		const fence = (id: number, fencingToken: number) =>
			expect.objectContaining({
				leaseKind: 'test-kind',
				id,
				leaseSessionId: 'session-1',
				fencingToken,
			});

		it('gives back a claim whose commit answer was lost, then claims it again', async () => {
			leases.hasClaimableWithoutLocking.mockResolvedValueOnce(true);
			leases.lockAndFetchClaimable
				.mockResolvedValueOnce([row('a'), row('b')])
				.mockResolvedValueOnce([row('a'), row('b')]);
			loseCommitAnswer();
			await startAndPoll();

			await vi.advanceTimersByTimeAsync(POLL_MS);

			expect(leases.releaseIfStillHeld.mock.calls).toEqual([
				[fence(1, 11), { type: 'start-given-back' }, CHECK_TIMEOUT_MS, txCtx],
				[fence(2, 12), { type: 'start-given-back' }, CHECK_TIMEOUT_MS, txCtx],
			]);
			expect(heldLeases().map((lease) => lease.key.workflowId)).toEqual(['a', 'b']);
		});

		it('claims nothing until the unconfirmed claim is given back', async () => {
			leases.hasClaimableWithoutLocking.mockResolvedValue(true);
			leases.lockAndFetchClaimable
				.mockResolvedValueOnce([row('a')])
				.mockResolvedValueOnce([row('a')]);
			leases.releaseIfStillHeld.mockRejectedValueOnce(new Error('database unavailable'));
			loseCommitAnswer();
			await startAndPoll();

			await vi.advanceTimersByTimeAsync(POLL_MS);

			expect(leases.lockAndFetchClaimable).toHaveBeenCalledTimes(1);

			await vi.advanceTimersByTimeAsync(POLL_MS);

			expect(leases.releaseIfStillHeld.mock.calls).toEqual([
				[fence(1, 11), { type: 'start-given-back' }, CHECK_TIMEOUT_MS, txCtx],
				[fence(1, 11), { type: 'start-given-back' }, CHECK_TIMEOUT_MS, txCtx],
			]);
			expect(heldLeases().map((lease) => lease.key.workflowId)).toEqual(['a']);
		});

		it('gives back nothing after a claim that committed', async () => {
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a')]);
			await startAndPoll();

			await vi.advanceTimersByTimeAsync(POLL_MS);

			expect(leases.releaseIfStillHeld).not.toHaveBeenCalled();
			expect(heldLeases()[0].signal.aborted).toBe(false);
		});

		it('gives back an unconfirmed claim with its own session after that session is replaced', async () => {
			leases.hasClaimableWithoutLocking.mockResolvedValueOnce(true);
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a')]);
			loseCommitAnswer();
			await startAndPoll();
			session.currentSessionId = 'session-2';

			await vi.advanceTimersByTimeAsync(POLL_MS);

			expect(leases.releaseIfStillHeld.mock.calls).toEqual([
				[fence(1, 11), { type: 'start-given-back' }, CHECK_TIMEOUT_MS, txCtx],
			]);
		});

		it('gives back an unconfirmed claim once when nothing is claimable afterwards', async () => {
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a')]);
			loseCommitAnswer();
			await startAndPoll();

			await vi.advanceTimersByTimeAsync(POLL_MS * 2);

			expect(leases.hasClaimableWithoutLocking).toHaveBeenCalledTimes(3);
			expect(leases.releaseIfStillHeld).toHaveBeenCalledTimes(1);
		});

		it.each([
			{ change: 'replaced', currentSessionId: 'session-2' },
			{ change: 'gone', currentSessionId: undefined },
		])(
			'starts no holder when the session is $change after the transaction',
			async ({ currentSessionId }) => {
				leases.lockAndFetchClaimable.mockImplementation(async () => {
					session.currentSessionId = currentSessionId;
					return [row('a'), row('b')];
				});

				await startAndPoll();

				expect(leases.assignToSession).toHaveBeenCalled();
				expect(hold).not.toHaveBeenCalled();
				expect(leases.lockAndFetchClaimable).toHaveBeenCalledTimes(1);
				expect(metrics.recordClaims).toHaveBeenCalledExactlyOnceWith('test-kind', 2);
			},
		);

		it('bounds a held lease by its own session time left and fails it once the session changes', async () => {
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a')]);
			leases.limitFencedTransaction.mockResolvedValue();
			leases.lockAndCheckStillHeld.mockResolvedValue(true);
			await claimer.stop();
			claimer = build({ fenceBound: { type: 'session-remaining' } });
			session.remainingMs = 4000;

			await startAndPoll();
			const [lease] = heldLeases();
			const heldInSession = await lease.isHeld(txCtx);
			session.currentSessionId = 'session-2';
			const heldAfterChange = await lease.isHeld(txCtx);

			expect(heldInSession).toBe(true);
			expect(heldAfterChange).toBe(false);
			expect(leases.limitFencedTransaction).toHaveBeenCalledTimes(1);
			expect(leases.limitFencedTransaction).toHaveBeenCalledWith(
				{ statementTimeoutMs: 4000, idleInTransactionTimeoutMs: 4000 },
				txCtx,
			);
			expect(leases.lockAndCheckStillHeld).toHaveBeenCalledTimes(1);
		});
	});

	describe('holder end', () => {
		beforeEach(() => {
			leases.hasClaimableWithoutLocking.mockResolvedValueOnce(true);
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a')]);
		});

		const expectEnding = (ending: Record<string, unknown>) => {
			expect(leases.releaseIfStillHeld).toHaveBeenCalledWith(
				expect.objectContaining({
					leaseKind: 'test-kind',
					id: 1,
					leaseSessionId: 'session-1',
					fencingToken: 11,
				}),
				ending,
				CHECK_TIMEOUT_MS,
				{},
			);
			expect(leases.releaseIfStillHeld).toHaveBeenCalledTimes(1);
		};

		const outcomes = [
			{
				outcome: 'returns',
				finish: async () => {},
			},
			{
				outcome: 'throws',
				finish: async () => {
					throw new Error('arming failed');
				},
			},
		];

		const endTriggers = [
			{ reason: 'lost', trigger: async () => claimer.onSessionLost('session-1') },
			{ reason: 'shutdown', trigger: async () => await claimer.stop() },
		];

		it('records a failed start with a fixed message when the holder returns before ready', async () => {
			hold.mockResolvedValue();

			await startAndPoll();

			expectEnding({ type: 'start-failed', error: 'Holder returned before ready' });
		});

		it('records a failed start when the lease ends with start-timeout before ready', async () => {
			hold.mockImplementation(async (lease) => {
				(lease as HeldLease).abort('start-timeout');
				throw new Error('start timed out');
			});

			await startAndPoll();

			expectEnding({
				type: 'start-failed',
				error: `Holder did not become ready within ${START_TIMEOUT_SECONDS} seconds`,
			});
		});

		it.each(endTriggers.flatMap((end) => outcomes.map((outcome) => ({ ...end, ...outcome }))))(
			'gives the start attempt back when the lease ends with $reason before ready and the holder $outcome',
			async ({ trigger, finish }) => {
				hold.mockImplementation(async (lease) => {
					await untilAborted(lease);
					await finish();
				});
				await startAndPoll();

				await trigger();
				await vi.advanceTimersByTimeAsync(0);

				expectEnding({ type: 'start-given-back' });
			},
		);

		it.each([
			{ random: 0, seconds: 8 },
			{ random: 0.5, seconds: 10 },
			{ random: 1, seconds: 12 },
		])(
			'records a runtime failure with a backoff of $seconds seconds when the holder throws after ready and the jitter source returns $random',
			async ({ random, seconds }) => {
				leases.markReadyIfStillHeld.mockResolvedValue(true);
				hold.mockImplementation(async (lease) => {
					await lease.ready();
					vi.mocked(Math.random).mockReturnValue(random);
					throw new Error('crashed');
				});

				await startAndPoll();

				expectEnding({
					type: 'run-failed',
					error: 'crashed',
					backoffSeconds: expect.closeTo(seconds, 10),
				});
			},
		);

		it.each([
			{ thrown: new Error('arming failed'), message: 'arming failed' },
			{ thrown: 'plain failure', message: 'plain failure' },
			{ thrown: { code: 42 }, message: '[object Object]' },
		])(
			'records $message as the error when the holder throws before ready',
			async ({ thrown, message }) => {
				hold.mockRejectedValue(thrown);

				await startAndPoll();

				expectEnding({ type: 'start-failed', error: message });
			},
		);

		it('records a fixed message and releases the lease when the holder throws a value that cannot be shown as text', async () => {
			hold.mockRejectedValue(Object.create(null));

			await startAndPoll();

			expectEnding({
				type: 'start-failed',
				error: 'Holder failed with a value that cannot be shown as text',
			});
		});

		it('releases the lease when the lease ends with start-timeout after ready, even when the holder throws', async () => {
			leases.markReadyIfStillHeld.mockResolvedValue(true);
			hold.mockImplementation(async (lease) => {
				await lease.ready();
				(lease as HeldLease).abort('start-timeout');
				throw new Error('crashed');
			});

			await startAndPoll();

			expectEnding({ type: 'released' });
		});

		it('releases the lease when the holder returns after ready', async () => {
			leases.markReadyIfStillHeld.mockResolvedValue(true);
			hold.mockImplementation(async (lease) => {
				await lease.ready();
			});

			await startAndPoll();

			expectEnding({ type: 'released' });
		});

		it('waits for a ready mark the holder did not await before releasing the lease', async () => {
			let commitMark: (marked: boolean) => void = () => {};
			leases.markReadyIfStillHeld.mockReturnValue(
				new Promise<boolean>((resolve) => (commitMark = resolve)),
			);
			hold.mockImplementation(async (lease) => {
				void lease.ready();
			});

			await startAndPoll();
			expect(leases.releaseIfStillHeld).not.toHaveBeenCalled();

			commitMark(true);
			await vi.advanceTimersByTimeAsync(0);

			expectEnding({ type: 'released' });
		});

		it.each(endTriggers)(
			'releases the lease when the lease ends with $reason after ready, even when the holder throws',
			async ({ trigger }) => {
				leases.markReadyIfStillHeld.mockResolvedValue(true);
				hold.mockImplementation(async (lease) => {
					await lease.ready();
					await untilAborted(lease);
					throw new Error('crashed');
				});
				await startAndPoll();

				await trigger();
				await vi.advanceTimersByTimeAsync(0);

				expectEnding({ type: 'released' });
			},
		);

		it('logs a warning when the holder throws', async () => {
			hold.mockRejectedValue(new Error('arming failed'));

			await startAndPoll();

			expect(logger.warn).toHaveBeenCalledWith(
				'Lease holder failed',
				expect.objectContaining({ kind: 'test-kind', key: { workflowId: 'a' } }),
			);
			expect(metrics.recordError.mock.calls).toEqual([['test-kind', 'holder']]);
		});

		it('counts no holder error when the holder throws after the engine ended its lease', async () => {
			hold.mockImplementation(async (lease) => {
				await untilAborted(lease);
				await lease.ready();
			});
			await startAndPoll();

			await claimer.stop();

			expectEnding({ type: 'start-given-back' });
			expect(metrics.recordError).not.toHaveBeenCalled();
		});

		it('releases the lease with its fence only after the lease is aborted when the holder waits', async () => {
			await startAndPoll();
			expect(leases.releaseIfStillHeld).not.toHaveBeenCalled();

			await claimer.stop();

			expect(heldLeases()[0].signal.aborted).toBe(true);
			expectEnding({ type: 'start-given-back' });
		});

		it('keeps polling when a release fails and sends it once more at stop', async () => {
			hold.mockResolvedValue();
			leases.releaseIfStillHeld.mockRejectedValue(new Error('database unavailable'));

			await startAndPoll();
			await vi.advanceTimersByTimeAsync(POLL_MS);
			await claimer.stop();

			expect(leases.releaseIfStillHeld).toHaveBeenCalledTimes(2);
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to release lease',
				expect.objectContaining({ kind: 'test-kind', key: { workflowId: 'a' } }),
			);
			expect(metrics.recordError.mock.calls).toEqual([
				['test-kind', 'release'],
				['test-kind', 'release'],
			]);
			expect(leases.hasClaimableWithoutLocking).toHaveBeenCalledTimes(2);
			expect(heldLeases()[0].signal.aborted).toBe(false);
		});
	});

	describe('failed release', () => {
		const RELEASE_LIMIT_MS = 5000;
		const pendingReleases: Array<() => void> = [];

		const releaseThatWaits = async () =>
			await new Promise<boolean>((resolve) => pendingReleases.push(() => resolve(true)));

		const releasesOf = (key: string) =>
			leases.releaseIfStillHeld.mock.calls.filter(([fence]) => fence.id === ROW_IDS[key]);

		const lastExcludedKeys = () =>
			leases.hasClaimableWithoutLocking.mock.calls
				.at(-1)![0]
				.excludedKeys.map((key) => key.workflowId);

		beforeEach(() => {
			leases.hasClaimableWithoutLocking.mockResolvedValueOnce(true);
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a')]);
			leases.fetchHeldIdsAndTokens.mockResolvedValue([]);
			hold.mockResolvedValue();
		});

		afterEach(async () => {
			for (const finish of pendingReleases.splice(0)) finish();
			await vi.advanceTimersByTimeAsync(0);
		});

		it('sends a failed release again with the same ending on the next beat', async () => {
			leases.markReadyIfStillHeld.mockResolvedValue(true);
			leases.releaseIfStillHeld.mockRejectedValueOnce(new Error('database unavailable'));
			hold.mockImplementation(async (lease) => {
				await lease.ready();
				throw new Error('crashed');
			});
			await startAndPoll();
			expect(leases.releaseIfStillHeld).toHaveBeenCalledTimes(1);

			await beat();

			const release = [
				expect.objectContaining({ id: 1, leaseSessionId: 'session-1', fencingToken: 11 }),
				{ type: 'run-failed', error: 'crashed', backoffSeconds: 10 },
				CHECK_TIMEOUT_MS,
				{},
			];
			expect(leases.releaseIfStillHeld.mock.calls).toEqual([release, release]);

			await beat();

			expect(leases.releaseIfStillHeld).toHaveBeenCalledTimes(2);
		});

		it('retries every failed release on each beat while one of them keeps failing', async () => {
			leases.lockAndFetchClaimable.mockReset();
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a'), row('b')]);
			leases.lockAndFetchClaimable.mockResolvedValue([]);
			let failedReleaseOfB = false;
			leases.releaseIfStillHeld.mockImplementation(async (fence) => {
				if (fence.id === ROW_IDS.b) {
					if (failedReleaseOfB) return true;
					failedReleaseOfB = true;
				}
				throw new Error('database unavailable');
			});
			await startAndPoll();

			await beat();
			await beat();

			expect(releasesOf('a')).toHaveLength(3);
			expect(releasesOf('b')).toHaveLength(2);
		});

		it('logs one warning for each retry run with the number of releases that failed again', async () => {
			leases.lockAndFetchClaimable.mockReset();
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a'), row('b'), row('c')]);
			leases.lockAndFetchClaimable.mockResolvedValue([]);
			leases.releaseIfStillHeld.mockRejectedValue(new Error('database unavailable'));
			await startAndPoll();
			logger.warn.mockClear();

			await beat();

			expect(logger.warn.mock.calls).toEqual([
				[
					'Failed to send failed lease releases again',
					{ kind: 'test-kind', failedAgain: 3, error: new Error('database unavailable') },
				],
			]);
		});

		it('sends one failed release at a time, also when the next beat comes during the run', async () => {
			leases.lockAndFetchClaimable.mockReset();
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a'), row('b')]);
			leases.lockAndFetchClaimable.mockResolvedValue([]);
			leases.releaseIfStillHeld
				.mockImplementation(releaseThatWaits)
				.mockRejectedValueOnce(new Error('database unavailable'))
				.mockRejectedValueOnce(new Error('database unavailable'));
			await startAndPoll();

			await beat();
			expect(leases.releaseIfStillHeld).toHaveBeenCalledTimes(3);

			await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS);
			expect(releasesOf('b')).toHaveLength(2);

			await beat();
			expect(releasesOf('a')).toHaveLength(2);

			leases.releaseIfStillHeld.mockResolvedValue(true);
		});

		it('gives up a release that does not settle within the limit, then sends it again on the next beat', async () => {
			claimer = build({ heldLeaseCheckTimeoutMs: RELEASE_LIMIT_MS });
			leases.hasClaimableWithoutLocking.mockResolvedValue(true);
			leases.releaseIfStillHeld.mockImplementationOnce(releaseThatWaits);
			await startAndPoll('session-1', POLL_MS);
			expect(leases.releaseIfStillHeld).toHaveBeenCalledTimes(1);

			await vi.advanceTimersByTimeAsync(RELEASE_LIMIT_MS - 1);
			expect(lastExcludedKeys()).toEqual(['a']);
			expect(logger.warn).not.toHaveBeenCalled();

			await vi.advanceTimersByTimeAsync(POLL_MS);

			expect(lastExcludedKeys()).toEqual([]);
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to release lease',
				expect.objectContaining({ kind: 'test-kind', key: { workflowId: 'a' } }),
			);
			expect(metrics.recordError.mock.calls).toEqual([['test-kind', 'release']]);

			await beat();

			expect(leases.releaseIfStillHeld).toHaveBeenCalledTimes(2);
		});

		it('sends a failed release again with its own session after that session is replaced', async () => {
			leases.releaseIfStillHeld.mockRejectedValueOnce(new Error('database unavailable'));
			await startAndPoll();

			session.currentSessionId = 'session-2';
			await beat('session-2');

			expect(leases.releaseIfStillHeld.mock.calls.map(([fence]) => fence.leaseSessionId)).toEqual([
				'session-1',
				'session-1',
			]);
		});

		it('stops the pass of failed releases at stop at the first release that fails', async () => {
			leases.lockAndFetchClaimable.mockReset();
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a'), row('b')]);
			leases.lockAndFetchClaimable.mockResolvedValue([]);
			hold.mockResolvedValue();
			leases.releaseIfStillHeld.mockRejectedValue(new Error('database unavailable'));
			await startAndPoll();
			const releasesBeforeStop = leases.releaseIfStillHeld.mock.calls.length;

			await claimer.stop();

			expect(leases.releaseIfStillHeld.mock.calls.length - releasesBeforeStop).toBe(1);
		});

		it('sends a failed release that a running retry skipped once more before the session release at stop', async () => {
			leases.lockAndFetchClaimable.mockReset();
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a'), row('b')]);
			leases.releaseIfStillHeld
				.mockRejectedValueOnce(new Error('database unavailable'))
				.mockRejectedValueOnce(new Error('database unavailable'))
				.mockImplementationOnce(releaseThatWaits);
			await startAndPoll();
			await beat();

			const stopping = claimer.stop();
			for (const finish of pendingReleases.splice(0)) finish();
			await stopping;

			const { invocationCallOrder } = leases.releaseIfStillHeld.mock;
			expect(releasesOf('b')).toHaveLength(2);
			expect(invocationCallOrder[invocationCallOrder.length - 1]).toBeLessThan(
				leases.releaseAllOfSession.mock.invocationCallOrder[0],
			);
		});

		it('waits for a running retry before it releases the session', async () => {
			leases.releaseIfStillHeld
				.mockRejectedValueOnce(new Error('database unavailable'))
				.mockImplementationOnce(releaseThatWaits);
			await startAndPoll();
			await beat();

			const stopping = claimer.stop();
			await vi.advanceTimersByTimeAsync(0);

			expect(leases.releaseIfStillHeld).toHaveBeenCalledTimes(2);
			expect(leases.releaseAllOfSession).not.toHaveBeenCalled();

			for (const finish of pendingReleases.splice(0)) finish();
			await stopping;

			expect(leases.releaseAllOfSession).toHaveBeenCalledTimes(1);
		});
	});

	describe('start timeout', () => {
		let heldAtMs = 0;

		beforeEach(() => {
			leases.hasClaimableWithoutLocking.mockResolvedValueOnce(true);
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a')]);
			hold.mockImplementation(async (lease) => {
				heldAtMs = Date.now();
				await untilAborted(lease);
			});
		});

		it('aborts a holder that is not ready with start-timeout at the timeout and not before, then writes start-failed', async () => {
			await startAndPoll();
			const [lease] = heldLeases();

			await vi.advanceTimersByTimeAsync(heldAtMs + START_TIMEOUT_SECONDS * 1000 - 1 - Date.now());
			expect(lease.signal.aborted).toBe(false);

			await vi.advanceTimersByTimeAsync(1);
			expect(lease.signal.aborted).toBe(true);
			expect(lease.signal.reason).toMatchObject({
				name: 'LeaseEndedError',
				reason: 'start-timeout',
			});
			expect(leases.releaseIfStillHeld).toHaveBeenCalledWith(
				expect.objectContaining({ id: 1 }),
				{
					type: 'start-failed',
					error: `Holder did not become ready within ${START_TIMEOUT_SECONDS} seconds`,
				},
				CHECK_TIMEOUT_MS,
				{},
			);
		});

		describe('with a ready mark that never settles', () => {
			let settleMark: (marked: boolean) => void = () => {};

			beforeEach(() => {
				leases.markReadyIfStillHeld.mockReturnValue(
					new Promise<boolean>((resolve) => (settleMark = resolve)),
				);
			});

			afterEach(async () => {
				settleMark(true);
				await vi.advanceTimersByTimeAsync(0);
			});

			it.each([
				{ holder: 'awaits it', markReady: async (lease: HeldLease) => await lease.ready() },
				{
					holder: 'does not await it',
					markReady: async (lease: HeldLease) => {
						void lease.ready().catch(() => {});
					},
				},
			])(
				'releases the lease at the start timeout when its ready mark never settles and the holder $holder',
				async ({ markReady }) => {
					hold.mockImplementation(async (lease) => {
						heldAtMs = Date.now();
						await markReady(lease as HeldLease);
					});
					await startAndPoll();

					await vi.advanceTimersByTimeAsync(
						heldAtMs + START_TIMEOUT_SECONDS * 1000 - 1 - Date.now(),
					);
					expect(leases.releaseIfStillHeld).not.toHaveBeenCalled();

					await vi.advanceTimersByTimeAsync(1);
					expect(leases.releaseIfStillHeld).toHaveBeenCalledTimes(1);
				},
			);
		});

		it('limits the ready mark to the start timeout of the kind', async () => {
			leases.markReadyIfStillHeld.mockResolvedValue(true);
			await startAndPoll();
			const [lease] = heldLeases();

			await lease.ready();

			expect(leases.markReadyIfStillHeld).toHaveBeenCalledWith(
				expect.anything(),
				START_TIMEOUT_SECONDS * 1000,
				{},
			);
		});

		it('does not abort a holder that is ready before the timeout', async () => {
			leases.markReadyIfStillHeld.mockResolvedValue(true);
			await startAndPoll();
			const [lease] = heldLeases();
			await lease.ready();

			await vi.advanceTimersByTimeAsync(START_TIMEOUT_SECONDS * 1000 * 2);

			expect(lease.signal.aborted).toBe(false);
			expect(leases.releaseIfStillHeld).not.toHaveBeenCalled();
		});
	});

	describe('disarm grace', () => {
		const WARNING = 'Lease holder did not return after its lease ended';

		const graceWarnings = () => logger.warn.mock.calls.filter(([message]) => message === WARNING);

		beforeEach(() => {
			leases.hasClaimableWithoutLocking.mockResolvedValueOnce(true);
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a')]);
		});

		let heldAtMs = 0;
		let returnHolder: () => void = () => {};

		afterEach(async () => {
			const stopping = claimer.stop();
			await vi.advanceTimersByTimeAsync(0);
			returnHolder();
			returnHolder = () => {};
			await stopping;
		});

		const holdUntilAborted = () =>
			hold.mockImplementation(async (lease) => {
				heldAtMs = Date.now();
				await untilAborted(lease);
			});

		const stuckHolder = () =>
			hold.mockImplementation(async (lease) => {
				heldAtMs = Date.now();
				await untilAborted(lease);
				await new Promise<void>((resolve) => (returnHolder = resolve));
			});

		const advanceToStartTimeout = async () =>
			await vi.advanceTimersByTimeAsync(heldAtMs + START_TIMEOUT_SECONDS * 1000 - Date.now());

		const endings = [
			{
				reason: 'lost',
				end: async () => claimer.onSessionLost('session-1'),
			},
			{
				reason: 'shutdown',
				end: async () => {
					void claimer.stop();
				},
			},
			{
				reason: 'start-timeout',
				end: async () => await advanceToStartTimeout(),
			},
		];

		it.each(endings)(
			'warns once when the holder is still running the grace after the lease ended with $reason',
			async ({ reason, end }) => {
				stuckHolder();
				await startAndPoll();

				await end();
				await vi.advanceTimersByTimeAsync(DISARM_GRACE_SECONDS * 1000 - 1);
				expect(graceWarnings()).toHaveLength(0);

				await vi.advanceTimersByTimeAsync(1 + DISARM_GRACE_SECONDS * 1000 * 3);

				expect(graceWarnings()).toHaveLength(1);
				expect(graceWarnings()[0]).toEqual([
					WARNING,
					{
						kind: 'test-kind',
						key: { workflowId: 'a' },
						reason,
						disarmGraceSeconds: DISARM_GRACE_SECONDS,
					},
				]);

				returnHolder();
				await vi.advanceTimersByTimeAsync(0);
			},
		);

		it.each(endings)(
			'logs no warning when the holder returns within the grace after the lease ended with $reason',
			async ({ end }) => {
				holdUntilAborted();
				await startAndPoll();

				await end();
				await vi.advanceTimersByTimeAsync(DISARM_GRACE_SECONDS * 1000 * 3);

				expect(graceWarnings()).toHaveLength(0);
			},
		);

		it('warns when the holder aborts the lease before its first await and never returns', async () => {
			hold.mockImplementation(async (lease) => {
				(lease as HeldLease).abort('lost');
				await new Promise<void>((resolve) => (returnHolder = resolve));
			});
			await startAndPoll();

			await vi.advanceTimersByTimeAsync(DISARM_GRACE_SECONDS * 1000 * 2);

			expect(graceWarnings()).toHaveLength(1);
			expect(graceWarnings()[0][1]).toMatchObject({ reason: 'lost' });
		});

		it('logs no warning when the lease is aborted while the release write of a returned holder is pending', async () => {
			let finishRelease: (released: boolean) => void = () => {};
			leases.releaseIfStillHeld.mockReturnValue(
				new Promise<boolean>((resolve) => {
					finishRelease = resolve;
				}),
			);
			hold.mockResolvedValue();
			await startAndPoll();
			expect(leases.releaseIfStillHeld).toHaveBeenCalledTimes(1);

			claimer.onSessionLost('session-1');
			void claimer.stop();
			await vi.advanceTimersByTimeAsync(DISARM_GRACE_SECONDS * 1000 * 3);
			finishRelease(true);
			await vi.advanceTimersByTimeAsync(DISARM_GRACE_SECONDS * 1000 * 3);

			expect(graceWarnings()).toHaveLength(0);
		});
	});

	describe('keys with an unfinished local holder', () => {
		const filterOf = (
			calls: Array<[{ excludedKeys: readonly StoredLeaseKey[] }, ...unknown[]]>,
			index = -1,
		) => calls.at(index)![0].excludedKeys.map((key) => key.workflowId);

		beforeEach(() => {
			leases.hasClaimableWithoutLocking.mockResolvedValue(true);
		});

		it('passes the key of a running holder to the existence check and the lock', async () => {
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a')]);

			await startAndPoll('session-1', POLL_MS * 2.5);

			expect(leases.hasClaimableWithoutLocking).toHaveBeenCalledTimes(2);
			expect(filterOf(leases.hasClaimableWithoutLocking.mock.calls, 0)).toEqual([]);
			expect(filterOf(leases.hasClaimableWithoutLocking.mock.calls)).toEqual(['a']);
			expect(leases.lockAndFetchClaimable).toHaveBeenCalledTimes(2);
			expect(filterOf(leases.lockAndFetchClaimable.mock.calls, 0)).toEqual([]);
			expect(filterOf(leases.lockAndFetchClaimable.mock.calls)).toEqual(['a']);
		});

		it('keeps the key until the release of a finished holder settles, then claims it again', async () => {
			claimer = build({ heldLeaseCheckTimeoutMs: 10_000 });
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a')]);
			hold.mockResolvedValue();
			let finishRelease!: () => void;
			leases.releaseIfStillHeld.mockImplementationOnce(
				async () => await new Promise<boolean>((resolve) => (finishRelease = () => resolve(true))),
			);

			await startAndPoll('session-1', POLL_MS * 2.5);

			expect(leases.releaseIfStillHeld).toHaveBeenCalledTimes(1);
			expect(filterOf(leases.hasClaimableWithoutLocking.mock.calls)).toEqual(['a']);
			expect(filterOf(leases.lockAndFetchClaimable.mock.calls)).toEqual(['a']);

			finishRelease();
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a')]);
			await vi.advanceTimersByTimeAsync(POLL_MS);

			expect(filterOf(leases.hasClaimableWithoutLocking.mock.calls)).toEqual([]);
			expect(filterOf(leases.lockAndFetchClaimable.mock.calls)).toEqual([]);
			expect(heldLeases().map((lease) => lease.key.workflowId)).toEqual(['a', 'a']);
		});
	});

	describe('stop', () => {
		it('aborts every held lease with shutdown and waits for the holders to release', async () => {
			leases.hasClaimableWithoutLocking.mockResolvedValueOnce(true);
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a'), row('b')]);
			const finishers: Array<() => void> = [];
			hold.mockImplementation(async (lease) => {
				await untilAborted(lease);
				await new Promise<void>((resolve) => finishers.push(resolve));
			});
			await startAndPoll();

			let stopped = false;
			const stopping = claimer.stop().then(() => {
				stopped = true;
			});
			await vi.advanceTimersByTimeAsync(0);

			for (const lease of heldLeases()) {
				expect(lease.signal.aborted).toBe(true);
				expect(lease.signal.reason).toMatchObject({ name: 'LeaseEndedError', reason: 'shutdown' });
			}
			expect(stopped).toBe(false);
			expect(leases.releaseIfStillHeld).not.toHaveBeenCalled();

			for (const finish of finishers) finish();
			await stopping;

			expect(stopped).toBe(true);
			expect(leases.releaseIfStillHeld).toHaveBeenCalledTimes(2);
		});

		it('waits for a running claim round before it resolves', async () => {
			leases.hasClaimableWithoutLocking.mockResolvedValueOnce(true);
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a')]);
			let commit!: () => void;
			txRunner.run.mockImplementationOnce(async (_ctx, fn) => {
				const result = await fn(txCtx);
				await new Promise<void>((resolve) => (commit = resolve));
				return result;
			});
			await startAndPoll();

			let stopped = false;
			const stopping = claimer.stop().then(() => {
				stopped = true;
			});
			await vi.advanceTimersByTimeAsync(0);
			expect(stopped).toBe(false);

			commit();
			await stopping;

			expect(stopped).toBe(true);
			expect(hold).not.toHaveBeenCalled();
		});

		it('releases the rows of a claim round that commits after stop', async () => {
			leases.hasClaimableWithoutLocking.mockResolvedValueOnce(true);
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a')]);
			let commit!: () => void;
			let committed = false;
			txRunner.run.mockImplementationOnce(async (_ctx, fn) => {
				const result = await fn(txCtx);
				await new Promise<void>((resolve) => (commit = resolve));
				committed = true;
				return result;
			});
			let committedBeforeRelease: boolean | undefined;
			leases.releaseAllOfSession.mockImplementation(async () => {
				committedBeforeRelease = committed;
			});
			await startAndPoll();
			const stopping = claimer.stop();
			await vi.advanceTimersByTimeAsync(0);

			commit();
			await stopping;

			expect(leases.releaseAllOfSession).toHaveBeenCalledWith('test-kind', 'session-1', null, {});
			expect(committedBeforeRelease).toBe(true);
			expect(hold).not.toHaveBeenCalled();
		});

		describe('with a holder that never returns', () => {
			const stuckHolders: Array<() => void> = [];

			beforeEach(() => {
				leases.hasClaimableWithoutLocking.mockResolvedValueOnce(true);
				leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a')]);
				hold.mockImplementation(async (lease) => {
					await untilAborted(lease);
					await new Promise<void>((resolve) => stuckHolders.push(resolve));
				});
			});

			afterEach(async () => {
				for (const finish of stuckHolders.splice(0)) finish();
				await vi.advanceTimersByTimeAsync(0);
			});

			it('resolves stop after the shutdown grace, then releases the session and warns with the stuck key', async () => {
				await startAndPoll();
				let stopped = false;
				const stopping = claimer.stop().then(() => {
					stopped = true;
				});

				await vi.advanceTimersByTimeAsync(SHUTDOWN_GRACE_SECONDS * 1000 - 1);
				expect(stopped).toBe(false);
				expect(leases.releaseAllOfSession).not.toHaveBeenCalled();

				await vi.advanceTimersByTimeAsync(1);

				expect(stopped).toBe(true);
				expect(leases.releaseAllOfSession).toHaveBeenCalledTimes(1);
				expect(leases.releaseAllOfSession).toHaveBeenCalledWith('test-kind', 'session-1', null, {});
				expect(logger.warn).toHaveBeenCalledTimes(1);
				expect(logger.warn).toHaveBeenCalledWith(
					expect.any(String),
					expect.objectContaining({ kind: 'test-kind', key: { workflowId: 'a' } }),
				);
				await stopping;
			});
		});

		it('keeps the attempt of a lease whose start timed out when its holder is still running at shutdown', async () => {
			leases.hasClaimableWithoutLocking.mockResolvedValueOnce(true);
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a'), row('b')]);
			let finishStuckHolder!: () => void;
			hold.mockImplementation(async (lease) => {
				if (lease.key.workflowId === 'a') {
					await new Promise<void>((resolve) => (finishStuckHolder = resolve));
				} else {
					await untilAborted(lease);
				}
			});
			await startAndPoll();
			await vi.advanceTimersByTimeAsync(START_TIMEOUT_SECONDS * 1000);

			const stopping = claimer.stop();
			await vi.advanceTimersByTimeAsync(SHUTDOWN_GRACE_SECONDS * 1000);
			await stopping;
			finishStuckHolder();
			await vi.advanceTimersByTimeAsync(0);

			expect(leases.releaseAllOfSession).toHaveBeenCalledWith(
				'test-kind',
				'session-1',
				{
					fencingTokens: [11],
					error: `Holder did not become ready within ${START_TIMEOUT_SECONDS} seconds`,
				},
				{},
			);
		});

		it('warns once and still releases the session when a claim round outlives the shutdown grace', async () => {
			leases.hasClaimableWithoutLocking.mockImplementationOnce(
				async () => await new Promise<boolean>(() => {}),
			);
			await startAndPoll();
			const stopping = claimer.stop();

			await vi.advanceTimersByTimeAsync(SHUTDOWN_GRACE_SECONDS * 1000);
			await stopping;

			expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
				'Lease claim round did not finish within the shutdown grace',
				{ kind: 'test-kind', shutdownGraceSeconds: SHUTDOWN_GRACE_SECONDS },
			);
			expect(leases.releaseAllOfSession).toHaveBeenCalledTimes(1);
		});

		it('releases the session once, after every holder that returned has released its own lease', async () => {
			leases.hasClaimableWithoutLocking.mockResolvedValueOnce(true);
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a'), row('b')]);
			const HOLDER_CLEANUP_MS = 1000;
			hold.mockImplementation(async (lease) => {
				await untilAborted(lease);
				await new Promise<void>((resolve) => setTimeout(resolve, HOLDER_CLEANUP_MS));
			});
			await startAndPoll();
			const stopping = claimer.stop();
			const stoppingAgain = claimer.stop();

			await vi.advanceTimersByTimeAsync(HOLDER_CLEANUP_MS);
			await stopping;
			await stoppingAgain;

			expect(leases.releaseAllOfSession).toHaveBeenCalledTimes(1);
			expect(leases.releaseIfStillHeld).toHaveBeenCalledTimes(2);
			expect(Math.max(...leases.releaseIfStillHeld.mock.invocationCallOrder)).toBeLessThan(
				leases.releaseAllOfSession.mock.invocationCallOrder[0],
			);
		});

		it('stops polling', async () => {
			await startAndPoll();
			await claimer.stop();
			leases.hasClaimableWithoutLocking.mockClear();

			await vi.advanceTimersByTimeAsync(POLL_MS * 5);

			expect(leases.hasClaimableWithoutLocking).not.toHaveBeenCalled();
			expect(vi.getTimerCount()).toBe(0);
		});

		it('keeps a newer lease of the same key when an older holder of that key finishes late', async () => {
			leases.hasClaimableWithoutLocking.mockResolvedValue(true);
			leases.lockAndFetchClaimable.mockResolvedValue([row('a')]);
			let finishFirst!: () => void;
			hold.mockImplementationOnce(
				async () => await new Promise<void>((resolve) => (finishFirst = resolve)),
			);
			await startAndPoll('session-1', POLL_MS * 2.5);
			expect(heldLeases().length).toBeGreaterThanOrEqual(2);
			const newer = heldLeases().at(-1)!;
			leases.hasClaimableWithoutLocking.mockResolvedValue(false);

			finishFirst();
			await vi.advanceTimersByTimeAsync(0);
			await claimer.stop();

			expect(newer.signal.aborted).toBe(true);
			expect(newer.signal.reason).toMatchObject({ reason: 'shutdown' });
		});
	});

	describe('beat check', () => {
		const claimHeld = async (keys: string[]) => {
			leases.hasClaimableWithoutLocking.mockResolvedValueOnce(true);
			leases.lockAndFetchClaimable.mockResolvedValueOnce(keys.map((key) => row(key)));
			await startAndPoll();
		};

		const leaseOf = (key: string) => heldLeases().find((lease) => lease.key.workflowId === key)!;

		let nowMs: number;

		beforeEach(() => {
			nowMs = 0;
			vi.spyOn(clock, 'monotonicMs').mockImplementation(() => nowMs);
		});

		it('keeps a lease whose row in the renewed session still has its token', async () => {
			await claimHeld(['a', 'b']);
			nowMs = 100;
			leases.fetchHeldIdsAndTokens.mockResolvedValue([
				{ id: 1, fencingToken: 11, revoked: false },
				{ id: 2, fencingToken: 12, revoked: false },
			]);

			await beat();

			expect(leases.fetchHeldIdsAndTokens).toHaveBeenCalledWith(
				'test-kind',
				'session-1',
				CHECK_TIMEOUT_MS,
				{},
			);
			expect(leaseOf('a').signal.aborted).toBe(false);
			expect(leaseOf('b').signal.aborted).toBe(false);
		});

		it.each([
			{
				change: 'is gone or moved to another session',
				rows: [{ id: 2, fencingToken: 12, revoked: false }],
			},
			{
				change: 'has another token',
				rows: [
					{ id: 1, fencingToken: 99, revoked: false },
					{ id: 2, fencingToken: 12, revoked: false },
				],
			},
			{
				change: 'is revoked',
				rows: [
					{ id: 1, fencingToken: 11, revoked: true },
					{ id: 2, fencingToken: 12, revoked: false },
				],
			},
		])('aborts with lost a lease whose row $change', async ({ rows }) => {
			await claimHeld(['a', 'b']);
			nowMs = 100;
			leases.fetchHeldIdsAndTokens.mockResolvedValue(rows);

			await beat();

			expect(leaseOf('a').signal.reason).toMatchObject({ name: 'LeaseEndedError', reason: 'lost' });
			expect(leaseOf('b').signal.aborted).toBe(false);
		});

		it('skips a lease created at the moment the read started', async () => {
			await claimHeld(['a']);
			leases.fetchHeldIdsAndTokens.mockResolvedValue([]);

			await beat();

			expect(leaseOf('a').signal.aborted).toBe(false);
		});

		it('skips a lease claimed while the read is in flight', async () => {
			await claimHeld(['a']);
			nowMs = 100;
			let finishRead!: (
				rows: Array<{ id: number; fencingToken: number; revoked: boolean }>,
			) => void;
			leases.fetchHeldIdsAndTokens.mockImplementation(
				async () => await new Promise((resolve) => (finishRead = resolve)),
			);
			await beat();

			nowMs = 200;
			leases.hasClaimableWithoutLocking.mockResolvedValueOnce(true);
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('c')]);
			await vi.advanceTimersByTimeAsync(POLL_MS);
			finishRead([{ id: 1, fencingToken: 11, revoked: false }]);
			await vi.advanceTimersByTimeAsync(0);

			expect(leaseOf('c').signal.aborted).toBe(false);
			expect(leaseOf('a').signal.aborted).toBe(false);
		});

		it('skips a lease claimed under another session', async () => {
			await claimHeld(['a']);
			session.currentSessionId = 'session-2';
			leases.hasClaimableWithoutLocking.mockResolvedValueOnce(true);
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('b')]);
			await vi.advanceTimersByTimeAsync(POLL_MS);
			nowMs = 100;
			leases.fetchHeldIdsAndTokens.mockResolvedValue([]);

			await beat('session-1');

			expect(leaseOf('a').signal.reason).toMatchObject({ reason: 'lost' });
			expect(leaseOf('b').signal.aborted).toBe(false);
		});

		it('runs one check at a time', async () => {
			await claimHeld(['a']);
			nowMs = 100;
			let reading = 0;
			let mostReading = 0;
			const finishReads: Array<() => void> = [];
			leases.fetchHeldIdsAndTokens.mockImplementation(async () => {
				reading++;
				mostReading = Math.max(mostReading, reading);
				await new Promise<void>((resolve) => finishReads.push(resolve));
				reading--;
				return [{ id: 1, fencingToken: 11, revoked: false }];
			});

			await beat();
			await beat();
			finishReads.shift()!();
			await vi.advanceTimersByTimeAsync(0);
			await beat();
			finishReads.shift()!();
			await vi.advanceTimersByTimeAsync(0);
			finishReads.shift()!();
			await vi.advanceTimersByTimeAsync(0);

			expect(leases.fetchHeldIdsAndTokens).toHaveBeenCalledTimes(3);
			expect(mostReading).toBe(1);
		});

		it('runs one more check with the latest session id when renewals arrive during a check', async () => {
			await claimHeld(['a']);
			nowMs = 100;
			let finishRead!: (
				rows: Array<{ id: number; fencingToken: number; revoked: boolean }>,
			) => void;
			leases.fetchHeldIdsAndTokens.mockImplementationOnce(
				async () => await new Promise((resolve) => (finishRead = resolve)),
			);
			leases.fetchHeldIdsAndTokens.mockResolvedValue([{ id: 1, fencingToken: 11, revoked: false }]);

			await beat('session-1');
			session.currentSessionId = 'session-2';
			await beat('session-2');
			session.currentSessionId = 'session-3';
			await beat('session-3');

			expect(leases.fetchHeldIdsAndTokens).toHaveBeenCalledTimes(1);

			finishRead([{ id: 1, fencingToken: 11, revoked: false }]);
			await vi.advanceTimersByTimeAsync(0);

			expect(leases.fetchHeldIdsAndTokens.mock.calls.map(([, sessionId]) => sessionId)).toEqual([
				'session-1',
				'session-3',
			]);
		});

		it('logs and aborts nothing when the read fails before the fail-safe threshold', async () => {
			await claimHeld(['a']);
			nowMs = FAIL_SAFE_MS;
			leases.fetchHeldIdsAndTokens.mockRejectedValue(new Error('database unavailable'));

			await beat();

			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to check held leases',
				expect.objectContaining({ kind: 'test-kind', sessionId: 'session-1' }),
			);
			expect(logger.warn).not.toHaveBeenCalledWith(
				'Gave up held leases after no held lease check succeeded',
				expect.anything(),
			);
			expect(metrics.recordError.mock.calls).toEqual([['test-kind', 'held-check']]);
			expect(leaseOf('a').signal.aborted).toBe(false);
		});

		it('gives up a read that outlasts the timeout and aborts nothing', async () => {
			await claimHeld(['a']);
			nowMs = 100;
			leases.fetchHeldIdsAndTokens.mockImplementationOnce(async () => await new Promise(() => {}));

			await beat();
			await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS);

			expect(logger.warn).toHaveBeenCalledWith(
				'Held lease check timed out',
				expect.objectContaining({ kind: 'test-kind', sessionId: 'session-1' }),
			);
			expect(metrics.recordError.mock.calls).toEqual([['test-kind', 'held-check-timeout']]);
			expect(leaseOf('a').signal.aborted).toBe(false);
		});

		it('starts no read while an abandoned read is pending and reads again once it settles', async () => {
			await claimHeld(['a']);
			nowMs = 100;
			let finishAbandoned!: (
				rows: Array<{ id: number; fencingToken: number; revoked: boolean }>,
			) => void;
			leases.fetchHeldIdsAndTokens.mockImplementationOnce(
				async () => await new Promise((resolve) => (finishAbandoned = resolve)),
			);
			leases.fetchHeldIdsAndTokens.mockResolvedValue([]);
			await beat();
			await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS);

			await beat();

			expect(leases.fetchHeldIdsAndTokens).toHaveBeenCalledTimes(1);
			expect(logger.debug).toHaveBeenCalledWith(
				'Skipped held lease check while an abandoned read is pending',
				expect.objectContaining({ kind: 'test-kind', sessionId: 'session-1' }),
			);

			finishAbandoned([{ id: 1, fencingToken: 11, revoked: false }]);
			await vi.advanceTimersByTimeAsync(0);
			await beat();

			expect(leases.fetchHeldIdsAndTokens).toHaveBeenCalledTimes(2);
			expect(leaseOf('a').signal.reason).toMatchObject({ reason: 'lost' });
		});

		it('counts each check skipped behind an abandoned read as a held check timeout', async () => {
			await claimHeld(['a']);
			nowMs = 100;
			leases.fetchHeldIdsAndTokens.mockImplementationOnce(async () => await new Promise(() => {}));
			await beat();
			await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS);

			await beat();
			await beat();

			expect(metrics.recordError.mock.calls).toEqual([
				['test-kind', 'held-check-timeout'],
				['test-kind', 'held-check-timeout'],
				['test-kind', 'held-check-timeout'],
			]);
		});

		it('aborts every held lease with lost when reads keep failing past the fail-safe threshold', async () => {
			await claimHeld(['a', 'b']);
			leases.fetchHeldIdsAndTokens.mockRejectedValue(new Error('database unavailable'));
			nowMs = 100;
			await beat();
			nowMs = 20_000;
			await beat();

			expect(leaseOf('a').signal.aborted).toBe(false);

			nowMs = FAIL_SAFE_MS + 1;
			await beat();

			for (const lease of heldLeases()) {
				expect(lease.signal.reason).toMatchObject({ name: 'LeaseEndedError', reason: 'lost' });
			}
			expect(leases.releaseIfStillHeld).toHaveBeenCalledTimes(2);
			expect(logger.warn).toHaveBeenCalledWith(
				'Gave up held leases after no held lease check succeeded',
				{ kind: 'test-kind', sessionId: 'session-1', elapsedMs: 36_501, failSafeMs: 36_500 },
			);
		});

		it('warns only for the beat that gives up the leases while reads keep failing', async () => {
			let finishHolders!: () => void;
			const holdersDone = new Promise<void>((resolve) => (finishHolders = resolve));
			hold.mockImplementation(async (lease) => {
				await untilAborted(lease);
				await holdersDone;
			});
			await claimHeld(['a']);
			leases.fetchHeldIdsAndTokens.mockRejectedValue(new Error('database unavailable'));

			nowMs = FAIL_SAFE_MS + 1;
			await beat();
			nowMs = FAIL_SAFE_MS + 5000;
			await beat();
			finishHolders();
			await vi.advanceTimersByTimeAsync(0);
			nowMs = FAIL_SAFE_MS + 10_000;
			await beat();

			const giveUpWarnings = logger.warn.mock.calls.filter(
				([message]) => message === 'Gave up held leases after no held lease check succeeded',
			);
			expect(giveUpWarnings).toHaveLength(1);
			expect(metrics.recordError.mock.calls.filter(([, op]) => op === 'fail-safe')).toEqual([
				['test-kind', 'fail-safe'],
			]);
		});

		it('counts the fail-safe threshold from the start of the last successful read', async () => {
			await claimHeld(['a']);
			nowMs = 10_000;
			let finishRead!: (
				rows: Array<{ id: number; fencingToken: number; revoked: boolean }>,
			) => void;
			leases.fetchHeldIdsAndTokens.mockImplementationOnce(
				async () => await new Promise((resolve) => (finishRead = resolve)),
			);
			await beat();
			nowMs = 20_000;
			finishRead([{ id: 1, fencingToken: 11, revoked: false }]);
			await vi.advanceTimersByTimeAsync(0);
			leases.fetchHeldIdsAndTokens.mockRejectedValue(new Error('database unavailable'));

			nowMs = 10_000 + FAIL_SAFE_MS;
			await beat();

			expect(leaseOf('a').signal.aborted).toBe(false);

			nowMs = 10_000 + FAIL_SAFE_MS + 1;
			await beat();

			expect(leaseOf('a').signal.reason).toMatchObject({ name: 'LeaseEndedError', reason: 'lost' });
		});

		it('checks normally on later beats after the fail-safe abort', async () => {
			await claimHeld(['a']);
			leases.fetchHeldIdsAndTokens.mockRejectedValueOnce(new Error('database unavailable'));
			nowMs = FAIL_SAFE_MS + 1;
			await beat();
			expect(leaseOf('a').signal.aborted).toBe(true);

			leases.hasClaimableWithoutLocking.mockResolvedValueOnce(true);
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('c')]);
			await vi.advanceTimersByTimeAsync(POLL_MS);
			nowMs = FAIL_SAFE_MS + 100;
			leases.fetchHeldIdsAndTokens.mockResolvedValueOnce([
				{ id: 3, fencingToken: 11, revoked: false },
			]);
			await beat();
			nowMs = FAIL_SAFE_MS + 200;
			leases.fetchHeldIdsAndTokens.mockRejectedValueOnce(new Error('database unavailable'));
			await beat();

			expect(leases.fetchHeldIdsAndTokens).toHaveBeenCalledTimes(3);
			expect(leaseOf('c').signal.aborted).toBe(false);
		});

		it('aborts every held lease with lost when a timed-out read crosses the fail-safe threshold', async () => {
			await claimHeld(['a', 'b']);
			nowMs = FAIL_SAFE_MS + 1;
			leases.fetchHeldIdsAndTokens.mockImplementationOnce(async () => await new Promise(() => {}));

			await beat();
			await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS);

			for (const lease of heldLeases()) {
				expect(lease.signal.reason).toMatchObject({ name: 'LeaseEndedError', reason: 'lost' });
			}
		});

		it('aborts every held lease with lost when a beat skipped for an abandoned read crosses the fail-safe threshold', async () => {
			await claimHeld(['a']);
			nowMs = 100;
			leases.fetchHeldIdsAndTokens.mockImplementationOnce(async () => await new Promise(() => {}));
			await beat();
			await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS);

			expect(leaseOf('a').signal.aborted).toBe(false);

			nowMs = FAIL_SAFE_MS + 1;
			await beat();

			expect(leases.fetchHeldIdsAndTokens).toHaveBeenCalledTimes(1);
			expect(leaseOf('a').signal.reason).toMatchObject({ name: 'LeaseEndedError', reason: 'lost' });
		});

		const moveToSecondSession = async (startMs = 1000) => {
			claimer.onSessionLost('session-1');
			session.currentSessionId = 'session-2';
			nowMs = startMs;
			claimer.onSessionStarted('session-2');
			leases.hasClaimableWithoutLocking.mockResolvedValueOnce(true);
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('b')]);
			await vi.advanceTimersByTimeAsync(POLL_MS * 1.2);
		};

		it('aborts no lease of a newer session when a check of an earlier session fails past the fail-safe threshold', async () => {
			await claimHeld(['a']);
			nowMs = 100;
			let failRead!: (error: Error) => void;
			leases.fetchHeldIdsAndTokens.mockImplementationOnce(
				async () => await new Promise((_resolve, reject) => (failRead = reject)),
			);
			await beat('session-1');
			await moveToSecondSession();

			nowMs = 1000 + FAIL_SAFE_MS + 1;
			failRead(new Error('database unavailable'));
			await vi.advanceTimersByTimeAsync(0);

			expect(leaseOf('b').signal.aborted).toBe(false);
		});

		it('keeps the fail-safe clock of a newer session when a check of an earlier session succeeds', async () => {
			await claimHeld(['a']);
			await moveToSecondSession();
			nowMs = 7000;
			leases.fetchHeldIdsAndTokens.mockResolvedValueOnce([]);
			await beat('session-1');

			leases.fetchHeldIdsAndTokens.mockRejectedValue(new Error('database unavailable'));
			nowMs = 1000 + FAIL_SAFE_MS + 1;
			await beat('session-2');

			expect(leaseOf('b').signal.reason).toMatchObject({ name: 'LeaseEndedError', reason: 'lost' });
		});

		it('counts the fail-safe threshold of a new session from its start', async () => {
			await claimHeld(['a']);
			await moveToSecondSession(FAIL_SAFE_MS + 1000);
			leases.fetchHeldIdsAndTokens.mockRejectedValue(new Error('database unavailable'));
			nowMs = FAIL_SAFE_MS + 2000;

			await beat('session-2');

			expect(leaseOf('b').signal.aborted).toBe(false);
		});

		it('runs no queued check once its session is replaced', async () => {
			await claimHeld(['a']);
			nowMs = 100;
			let finishRead!: (
				rows: Array<{ id: number; fencingToken: number; revoked: boolean }>,
			) => void;
			leases.fetchHeldIdsAndTokens.mockImplementationOnce(
				async () => await new Promise((resolve) => (finishRead = resolve)),
			);
			leases.fetchHeldIdsAndTokens.mockResolvedValue([]);

			await beat('session-1');
			await beat('session-1');
			session.currentSessionId = 'session-2';
			finishRead([{ id: 1, fencingToken: 11, revoked: false }]);
			await vi.advanceTimersByTimeAsync(0);

			expect(leases.fetchHeldIdsAndTokens).toHaveBeenCalledTimes(1);
			expect(leaseOf('a').signal.aborted).toBe(false);
		});

		it('starts no read for a renewal after the claimer stopped', async () => {
			await claimHeld(['a']);
			nowMs = 100;
			await claimer.stop();

			await beat();

			expect(leases.fetchHeldIdsAndTokens).not.toHaveBeenCalled();
		});
	});

	describe('session loss', () => {
		it('aborts every held lease with lost when the session is lost', async () => {
			leases.hasClaimableWithoutLocking.mockResolvedValueOnce(true);
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a'), row('b')]);
			await startAndPoll();
			expect(heldLeases()).toHaveLength(2);

			claimer.onSessionLost('session-1');

			for (const lease of heldLeases()) {
				expect(lease.signal.aborted).toBe(true);
				expect(lease.signal.reason).toMatchObject({ name: 'LeaseEndedError', reason: 'lost' });
			}
		});
	});

	describe('metrics', () => {
		const heldGauge = () => metrics.setLeasesHeld.mock.calls;
		let finishHolders: () => void;
		let holdersFinished: Promise<void>;

		beforeEach(() => {
			leases.hasClaimableWithoutLocking.mockResolvedValueOnce(true);
			holdersFinished = new Promise<void>((resolve) => (finishHolders = resolve));
		});

		afterEach(() => {
			finishHolders();
		});

		it('records the claimed leases and sets the held gauge on each round', async () => {
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a'), row('b')]);

			await startAndPoll();

			expect(metrics.recordClaims).toHaveBeenCalledExactlyOnceWith('test-kind', 2);
			expect(heldGauge()).toEqual([
				['test-kind', 2],
				['test-kind', 2],
			]);
		});

		it('records no claims when a claim round claims nothing', async () => {
			await startAndPoll();

			expect(txRunner.run).toHaveBeenCalledTimes(1);
			expect(metrics.recordClaims).not.toHaveBeenCalled();
			expect(heldGauge()).toEqual([['test-kind', 0]]);
		});

		it('sets the held gauge on a round with nothing claimable', async () => {
			leases.hasClaimableWithoutLocking.mockReset();
			leases.hasClaimableWithoutLocking.mockResolvedValue(false);

			await startAndPoll();

			expect(txRunner.run).not.toHaveBeenCalled();
			expect(heldGauge()).toEqual([['test-kind', 0]]);
		});

		it('lowers the held gauge when a holder returns and its lease is released', async () => {
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a')]);
			hold.mockResolvedValue();

			await startAndPoll();

			expect(heldGauge()).toEqual([
				['test-kind', 1],
				['test-kind', 0],
			]);
		});

		it('lowers the held gauge to zero on a session loss and not again when the aborted holders return', async () => {
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a'), row('b')]);
			hold.mockImplementation(async (lease) => {
				await untilAborted(lease);
				await holdersFinished;
			});
			await startAndPoll();

			claimer.onSessionLost('session-1');

			expect(heldGauge().at(-1)).toEqual(['test-kind', 0]);
			expect(leases.releaseIfStillHeld).not.toHaveBeenCalled();

			finishHolders();
			await vi.advanceTimersByTimeAsync(0);

			expect(leases.releaseIfStillHeld).toHaveBeenCalledTimes(2);
			expect(heldGauge()).toEqual([
				['test-kind', 2],
				['test-kind', 2],
				['test-kind', 1],
				['test-kind', 0],
			]);
		});

		it('lowers the held gauge when ready finds the lease gone', async () => {
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a')]);
			leases.markReadyIfStillHeld.mockResolvedValue(false);
			hold.mockImplementation(async (lease) => {
				await lease.ready().catch(() => {});
				await holdersFinished;
			});

			await startAndPoll();

			expect(heldGauge()).toEqual([
				['test-kind', 1],
				['test-kind', 0],
			]);

			finishHolders();
			await vi.advanceTimersByTimeAsync(0);

			expect(heldGauge()).toHaveLength(2);
		});

		it('does not lower the held gauge again when ready runs after the holder returned', async () => {
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a')]);
			leases.markReadyIfStillHeld.mockResolvedValue(false);
			hold.mockResolvedValue();
			await startAndPoll();
			const [lease] = heldLeases();

			await expect(lease.ready()).rejects.toThrow();

			expect(heldGauge()).toEqual([
				['test-kind', 1],
				['test-kind', 0],
			]);
		});

		describe('ready timing', () => {
			const READY_AFTER_MS = 1500;

			const readyAfterDelay = (times = 1) =>
				hold.mockImplementation(async (lease) => {
					await new Promise((resolve) => setTimeout(resolve, READY_AFTER_MS));
					for (let i = 0; i < times; i++) await lease.ready();
					await untilAborted(lease);
				});

			it('observes the time from claim to ready once', async () => {
				leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a')]);
				leases.markReadyIfStillHeld.mockResolvedValue(true);
				readyAfterDelay(2);

				await startAndPoll();
				await vi.advanceTimersByTimeAsync(READY_AFTER_MS);

				expect(metrics.recordClaimToReady.mock.calls).toEqual([['test-kind', 1.5]]);
			});

			it('observes no time when markReadyIfStillHeld fails', async () => {
				leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a')]);
				leases.markReadyIfStillHeld.mockResolvedValue(false);
				hold.mockImplementation(async (lease) => {
					await new Promise((resolve) => setTimeout(resolve, READY_AFTER_MS));
					await lease.ready().catch(() => {});
				});

				await startAndPoll();
				await vi.advanceTimersByTimeAsync(READY_AFTER_MS);

				expect(metrics.recordClaimToReady).not.toHaveBeenCalled();
				expect(metrics.recordHandover).not.toHaveBeenCalled();
			});

			it('observes the hand-over time from the revoke in database time plus claim to ready', async () => {
				leases.lockAndFetchClaimable.mockResolvedValueOnce([
					row('a', 0, new Date('2027-01-01T00:00:04.000Z')),
				]);
				leases.markReadyIfStillHeld.mockResolvedValue(true);
				readyAfterDelay(2);

				await startAndPoll();
				await vi.advanceTimersByTimeAsync(READY_AFTER_MS);

				expect(metrics.recordHandover.mock.calls).toEqual([['test-kind', 7.5]]);
			});

			it('includes the claim transaction after the lock read in the hand-over time', async () => {
				leases.lockAndFetchClaimable.mockResolvedValueOnce([
					row('a', 0, new Date('2027-01-01T00:00:04.000Z')),
				]);
				leases.assignToSession.mockImplementationOnce(
					async () => await new Promise((resolve) => setTimeout(resolve, 500)),
				);
				leases.markReadyIfStillHeld.mockResolvedValue(true);
				readyAfterDelay();

				await startAndPoll();
				await vi.advanceTimersByTimeAsync(500 + READY_AFTER_MS);

				expect(metrics.recordClaimToReady.mock.calls).toEqual([['test-kind', 1.5]]);
				expect(metrics.recordHandover.mock.calls).toEqual([['test-kind', 8]]);
			});

			it('observes no hand-over time for a lease that was not revoked', async () => {
				leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a')]);
				leases.markReadyIfStillHeld.mockResolvedValue(true);
				readyAfterDelay();

				await startAndPoll();
				await vi.advanceTimersByTimeAsync(READY_AFTER_MS);

				expect(metrics.recordClaimToReady).toHaveBeenCalledTimes(1);
				expect(metrics.recordHandover).not.toHaveBeenCalled();
			});
		});

		describe('ready gauge', () => {
			const readyGauge = () => metrics.setLeasesReady.mock.calls;

			it('sets the ready gauge on each round', async () => {
				leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a'), row('b')]);

				await startAndPoll();

				expect(readyGauge()).toEqual([
					['test-kind', 0],
					['test-kind', 0],
				]);
			});

			it('raises the ready gauge when ready succeeds', async () => {
				leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a'), row('b')]);
				leases.markReadyIfStillHeld.mockResolvedValue(true);
				hold.mockImplementation(async (lease) => {
					await lease.ready();
					await untilAborted(lease);
				});

				await startAndPoll();

				expect(readyGauge()).toEqual([
					['test-kind', 0],
					['test-kind', 1],
					['test-kind', 2],
					['test-kind', 2],
				]);
			});

			it('does not raise the ready gauge when markReadyIfStillHeld fails', async () => {
				leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a')]);
				leases.markReadyIfStillHeld.mockResolvedValue(false);
				hold.mockImplementation(async (lease) => {
					await lease.ready().catch(() => {});
					await holdersFinished;
				});

				await startAndPoll();
				finishHolders();
				await vi.advanceTimersByTimeAsync(0);

				expect(readyGauge()).toEqual([['test-kind', 0]]);
			});

			it('does not raise the ready gauge when the lease is aborted while markReadyIfStillHeld is pending', async () => {
				leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a')]);
				let resolveMarkReady: (marked: boolean) => void = () => {};
				leases.markReadyIfStillHeld.mockReturnValue(
					new Promise<boolean>((resolve) => {
						resolveMarkReady = resolve;
					}),
				);
				hold.mockImplementation(async (lease) => {
					await lease.ready().catch(() => {});
				});
				await startAndPoll();

				claimer.onSessionLost('session-1');
				resolveMarkReady(true);
				await vi.advanceTimersByTimeAsync(0);

				expect(readyGauge()).toEqual([['test-kind', 0]]);
			});

			it('lowers the ready gauge when the holder of a ready lease returns', async () => {
				leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a')]);
				leases.markReadyIfStillHeld.mockResolvedValue(true);
				hold.mockImplementation(async (lease) => {
					await lease.ready();
				});

				await startAndPoll();

				expect(readyGauge()).toEqual([
					['test-kind', 0],
					['test-kind', 1],
					['test-kind', 0],
				]);
			});

			it('lowers the ready gauge once when a ready lease is aborted and not again when its holder returns', async () => {
				leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a')]);
				leases.markReadyIfStillHeld.mockResolvedValue(true);
				hold.mockImplementation(async (lease) => {
					await lease.ready();
					await untilAborted(lease);
					await holdersFinished;
				});
				await startAndPoll();

				claimer.onSessionLost('session-1');
				finishHolders();
				await vi.advanceTimersByTimeAsync(0);

				expect(leases.releaseIfStillHeld).toHaveBeenCalledTimes(1);
				expect(readyGauge()).toEqual([
					['test-kind', 0],
					['test-kind', 1],
					['test-kind', 0],
				]);
			});

			it('does not lower the ready gauge when a lease that never became ready ends', async () => {
				leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a'), row('b')]);
				leases.markReadyIfStillHeld.mockResolvedValue(true);
				hold.mockImplementation(async (lease) => {
					if (lease.key.workflowId === 'a') await lease.ready();
					await untilAborted(lease);
				});
				await startAndPoll();
				const writesBefore = readyGauge().length;

				claimer.onSessionLost('session-1');

				expect(readyGauge().slice(writesBefore)).toEqual([['test-kind', 0]]);
			});
		});
	});

	describe('fence checks counter', () => {
		const heldLease = async (fenceBound: FenceBound = { type: 'none' }) => {
			leases.hasClaimableWithoutLocking.mockResolvedValueOnce(true);
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a')]);
			leases.limitFencedTransaction.mockResolvedValue();
			leases.lockAndCheckStillHeld.mockResolvedValue(true);
			await claimer.stop();
			claimer = build({ fenceBound });
			await startAndPoll();
			const [lease] = heldLeases();
			return lease;
		};

		it('counts a check that finds the lease held as held', async () => {
			const lease = await heldLease();

			await expect(lease.isHeld(txCtx)).resolves.toBe(true);

			expect(metrics.recordFenceCheck).toHaveBeenCalledExactlyOnceWith('test-kind', 'held');
		});

		it.each<{ path: string; fenceBound: FenceBound; arrange: () => void }>([
			{
				path: 'the lease is aborted',
				fenceBound: { type: 'none' },
				arrange: () => claimer.onSessionLost('session-1'),
			},
			{
				path: 'the session has no time left',
				fenceBound: { type: 'session-remaining' },
				arrange: () => (session.remainingMs = 0),
			},
			{
				path: 'the row is no longer held',
				fenceBound: { type: 'none' },
				arrange: () => leases.lockAndCheckStillHeld.mockResolvedValue(false),
			},
		])('counts a check as refused when $path', async ({ fenceBound, arrange }) => {
			const lease = await heldLease(fenceBound);
			arrange();

			await expect(lease.isHeld(txCtx)).resolves.toBe(false);

			expect(metrics.recordFenceCheck).toHaveBeenCalledExactlyOnceWith('test-kind', 'refused');
		});

		it('counts a check that fails in the database as refused and rethrows', async () => {
			const lease = await heldLease();
			leases.lockAndCheckStillHeld.mockRejectedValue(
				new Error('canceling statement due to statement timeout'),
			);

			await expect(lease.isHeld(txCtx)).rejects.toThrow('statement timeout');

			expect(metrics.recordFenceCheck).toHaveBeenCalledExactlyOnceWith('test-kind', 'refused');
		});

		it('counts nothing when the check throws without a transaction', async () => {
			const lease = await heldLease();

			await expect(lease.isHeld({})).rejects.toThrow();

			expect(metrics.recordFenceCheck).not.toHaveBeenCalled();
		});
	});

	describe('parked counter', () => {
		const claim = async (failedStartAttemptsBefore: number) => {
			leases.hasClaimableWithoutLocking.mockResolvedValueOnce(true);
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a', failedStartAttemptsBefore)]);
			await startAndPoll();
		};

		it('counts a start failure on the last start attempt of the kind', async () => {
			hold.mockRejectedValue(new Error('arming failed'));

			await claim(4);

			expect(metrics.recordParked).toHaveBeenCalledExactlyOnceWith('test-kind');
		});

		it('counts a start timeout on the last start attempt of the kind', async () => {
			hold.mockImplementation(async (lease) => {
				(lease as HeldLease).abort('start-timeout');
			});

			await claim(4);

			expect(metrics.recordParked).toHaveBeenCalledExactlyOnceWith('test-kind');
		});

		it('counts a start failure on the last start attempt when the release fails', async () => {
			hold.mockRejectedValue(new Error('arming failed'));
			leases.releaseIfStillHeld.mockRejectedValue(new Error('database unavailable'));

			await claim(4);

			expect(metrics.recordParked).toHaveBeenCalledExactlyOnceWith('test-kind');
		});

		it('counts nothing for a start failure below the limit', async () => {
			hold.mockRejectedValue(new Error('arming failed'));

			await claim(3);

			expect(leases.releaseIfStillHeld).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({ type: 'start-failed' }),
				CHECK_TIMEOUT_MS,
				{},
			);
			expect(metrics.recordParked).not.toHaveBeenCalled();
		});

		it('counts nothing when the last start attempt is given back', async () => {
			await claim(4);

			claimer.onSessionLost('session-1');
			await vi.advanceTimersByTimeAsync(0);

			expect(leases.releaseIfStillHeld).toHaveBeenCalledWith(
				expect.anything(),
				{ type: 'start-given-back' },
				CHECK_TIMEOUT_MS,
				{},
			);
			expect(metrics.recordParked).not.toHaveBeenCalled();
		});

		it('counts nothing for a kind without a start attempt limit', async () => {
			claimer = build({ maxFailedStarts: null });
			hold.mockRejectedValue(new Error('arming failed'));

			await claim(4);

			expect(leases.releaseIfStillHeld).toHaveBeenCalledTimes(1);
			expect(metrics.recordParked).not.toHaveBeenCalled();
		});
	});
});
