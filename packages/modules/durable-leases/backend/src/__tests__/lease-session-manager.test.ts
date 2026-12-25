import type { Logger } from '@n8n/backend-common';
import type { LeaseKindRepository, LeaseSessionRepository, NewLeaseSession } from '@n8n/db';
import { OperationalError } from '@n8n/errors';
import type { LeaseMetrics } from '@n8n/leases';
import { mock } from 'vitest-mock-extended';

import type { SessionClock } from '../lease-session-manager';
import { LeaseSessionManager } from '../lease-session-manager';

describe('LeaseSessionManager', () => {
	const START_WALL_MS = 1_800_000_000_000;
	const LEASE_SECONDS = 20;
	const RENEW_SECONDS = 5;
	const MARGIN_SECONDS = 5;
	const DEADLINE_MS = (LEASE_SECONDS - MARGIN_SECONDS) * 1000;

	let now: { mono: number; wall: number };
	let clock: SessionClock;
	let kinds: ReturnType<typeof mock<LeaseKindRepository>>;
	let sessions: ReturnType<typeof mock<LeaseSessionRepository>>;
	let session: LeaseSessionManager;
	let logger: ReturnType<typeof mock<Logger>>;
	let metrics: ReturnType<typeof mock<LeaseMetrics>>;

	const insertedSessions = () =>
		sessions.insertSession.mock.calls.map(([inserted]: [NewLeaseSession, unknown]) => inserted);

	const setClock = (elapsedMs: number) => {
		now = { mono: elapsedMs, wall: START_WALL_MS + elapsedMs };
	};

	const nextBeat = async () => await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000 * 1.1);

	const expectHeld = async (id: string) => {
		sessions.renewLive.mockClear();
		await nextBeat();
		expect(sessions.renewLive).toHaveBeenCalledWith(id, LEASE_SECONDS, expect.anything());
		expect(sessions.deleteSession).not.toHaveBeenCalledWith(id, expect.anything());
	};

	const expectLost = async (id: string) => {
		expect(sessions.deleteSession).toHaveBeenCalledWith(id, expect.anything());
		sessions.renewLive.mockClear();
		const insertsBefore = sessions.insertSession.mock.calls.length;
		await nextBeat();
		expect(sessions.renewLive).not.toHaveBeenCalledWith(id, expect.anything(), expect.anything());
		expect(sessions.insertSession.mock.calls.length).toBeGreaterThan(insertsBefore);
		const [replacement] = sessions.insertSession.mock.calls.at(-1)!;
		expect(replacement.id).not.toBe(id);
	};

	beforeEach(() => {
		vi.useFakeTimers();
		now = { mono: 0, wall: START_WALL_MS };
		clock = { monotonicMs: () => now.mono, wallMs: () => now.wall };
		kinds = mock<LeaseKindRepository>();
		kinds.insertIfMissing.mockResolvedValue();
		sessions = mock<LeaseSessionRepository>();
		sessions.insertSession.mockResolvedValue();
		sessions.renewLive.mockResolvedValue(true);
		sessions.deleteSession.mockResolvedValue();
		logger = mock<Logger>();
		metrics = mock<LeaseMetrics>({ recording: true });
		sessions.countUnexpired.mockResolvedValue(3);
		session = build();
	});

	const build = () =>
		new LeaseSessionManager({
			kind: 'test-kind',
			leaseSeconds: LEASE_SECONDS,
			renewSeconds: RENEW_SECONDS,
			renewJitterRatio: 0.1,
			marginSeconds: MARGIN_SECONDS,
			hostId: 'host-1',
			bootId: 'boot-1',
			kinds,
			sessions,
			clock,
			logger,
			metrics,
		});

	afterEach(async () => {
		const stopping = session.stop().catch(() => {});
		await vi.advanceTimersByTimeAsync(LEASE_SECONDS * 1000);
		await stopping;
		vi.restoreAllMocks();
		vi.clearAllTimers();
		vi.useRealTimers();
	});

	it('loses the session and deletes its row when the monotonic clock passes the deadline', async () => {
		await session.start();
		const [first] = insertedSessions();

		now.mono += DEADLINE_MS + 1;
		await vi.advanceTimersByTimeAsync(100);

		await expectLost(first.id);
	});

	it('loses the session and deletes its row when the wall clock passes the deadline', async () => {
		await session.start();
		const [first] = insertedSessions();

		now.wall += DEADLINE_MS + 1;
		await vi.advanceTimersByTimeAsync(100);

		await expectLost(first.id);
	});

	it('inserts a session with a new id on the next beat after a loss', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		sessions.renewLive.mockResolvedValueOnce(false);
		await session.start();

		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);
		const [first] = insertedSessions();
		expect(sessions.deleteSession).toHaveBeenCalledWith(first.id, expect.anything());

		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);

		const [, second] = insertedSessions();
		expect(sessions.insertSession).toHaveBeenCalledTimes(2);
		expect(second.id).not.toBe(first.id);
		await expectHeld(second.id);
	});

	it.each([
		{ random: 0, delayMs: RENEW_SECONDS * 1000 * 0.9 },
		{ random: 1, delayMs: RENEW_SECONDS * 1000 * 1.1 },
	])(
		'renews once per beat after $delayMs ms when the jitter source returns $random',
		async ({ random, delayMs }) => {
			vi.spyOn(Math, 'random').mockReturnValue(random);
			await session.start();
			const [first] = insertedSessions();

			await vi.advanceTimersByTimeAsync(delayMs - 1);
			expect(sessions.renewLive).not.toHaveBeenCalled();

			await vi.advanceTimersByTimeAsync(1);
			expect(sessions.renewLive).toHaveBeenCalledTimes(1);
			expect(sessions.renewLive).toHaveBeenCalledWith(first.id, LEASE_SECONDS, expect.anything());

			await vi.advanceTimersByTimeAsync(delayMs);
			expect(sessions.renewLive).toHaveBeenCalledTimes(2);
		},
	);

	it('loses the session and deletes its row when a renewal finds it expired', async () => {
		sessions.renewLive.mockResolvedValue(false);
		await session.start();
		const [first] = insertedSessions();

		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000 * 1.1);

		await expectLost(first.id);
	});

	it('keeps the session and renews again when a renewal fails with a database error', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		sessions.renewLive.mockRejectedValueOnce(new Error('database unavailable'));
		await session.start();
		const [first] = insertedSessions();

		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);
		expect(sessions.deleteSession).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);
		expect(sessions.renewLive).toHaveBeenCalledTimes(2);
		expect(sessions.renewLive).toHaveBeenLastCalledWith(first.id, LEASE_SECONDS, expect.anything());
		expect(sessions.deleteSession).not.toHaveBeenCalled();
	});

	it('moves the deadline forward when a renewal succeeds', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		await session.start();
		const [first] = insertedSessions();

		now.mono = 10_000;
		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);
		expect(sessions.renewLive).toHaveBeenCalledTimes(1);

		now.mono = DEADLINE_MS + 1_000;
		await vi.advanceTimersByTimeAsync(100);

		await expectHeld(first.id);
	});

	it('measures the deadline of a new session from the clock before the insert was sent', async () => {
		sessions.insertSession.mockImplementationOnce(async () => {
			setClock(4_000);
		});
		await session.start();
		const [first] = insertedSessions();

		setClock(DEADLINE_MS + 1);
		await vi.advanceTimersByTimeAsync(100);

		await expectLost(first.id);
	});

	it('measures a renewed deadline from the clock before the renewal was sent', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		sessions.renewLive.mockImplementationOnce(async () => {
			setClock(14_000);
			return true;
		});
		await session.start();
		const [first] = insertedSessions();

		setClock(10_000);
		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);
		expect(sessions.renewLive).toHaveBeenCalledTimes(1);
		expect(sessions.deleteSession).not.toHaveBeenCalled();

		setClock(10_000 + DEADLINE_MS + 1);
		await vi.advanceTimersByTimeAsync(100);

		await expectLost(first.id);
	});

	it('deletes the row of an insert that finishes during stop', async () => {
		let finishInsert: () => void = () => {};
		sessions.insertSession.mockImplementationOnce(
			async () =>
				await new Promise<void>((resolve) => {
					finishInsert = resolve;
				}),
		);
		const starting = session.start();
		await vi.advanceTimersByTimeAsync(0);

		const stopping = session.stop();
		finishInsert();
		await Promise.all([starting, stopping]);

		const [first] = insertedSessions();
		expect(sessions.deleteSession).toHaveBeenCalledWith(first.id, expect.anything());
	});

	it('keeps a newer session when a renewal of a lost session finds it expired', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		let finishRenewal: (renewed: boolean) => void = () => {};
		sessions.renewLive.mockImplementationOnce(
			async () =>
				await new Promise<boolean>((resolve) => {
					finishRenewal = resolve;
				}),
		);
		await session.start();
		const [first] = insertedSessions();
		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);
		now.mono += DEADLINE_MS + 1;
		await vi.advanceTimersByTimeAsync(100);
		expect(sessions.deleteSession).toHaveBeenCalledWith(first.id, expect.anything());
		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);
		const [, second] = insertedSessions();

		finishRenewal(false);
		await vi.advanceTimersByTimeAsync(0);

		await expectHeld(second.id);
	});

	it('deletes the old row and keeps the newer session when a renewal of a lost session succeeds', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		let finishRenewal: (renewed: boolean) => void = () => {};
		sessions.renewLive.mockImplementationOnce(
			async () =>
				await new Promise<boolean>((resolve) => {
					finishRenewal = resolve;
				}),
		);
		await session.start();
		const [first] = insertedSessions();
		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);
		now.mono += DEADLINE_MS + 1;
		await vi.advanceTimersByTimeAsync(100);
		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);
		const [, second] = insertedSessions();
		sessions.deleteSession.mockClear();

		finishRenewal(true);
		await vi.advanceTimersByTimeAsync(0);

		expect(sessions.deleteSession).toHaveBeenCalledTimes(1);
		expect(sessions.deleteSession).toHaveBeenCalledWith(first.id, expect.anything());
		await expectHeld(second.id);
	});

	it('inserts a new session on the next beat and stops when a renewal never finishes', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		sessions.renewLive.mockImplementation(async () => await new Promise<boolean>(() => {}));
		await session.start();
		const [first] = insertedSessions();
		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);
		expect(sessions.renewLive).toHaveBeenCalledTimes(1);

		now.mono += DEADLINE_MS + 1;
		await vi.advanceTimersByTimeAsync(100);
		expect(sessions.deleteSession).toHaveBeenCalledWith(first.id, expect.anything());

		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);

		const [, second] = insertedSessions();
		expect(second.id).not.toBe(first.id);
		await expectHeld(second.id);
		await expect(session.stop()).resolves.toBeUndefined();
	});

	it('renews a newer session while a renewal of a lost session never finishes', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		sessions.renewLive.mockImplementationOnce(async () => await new Promise<boolean>(() => {}));
		await session.start();
		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);
		now.mono += DEADLINE_MS + 1;
		await vi.advanceTimersByTimeAsync(100);
		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);
		const [, second] = insertedSessions();

		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);

		expect(sessions.renewLive).toHaveBeenLastCalledWith(
			second.id,
			LEASE_SECONDS,
			expect.anything(),
		);
		expect(sessions.deleteSession).not.toHaveBeenCalledWith(second.id, expect.anything());
	});

	it('deletes no row when a renewal of a lost session succeeds after stop', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		let finishRenewal: (renewed: boolean) => void = () => {};
		sessions.renewLive.mockImplementationOnce(
			async () =>
				await new Promise<boolean>((resolve) => {
					finishRenewal = resolve;
				}),
		);
		await session.start();
		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);
		now.mono += DEADLINE_MS + 1;
		await vi.advanceTimersByTimeAsync(100);
		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);
		const [, second] = insertedSessions();
		await session.stop();
		expect(sessions.deleteSession).toHaveBeenCalledWith(second.id, expect.anything());
		sessions.deleteSession.mockClear();

		finishRenewal(true);
		await vi.advanceTimersByTimeAsync(0);

		expect(sessions.deleteSession).not.toHaveBeenCalled();
	});

	it('stops after the lease length when an insert never finishes', async () => {
		sessions.insertSession.mockImplementationOnce(async () => await new Promise<void>(() => {}));
		void session.start().catch(() => {});
		await vi.advanceTimersByTimeAsync(0);
		let stopped = false;
		void session.stop().then(() => {
			stopped = true;
		});

		await vi.advanceTimersByTimeAsync(LEASE_SECONDS * 1000 - 1);
		expect(stopped).toBe(false);
		await vi.advanceTimersByTimeAsync(1);

		expect(stopped).toBe(true);
	});

	it('deletes the row of an insert that finishes after stop stopped waiting', async () => {
		let finishInsert: () => void = () => {};
		sessions.insertSession.mockImplementationOnce(
			async () =>
				await new Promise<void>((resolve) => {
					finishInsert = resolve;
				}),
		);
		const starting = session.start();
		await vi.advanceTimersByTimeAsync(0);
		const stopping = session.stop();
		await vi.advanceTimersByTimeAsync(LEASE_SECONDS * 1000);
		await stopping;

		finishInsert();
		await starting;
		await vi.advanceTimersByTimeAsync(0);

		const [first] = insertedSessions();
		expect(sessions.deleteSession).toHaveBeenCalledWith(first.id, expect.anything());
	});

	it('inserts a new session on a later beat when an insert never finishes', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		sessions.insertSession.mockImplementationOnce(async () => await new Promise<void>(() => {}));
		void session.start().catch(() => {});
		await vi.advanceTimersByTimeAsync(0);

		now.mono += LEASE_SECONDS * 1000;
		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);

		const [first, second] = insertedSessions();
		expect(second.id).not.toBe(first.id);
		await expectHeld(second.id);
	});

	it('keeps the insert of a beat one millisecond before the lease length passes', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		sessions.insertSession.mockImplementationOnce(async () => await new Promise<void>(() => {}));
		void session.start().catch(() => {});
		await vi.advanceTimersByTimeAsync(0);

		now.mono += LEASE_SECONDS * 1000 - 1;
		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);

		expect(sessions.insertSession).toHaveBeenCalledTimes(1);
		expect(logger.warn).not.toHaveBeenCalledWith(
			'Abandoned a lease session insert that did not finish',
			expect.anything(),
		);
	});

	it('logs no failed start once a newer session holds after beats waited on a hung insert', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		sessions.insertSession.mockImplementationOnce(async () => await new Promise<void>(() => {}));
		void session.start().catch(() => {});
		for (let beat = 0; beat < LEASE_SECONDS / RENEW_SECONDS; beat++) {
			now.mono += RENEW_SECONDS * 1000;
			await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);
		}
		const [, second] = insertedSessions();
		logger.warn.mockClear();

		await vi.advanceTimersByTimeAsync(LEASE_SECONDS * 1000);

		expect(logger.warn).not.toHaveBeenCalledWith(
			'Failed to start lease session',
			expect.anything(),
		);
		await expectHeld(second.id);
	});

	it('logs no failed start and leaves no timers after stop while beats wait on a hung insert', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		sessions.insertSession.mockImplementationOnce(async () => await new Promise<void>(() => {}));
		void session.start().catch(() => {});
		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000 * 2);

		const stopping = session.stop();
		await vi.advanceTimersByTimeAsync(LEASE_SECONDS * 1000);
		await stopping;

		expect(vi.getTimerCount()).toBe(0);
		await vi.advanceTimersByTimeAsync(LEASE_SECONDS * 1000);
		expect(logger.warn).not.toHaveBeenCalledWith(
			'Failed to start lease session',
			expect.anything(),
		);
	});

	it('deletes the row of an abandoned insert that finishes later', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		let finishInsert: () => void = () => {};
		sessions.insertSession.mockImplementationOnce(
			async () =>
				await new Promise<void>((resolve) => {
					finishInsert = resolve;
				}),
		);
		void session.start().catch(() => {});
		await vi.advanceTimersByTimeAsync(0);
		now.mono += LEASE_SECONDS * 1000;
		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);
		const [first, second] = insertedSessions();

		finishInsert();
		await vi.advanceTimersByTimeAsync(0);

		expect(sessions.deleteSession).toHaveBeenCalledWith(first.id, expect.anything());
		await expectHeld(second.id);
	});

	it('deletes the current row before stop waits for an abandoned insert, then deletes its row', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		let finishInsert: () => void = () => {};
		sessions.insertSession.mockImplementationOnce(
			async () =>
				await new Promise<void>((resolve) => {
					finishInsert = resolve;
				}),
		);
		void session.start().catch(() => {});
		await vi.advanceTimersByTimeAsync(0);
		now.mono += LEASE_SECONDS * 1000;
		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);
		const [first, second] = insertedSessions();
		let stopped = false;

		const stopping = session.stop().then(() => {
			stopped = true;
		});
		await vi.advanceTimersByTimeAsync(0);
		expect(stopped).toBe(false);
		expect(sessions.deleteSession).toHaveBeenCalledWith(second.id, expect.anything());
		expect(sessions.deleteSession).not.toHaveBeenCalledWith(first.id, expect.anything());

		finishInsert();
		await stopping;

		expect(sessions.deleteSession).toHaveBeenCalledWith(first.id, expect.anything());
	});

	it('resolves a second stop only after the first has deleted the row', async () => {
		await session.start();
		let finishDelete: () => void = () => {};
		sessions.deleteSession.mockImplementationOnce(
			async () =>
				await new Promise<void>((resolve) => {
					finishDelete = resolve;
				}),
		);
		void session.stop();
		let secondStopped = false;
		void session.stop().then(() => {
			secondStopped = true;
		});

		await vi.advanceTimersByTimeAsync(0);
		expect(secondStopped).toBe(false);
		finishDelete();
		await vi.advanceTimersByTimeAsync(0);

		expect(secondStopped).toBe(true);
	});

	it('resolves stop only after the delete of its session row finishes', async () => {
		await session.start();
		let finishDelete: () => void = () => {};
		sessions.deleteSession.mockImplementationOnce(
			async () =>
				await new Promise<void>((resolve) => {
					finishDelete = resolve;
				}),
		);
		let stopped = false;
		const stopping = session.stop().then(() => {
			stopped = true;
		});

		await vi.advanceTimersByTimeAsync(0);
		expect(sessions.deleteSession).toHaveBeenCalled();
		expect(stopped).toBe(false);

		finishDelete();
		await stopping;
		expect(stopped).toBe(true);
	});

	describe('with a delete of its session row that never finishes', () => {
		let finishDelete: () => void = () => {};

		afterEach(() => {
			finishDelete();
		});

		it('stops after the lease length', async () => {
			await session.start();
			sessions.deleteSession.mockImplementationOnce(
				async () =>
					await new Promise<void>((resolve) => {
						finishDelete = resolve;
					}),
			);
			let stopped = false;
			const stopping = session.stop().then(() => {
				stopped = true;
			});

			await vi.advanceTimersByTimeAsync(LEASE_SECONDS * 1000 - 1);
			expect(stopped).toBe(false);
			await vi.advanceTimersByTimeAsync(1);

			expect(stopped).toBe(true);
			await stopping;
		});
	});

	it('arms no timers and inserts no session when started after stop', async () => {
		await session.stop();

		await session.start();

		expect(vi.getTimerCount()).toBe(0);
		expect(sessions.insertSession).not.toHaveBeenCalled();
	});

	it('runs one beat when started twice', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		await session.start();
		await session.start();

		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);

		expect(sessions.insertSession).toHaveBeenCalledTimes(1);
		expect(sessions.renewLive).toHaveBeenCalledTimes(1);
	});

	it('clears its timers and deletes its session row when stopped', async () => {
		await session.start();
		const [first] = insertedSessions();

		await session.stop();

		expect(vi.getTimerCount()).toBe(0);
		expect(sessions.deleteSession).toHaveBeenCalledWith(first.id, expect.anything());
	});

	it('waits for the delete of a lost session row when stopped', async () => {
		let finishDelete: () => void = () => {};
		sessions.deleteSession.mockImplementationOnce(
			async () =>
				await new Promise<void>((resolve) => {
					finishDelete = resolve;
				}),
		);
		await session.start();
		now.mono += DEADLINE_MS + 1;
		await vi.advanceTimersByTimeAsync(100);
		expect(sessions.deleteSession).toHaveBeenCalled();

		let stopped = false;
		const stopping = session.stop().then(() => {
			stopped = true;
		});
		await vi.advanceTimersByTimeAsync(0);
		expect(stopped).toBe(false);

		finishDelete();
		await stopping;
		expect(stopped).toBe(true);
	});

	it('logs a failed delete of its session row and resolves when stopped', async () => {
		await session.start();
		sessions.deleteSession.mockRejectedValueOnce(new Error('database unavailable'));

		await expect(session.stop()).resolves.toBeUndefined();

		expect(logger.warn).toHaveBeenCalledWith(
			'Failed to delete lease session',
			expect.objectContaining({ kind: 'test-kind' }),
		);
	});

	it('moves the wall-clock deadline forward when a renewal succeeds', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		await session.start();
		const [first] = insertedSessions();
		setClock(10_000);
		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);
		expect(sessions.renewLive).toHaveBeenCalledTimes(1);

		now.wall = START_WALL_MS + DEADLINE_MS + 1_000;
		await vi.advanceTimersByTimeAsync(100);

		await expectHeld(first.id);
	});

	it('loses the session when the wall clock passes the deadline of a successful renewal', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		await session.start();
		const [first] = insertedSessions();
		setClock(10_000);
		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);
		expect(sessions.renewLive).toHaveBeenCalledTimes(1);

		now.wall = START_WALL_MS + 10_000 + DEADLINE_MS + 1;
		await vi.advanceTimersByTimeAsync(100);

		await expectLost(first.id);
	});

	it('starts no second renewal on a beat while a renewal of the same session is in flight', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		sessions.renewLive.mockImplementationOnce(async () => await new Promise<boolean>(() => {}));
		await session.start();

		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000 * 3);

		expect(sessions.renewLive).toHaveBeenCalledTimes(1);
		expect(sessions.deleteSession).not.toHaveBeenCalled();
	});

	it('starts one insert when a beat comes while the insert of start is in flight', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		let finishInsert: () => void = () => {};
		sessions.insertSession.mockImplementationOnce(
			async () =>
				await new Promise<void>((resolve) => {
					finishInsert = resolve;
				}),
		);
		const starting = session.start();
		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);
		expect(sessions.insertSession).toHaveBeenCalledTimes(1);

		finishInsert();
		await starting;

		expect(sessions.insertSession).toHaveBeenCalledTimes(1);
		const [first] = insertedSessions();
		await expectHeld(first.id);
	});

	it('keeps the session at the deadline and loses it one millisecond past', async () => {
		await session.start();
		const [first] = insertedSessions();

		setClock(DEADLINE_MS);
		await vi.advanceTimersByTimeAsync(100);
		expect(sessions.deleteSession).not.toHaveBeenCalled();

		setClock(DEADLINE_MS + 1);
		await vi.advanceTimersByTimeAsync(100);

		await expectLost(first.id);
	});

	it('rejects start and inserts no session when the kind insert fails', async () => {
		kinds.insertIfMissing.mockRejectedValueOnce(new Error('database unavailable'));

		await expect(session.start()).rejects.toThrow('database unavailable');

		expect(sessions.insertSession).not.toHaveBeenCalled();
	});

	it('logs a failed insert after a loss and inserts again on the next beat', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		sessions.renewLive.mockResolvedValueOnce(false);
		await session.start();
		kinds.insertIfMissing.mockRejectedValueOnce(new Error('database unavailable'));

		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000 * 2);
		expect(sessions.insertSession).toHaveBeenCalledTimes(1);
		expect(logger.warn).toHaveBeenCalledWith(
			'Failed to start lease session',
			expect.objectContaining({ kind: 'test-kind' }),
		);

		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);

		const [, second] = insertedSessions();
		expect(sessions.insertSession).toHaveBeenCalledTimes(2);
		await expectHeld(second.id);
	});

	it('rejects start when the insert does not finish within the lease length and inserts again after abandoning it', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		sessions.insertSession.mockImplementationOnce(async () => await new Promise<void>(() => {}));
		const starting = expect(session.start()).rejects.toThrow(OperationalError);

		await vi.advanceTimersByTimeAsync(LEASE_SECONDS * 1000);
		await starting;
		expect(sessions.insertSession).toHaveBeenCalledTimes(1);

		now.mono += LEASE_SECONDS * 1000;
		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);

		const [first, second] = insertedSessions();
		expect(sessions.insertSession).toHaveBeenCalledTimes(2);
		expect(second.id).not.toBe(first.id);
	});

	it('tells the listener the new session id after the insert, with the id already current', async () => {
		const seen: Array<{ id: string; current: string | undefined }> = [];
		session.setListener({
			onSessionStarted: (id) => seen.push({ id, current: session.currentSessionId }),
			onSessionRenewed: vi.fn(),
			onSessionLost: vi.fn(),
		});

		await session.start();

		const [first] = insertedSessions();
		expect(seen).toEqual([{ id: first.id, current: first.id }]);
	});

	it('tells the listener again for the session that replaces a lost one', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		const onSessionStarted = vi.fn();
		session.setListener({ onSessionStarted, onSessionRenewed: vi.fn(), onSessionLost: vi.fn() });
		sessions.renewLive.mockResolvedValueOnce(false);
		await session.start();

		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000 * 2);

		const [first, second] = insertedSessions();
		expect(onSessionStarted.mock.calls).toEqual([[first.id], [second.id]]);
	});

	it('keeps the session and logs a warning when the listener throws', async () => {
		session.setListener({
			onSessionStarted: () => {
				throw new Error('listener failed');
			},
			onSessionRenewed: vi.fn(),
			onSessionLost: vi.fn(),
		});

		await expect(session.start()).resolves.toBeUndefined();

		const [first] = insertedSessions();
		expect(session.currentSessionId).toBe(first.id);
		expect(logger.warn).toHaveBeenCalled();
		await expectHeld(first.id);
	});

	it('tells the listener after each successful renewal of the current session', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		const onSessionRenewed = vi.fn();
		session.setListener({ onSessionStarted: vi.fn(), onSessionRenewed, onSessionLost: vi.fn() });
		await session.start();
		const [first] = insertedSessions();
		expect(onSessionRenewed).not.toHaveBeenCalled();

		await nextBeat();

		expect(onSessionRenewed).toHaveBeenCalledTimes(1);
		expect(onSessionRenewed).toHaveBeenCalledWith(first.id);

		await nextBeat();

		expect(onSessionRenewed).toHaveBeenCalledTimes(2);
	});

	it('does not tell the listener of a renewal when the renewal finds the session expired', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		const onSessionRenewed = vi.fn();
		session.setListener({ onSessionStarted: vi.fn(), onSessionRenewed, onSessionLost: vi.fn() });
		sessions.renewLive.mockResolvedValue(false);
		await session.start();

		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);

		expect(sessions.renewLive).toHaveBeenCalled();
		expect(onSessionRenewed).not.toHaveBeenCalled();
	});

	it('does not tell the listener of a renewal that fails', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		const onSessionRenewed = vi.fn();
		session.setListener({ onSessionStarted: vi.fn(), onSessionRenewed, onSessionLost: vi.fn() });
		sessions.renewLive.mockRejectedValue(new Error('database unavailable'));
		await session.start();

		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);

		expect(sessions.renewLive).toHaveBeenCalled();
		expect(onSessionRenewed).not.toHaveBeenCalled();
	});

	it('does not tell the listener of a renewal of a session that is no longer current', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		const onSessionRenewed = vi.fn();
		session.setListener({ onSessionStarted: vi.fn(), onSessionRenewed, onSessionLost: vi.fn() });
		let finishRenewal!: (renewed: boolean) => void;
		sessions.renewLive.mockImplementationOnce(
			async () => await new Promise<boolean>((resolve) => (finishRenewal = resolve)),
		);
		await session.start();
		await nextBeat();
		now.mono += DEADLINE_MS + 1;
		await vi.advanceTimersByTimeAsync(100);

		finishRenewal(true);
		await vi.advanceTimersByTimeAsync(0);

		expect(sessions.renewLive).toHaveBeenCalled();
		expect(onSessionRenewed).not.toHaveBeenCalled();
	});

	it('keeps renewing and logs a warning when the renewal listener throws', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		session.setListener({
			onSessionStarted: vi.fn(),
			onSessionRenewed: () => {
				throw new Error('listener failed');
			},
			onSessionLost: vi.fn(),
		});
		await session.start();
		const [first] = insertedSessions();

		await nextBeat();

		expect(logger.warn).toHaveBeenCalledWith(
			'Lease session listener failed',
			expect.objectContaining({ sessionId: first.id }),
		);
		expect(session.currentSessionId).toBe(first.id);
		await expectHeld(first.id);
	});

	it('tells the listener the lost session id on a deadline loss, with the id already cleared', async () => {
		const seen: Array<{ id: string; current: string | undefined }> = [];
		session.setListener({
			onSessionStarted: vi.fn(),
			onSessionRenewed: vi.fn(),
			onSessionLost: (id: string) => seen.push({ id, current: session.currentSessionId }),
		});
		await session.start();
		const [first] = insertedSessions();

		now.mono += DEADLINE_MS + 1;
		await vi.advanceTimersByTimeAsync(100);

		expect(seen).toEqual([{ id: first.id, current: undefined }]);
	});

	it('tells the listener the lost session id when a renewal finds the session expired', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		const onSessionLost = vi.fn();
		session.setListener({ onSessionStarted: vi.fn(), onSessionRenewed: vi.fn(), onSessionLost });
		sessions.renewLive.mockResolvedValueOnce(false);
		await session.start();

		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);

		const [first] = insertedSessions();
		expect(onSessionLost.mock.calls).toEqual([[first.id]]);
	});

	it('does not tell the listener about a lost session on stop', async () => {
		const onSessionLost = vi.fn();
		session.setListener({ onSessionStarted: vi.fn(), onSessionRenewed: vi.fn(), onSessionLost });
		await session.start();

		await session.stop();

		expect(onSessionLost).not.toHaveBeenCalled();
	});

	it('replaces the session and logs a warning when the listener throws on a loss', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		session.setListener({
			onSessionStarted: vi.fn(),
			onSessionRenewed: vi.fn(),
			onSessionLost: () => {
				throw new Error('listener failed');
			},
		});
		sessions.renewLive.mockResolvedValueOnce(false);
		await session.start();

		await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000 * 2);

		const [first, second] = insertedSessions();
		expect(logger.warn).toHaveBeenCalledWith(
			'Lease session listener failed',
			expect.objectContaining({ sessionId: first.id }),
		);
		expect(session.currentSessionId).toBe(second.id);
	});

	it('is undefined before the session starts', () => {
		expect(session.remainingMs).toBeUndefined();
	});

	it.each([
		{ mono: 2000, wall: 5000 },
		{ mono: 5000, wall: 2000 },
	])(
		'reports the smaller of the monotonic and wall time left before the deadline (%o)',
		async (elapsed) => {
			await session.start();

			now = { mono: now.mono + elapsed.mono, wall: now.wall + elapsed.wall };

			expect(session.remainingMs).toBe(DEADLINE_MS - 5000);
		},
	);

	describe('live sessions gauge', () => {
		beforeEach(() => {
			vi.spyOn(Math, 'random').mockReturnValue(0.5);
		});

		it('sets the gauge to the count of live sessions of the kind after a successful renewal', async () => {
			await session.start();

			await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);

			expect(sessions.countUnexpired).toHaveBeenCalledWith('test-kind', expect.anything());
			expect(metrics.setLiveSessions).toHaveBeenCalledExactlyOnceWith('test-kind', 3);
		});

		it('counts no live sessions when nothing records the metrics', async () => {
			metrics = mock<LeaseMetrics>({ recording: false });
			session = build();
			await session.start();

			await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);

			expect(sessions.renewLive).toHaveBeenCalledTimes(1);
			expect(sessions.countUnexpired).not.toHaveBeenCalled();
			expect(metrics.setLiveSessions).not.toHaveBeenCalled();
		});

		it.each([
			[
				'a renewal fails with a database error',
				() => sessions.renewLive.mockRejectedValueOnce(new Error('database unavailable')),
			],
			[
				'a later renewal finds the session expired',
				() => sessions.renewLive.mockResolvedValueOnce(true).mockResolvedValueOnce(false),
			],
		])('sets the gauge only after the renewal that succeeds when %s', async (_, arrange) => {
			arrange();
			await session.start();

			await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000 * 2);

			expect(sessions.renewLive).toHaveBeenCalledTimes(2);
			expect(sessions.countUnexpired).toHaveBeenCalledTimes(1);
			expect(metrics.setLiveSessions).toHaveBeenCalledExactlyOnceWith('test-kind', 3);
		});

		it('starts no second count while one is pending, and stop waits for the pending count and discards it', async () => {
			let finishCount!: (count: number) => void;
			sessions.countUnexpired.mockImplementationOnce(
				async () => await new Promise<number>((resolve) => (finishCount = resolve)),
			);
			await session.start();

			await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000 * 2);

			expect(sessions.renewLive).toHaveBeenCalledTimes(2);
			expect(sessions.countUnexpired).toHaveBeenCalledTimes(1);

			let stopped = false;
			const stopping = session.stop().then(() => (stopped = true));
			await vi.advanceTimersByTimeAsync(0);
			expect(stopped).toBe(false);

			finishCount(3);
			await stopping;
			expect(stopped).toBe(true);
			expect(metrics.setLiveSessions).not.toHaveBeenCalled();
		});

		it('stops after the lease length when the pending count never finishes', async () => {
			sessions.countUnexpired.mockImplementationOnce(
				async () => await new Promise<number>(() => {}),
			);
			await session.start();
			await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);
			expect(sessions.countUnexpired).toHaveBeenCalledTimes(1);

			let stopped = false;
			const stopping = session.stop().then(() => {
				stopped = true;
			});

			await vi.advanceTimersByTimeAsync(LEASE_SECONDS * 1000 - 1);
			expect(stopped).toBe(false);
			await vi.advanceTimersByTimeAsync(1);

			expect(stopped).toBe(true);
			await stopping;
		});

		it('counts once more after a pending count when renewals succeed during it', async () => {
			let finishCount!: (count: number) => void;
			sessions.countUnexpired
				.mockImplementationOnce(
					async () => await new Promise<number>((resolve) => (finishCount = resolve)),
				)
				.mockResolvedValueOnce(5);
			await session.start();

			await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000 * 3);

			expect(sessions.renewLive).toHaveBeenCalledTimes(3);
			expect(sessions.countUnexpired).toHaveBeenCalledTimes(1);

			finishCount(3);
			await vi.advanceTimersByTimeAsync(0);

			expect(sessions.countUnexpired).toHaveBeenCalledTimes(2);
			expect(metrics.setLiveSessions.mock.calls).toEqual([
				['test-kind', 3],
				['test-kind', 5],
			]);
		});

		it('sets no gauge when the session is lost during the count', async () => {
			let finishCount!: (count: number) => void;
			sessions.countUnexpired.mockImplementationOnce(
				async () => await new Promise<number>((resolve) => (finishCount = resolve)),
			);
			await session.start();
			await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);
			expect(sessions.countUnexpired).toHaveBeenCalledTimes(1);

			now.mono += DEADLINE_MS + 1;
			await vi.advanceTimersByTimeAsync(100);
			expect(session.currentSessionId).toBeUndefined();
			finishCount(3);
			await vi.advanceTimersByTimeAsync(0);

			expect(metrics.setLiveSessions).not.toHaveBeenCalled();
		});

		it('clears the live sessions of the kind when the session is lost', async () => {
			await session.start();
			await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);

			now.mono += DEADLINE_MS + 1;
			await vi.advanceTimersByTimeAsync(100);

			expect(session.currentSessionId).toBeUndefined();
			expect(metrics.clearLiveSessions).toHaveBeenCalledExactlyOnceWith('test-kind');
		});

		it('logs a failing count at debug level and renews on the next beat', async () => {
			sessions.countUnexpired.mockRejectedValueOnce(new Error('database unavailable'));
			await session.start();
			const [first] = insertedSessions();

			await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);

			expect(logger.debug).toHaveBeenCalledWith(
				'Failed to count live lease sessions',
				expect.objectContaining({ kind: 'test-kind' }),
			);
			expect(metrics.setLiveSessions).not.toHaveBeenCalled();

			await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);

			expect(sessions.renewLive).toHaveBeenCalledTimes(2);
			expect(sessions.renewLive).toHaveBeenLastCalledWith(
				first.id,
				LEASE_SECONDS,
				expect.anything(),
			);
			expect(metrics.setLiveSessions).toHaveBeenCalledExactlyOnceWith('test-kind', 3);
		});
	});

	describe('sessions lost counter', () => {
		it('records one loss when a renewal finds the session expired', async () => {
			vi.spyOn(Math, 'random').mockReturnValue(0.5);
			sessions.renewLive.mockResolvedValueOnce(false);
			await session.start();

			await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000);

			expect(metrics.recordSessionLost).toHaveBeenCalledExactlyOnceWith('test-kind');
		});

		it('records one loss when the deadline passes', async () => {
			await session.start();

			now.mono += DEADLINE_MS + 1;
			await vi.advanceTimersByTimeAsync(500);

			expect(metrics.recordSessionLost).toHaveBeenCalledExactlyOnceWith('test-kind');
		});

		it('records no loss on stop', async () => {
			await session.start();

			await session.stop();

			expect(metrics.recordSessionLost).not.toHaveBeenCalled();
		});
	});

	describe('renewal metrics', () => {
		it('records the duration of each renewal call and marks the calls that throw as failed', async () => {
			vi.spyOn(Math, 'random').mockReturnValue(0.5);
			sessions.renewLive
				.mockImplementationOnce(async () => {
					now.mono += 250;
					return true;
				})
				.mockImplementationOnce(async () => {
					now.mono += 1500;
					throw new Error('database unavailable');
				})
				.mockImplementationOnce(async () => {
					now.mono += 100;
					return false;
				});
			await session.start();

			await vi.advanceTimersByTimeAsync(RENEW_SECONDS * 1000 * 3);

			expect(metrics.recordRenewal.mock.calls).toEqual([
				['test-kind', 0.25, false],
				['test-kind', 1.5, true],
				['test-kind', 0.1, false],
			]);
		});
	});
});
