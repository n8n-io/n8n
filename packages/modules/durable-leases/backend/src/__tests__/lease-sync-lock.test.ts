import type { LeaseKindRepository } from '@n8n/db';
import { OperationalError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { SessionClock } from '../lease-session-manager';
import { LeaseSyncLock } from '../lease-sync-lock';

describe('LeaseSyncLock', () => {
	const KIND = 'test-kind';
	const LOCK_SECONDS = 30;
	const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

	let kinds: ReturnType<typeof mock<LeaseKindRepository>>;
	let clock: SessionClock;
	let lock: LeaseSyncLock;
	let attemptTimes: number[];

	beforeEach(() => {
		vi.useFakeTimers();
		attemptTimes = [];
		clock = { monotonicMs: () => Date.now(), wallMs: () => Date.now() };
		kinds = mock<LeaseKindRepository>();
		kinds.takeSyncLock.mockImplementation(async () => {
			attemptTimes.push(Date.now());
			return false;
		});
		kinds.releaseSyncLock.mockResolvedValue();
		lock = new LeaseSyncLock({ kind: KIND, lockSeconds: LOCK_SECONDS, kinds, clock });
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('resolves with the round id when the first attempt takes the lock', async () => {
		kinds.takeSyncLock.mockResolvedValueOnce(true);

		const roundId = await lock.take();

		expect(roundId).toMatch(UUID_PATTERN);
		expect(kinds.takeSyncLock).toHaveBeenCalledTimes(1);
		expect(kinds.takeSyncLock).toHaveBeenCalledWith(KIND, roundId, LOCK_SECONDS, {});
	});

	it('spaces retries between 100 and 300 ms', async () => {
		const taken = lock.take().catch(() => undefined);

		await vi.advanceTimersByTimeAsync(5000);

		expect(attemptTimes.length).toBeGreaterThan(10);
		const gaps = attemptTimes.slice(1).map((time, index) => time - attemptTimes[index]);
		for (const gap of gaps) {
			expect(gap).toBeGreaterThanOrEqual(100);
			expect(gap).toBeLessThanOrEqual(300);
		}

		await vi.advanceTimersByTimeAsync(LOCK_SECONDS * 1000);
		await taken;
	});

	it('resolves with the round id when a later attempt takes the lock', async () => {
		kinds.takeSyncLock
			.mockResolvedValueOnce(false)
			.mockResolvedValueOnce(false)
			.mockResolvedValueOnce(true);

		const taken = lock.take();
		await vi.advanceTimersByTimeAsync(1000);
		const roundId = await taken;

		expect(roundId).toMatch(UUID_PATTERN);
		expect(kinds.takeSyncLock).toHaveBeenCalledTimes(3);
		for (const call of kinds.takeSyncLock.mock.calls) {
			expect(call).toEqual([KIND, roundId, LOCK_SECONDS, {}]);
		}
	});

	it('rejects with OperationalError after lockSeconds and stops trying', async () => {
		const taken = lock.take();
		const outcome = taken.then(
			() => undefined,
			(error: unknown) => error,
		);

		await vi.advanceTimersByTimeAsync(LOCK_SECONDS * 1000 + 1000);

		expect(await outcome).toBeInstanceOf(OperationalError);
		const attempts = kinds.takeSyncLock.mock.calls.length;
		expect(attempts).toBeGreaterThan(1);
		expect(attemptTimes.at(-1)! - attemptTimes[0]).toBeGreaterThanOrEqual(LOCK_SECONDS * 1000);
		expect(attemptTimes.at(-1)! - attemptTimes[0]).toBeLessThanOrEqual(LOCK_SECONDS * 1000 + 300);

		await vi.advanceTimersByTimeAsync(10_000);

		expect(kinds.takeSyncLock).toHaveBeenCalledTimes(attempts);
	});

	it('rejects without waiting for the retry sleep when aborted during an attempt', async () => {
		const controller = new AbortController();
		let finishAttempt: (taken: boolean) => void = () => {};
		kinds.takeSyncLock.mockImplementationOnce(
			async () => await new Promise<boolean>((resolve) => (finishAttempt = resolve)),
		);

		const outcome = lock.take(controller.signal).then(
			() => undefined,
			(error: unknown) => error,
		);
		await vi.advanceTimersByTimeAsync(0);
		controller.abort();
		finishAttempt(false);

		expect(await outcome).toBeInstanceOf(OperationalError);
		expect(kinds.takeSyncLock).toHaveBeenCalledTimes(1);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('takes a lock that another round took during a slow first attempt once it expires', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0);
		const expiresAt = Date.now() + 390 + LOCK_SECONDS * 1000;
		kinds.takeSyncLock.mockImplementationOnce(async () => {
			await new Promise((resolve) => setTimeout(resolve, 400));
			return false;
		});
		kinds.takeSyncLock.mockImplementation(async () => Date.now() >= expiresAt);

		const outcome = lock.take().catch((error: unknown) => error);
		await vi.advanceTimersByTimeAsync(LOCK_SECONDS * 1000 + 1000);

		expect(await outcome).toMatch(UUID_PATTERN);
	});

	it('tries again after an attempt that started before the deadline returns after it', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0);
		const startedAt = Date.now();
		const expiresAt = startedAt + LOCK_SECONDS * 1000 + 50;
		kinds.takeSyncLock.mockImplementation(async () => {
			const free = Date.now() >= expiresAt;
			if (Date.now() === startedAt + LOCK_SECONDS * 1000 - 100) {
				await new Promise((resolve) => setTimeout(resolve, 200));
			}
			return free;
		});

		const outcome = lock.take().catch((error: unknown) => error);
		await vi.advanceTimersByTimeAsync(LOCK_SECONDS * 1000 + 1000);

		expect(await outcome).toMatch(UUID_PATTERN);
	});

	it('releases the lock with the same round id', async () => {
		kinds.takeSyncLock.mockResolvedValueOnce(true);
		const roundId = await lock.take();

		await lock.release(roundId);

		expect(kinds.releaseSyncLock).toHaveBeenCalledWith(KIND, roundId, {});
	});
});
