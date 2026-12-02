import type { Logger } from '@n8n/backend-common';
import type {
	LeaseKindRepository,
	LeaseRepository,
	LeaseSessionRepository,
	OperationContext,
	TransactionRunner,
} from '@n8n/db';
import type { Lease, LeaseMetrics } from '@n8n/leases';
import { mock } from 'vitest-mock-extended';

import type { LeaseTransaction } from '../durable-lease.service';
import type { FenceBound } from '../fence-bound';
import { LeaseClaimer } from '../lease-claimer';
import type { SessionClock } from '../lease-session-manager';

describe('LeaseClaimer', () => {
	const POLL_MS = 2000;
	const JITTER_RATIO = 0.25;
	const BATCH = 2;
	const txCtx = { trx: 'transaction' } as unknown as OperationContext;

	let leases: ReturnType<typeof mock<LeaseRepository>>;
	let kinds: ReturnType<typeof mock<LeaseKindRepository>>;
	let sessions: ReturnType<typeof mock<LeaseSessionRepository>>;
	let logger: ReturnType<typeof mock<Logger>>;
	let metrics: ReturnType<typeof mock<LeaseMetrics>>;
	let session: { currentSessionId: string | undefined; remainingMs: number | undefined };
	let txRunner: { run: ReturnType<typeof vi.fn> };
	let hold: ReturnType<typeof vi.fn<(lease: Lease<LeaseTransaction>) => Promise<void>>>;
	let claimer: LeaseClaimer;

	const clock: SessionClock = { monotonicMs: () => 0, wallMs: () => 1_800_000_000_000 };

	const untilAborted = async (lease: Lease<LeaseTransaction>) =>
		await new Promise<void>((resolve) =>
			lease.signal.addEventListener('abort', () => resolve(), { once: true }),
		);

	const row = (key: string, failedStartAttempts = 0) => ({
		key,
		data: { name: key },
		failedStartAttempts,
	});

	const heldLeases = () => hold.mock.calls.map(([lease]) => lease);

	const build = ({
		fenceBound = { type: 'none' },
		claimPollJitterRatio = JITTER_RATIO,
		maxFailedStarts = 5,
	}: {
		fenceBound?: FenceBound;
		claimPollJitterRatio?: number;
		maxFailedStarts?: number | null;
	} = {}) =>
		new LeaseClaimer({
			kind: 'test-kind',
			maxFailedStarts,
			config: {
				claimPollMs: POLL_MS,
				claimPollJitterRatio,
				claimBatch: BATCH,
				backoffBaseSeconds: 5,
				backoffMaxSeconds: 300,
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
					{ key: 'a', fencingToken: 11, failedStartAttempts: 1, backoffSeconds: 5 },
					{ key: 'b', fencingToken: 12, failedStartAttempts: 3, backoffSeconds: 20 },
				],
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
			expect(heldLeases().map((lease) => lease.key)).toEqual(['a', 'b', 'c']);
		});

		it('waits for the next poll when the batch is not full', async () => {
			leases.hasClaimableWithoutLocking.mockReset();
			leases.hasClaimableWithoutLocking.mockResolvedValueOnce(true).mockResolvedValueOnce(true);
			leases.hasClaimableWithoutLocking.mockResolvedValue(false);
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('a')]);
			leases.lockAndFetchClaimable.mockResolvedValueOnce([row('b')]);

			await startAndPoll('session-1', POLL_MS);

			expect(leases.lockAndFetchClaimable).toHaveBeenCalledTimes(1);
			expect(heldLeases().map((lease) => lease.key)).toEqual(['a']);

			await vi.advanceTimersByTimeAsync(POLL_MS);

			expect(heldLeases().map((lease) => lease.key)).toEqual(['a', 'b']);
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
				key: 'a',
				fencingToken: 11,
				data: { name: 'a' },
			});
			expect(second).toMatchObject({ kind: 'test-kind', key: 'b', fencingToken: 12 });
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

		const expectReleased = () =>
			expect(leases.releaseIfStillHeld).toHaveBeenCalledWith(
				expect.objectContaining({
					leaseKind: 'test-kind',
					key: 'a',
					leaseSessionId: 'session-1',
					fencingToken: 11,
				}),
				{},
			);

		it.each([
			{ ending: 'returns', holder: async () => {} },
			{
				ending: 'throws',
				holder: async () => {
					throw new Error('arming failed');
				},
			},
		])('releases the lease with its fence when the holder $ending', async ({ holder }) => {
			hold.mockImplementation(holder);

			await startAndPoll();

			expectReleased();
			expect(leases.releaseIfStillHeld).toHaveBeenCalledTimes(1);
		});

		it('logs a warning when the holder throws', async () => {
			hold.mockRejectedValue(new Error('arming failed'));

			await startAndPoll();

			expect(logger.warn).toHaveBeenCalledWith(
				'Lease holder failed',
				expect.objectContaining({ kind: 'test-kind', key: 'a' }),
			);
		});

		it('releases the lease with its fence only after the lease is aborted when the holder waits', async () => {
			await startAndPoll();
			expect(leases.releaseIfStillHeld).not.toHaveBeenCalled();

			await claimer.stop();

			expect(heldLeases()[0].signal.aborted).toBe(true);
			expectReleased();
		});

		it('keeps polling and drops the lease when its release fails', async () => {
			hold.mockResolvedValue();
			leases.releaseIfStillHeld.mockRejectedValue(new Error('database unavailable'));

			await startAndPoll();
			await vi.advanceTimersByTimeAsync(POLL_MS);
			await claimer.stop();

			expect(leases.releaseIfStillHeld).toHaveBeenCalledTimes(1);
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to release lease',
				expect.objectContaining({ kind: 'test-kind', key: 'a' }),
			);
			expect(leases.hasClaimableWithoutLocking).toHaveBeenCalledTimes(2);
			expect(heldLeases()[0].signal.aborted).toBe(false);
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
					if (lease.key === 'a') await lease.ready();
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
});
