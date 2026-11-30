import type { Logger } from '@n8n/backend-common';
import type {
	DesiredLease,
	LeaseKindRepository,
	LeaseRepository,
	OperationContext,
	TransactionRunner,
} from '@n8n/db';
import { OperationalError } from '@n8n/errors';
import type { LeaseSource, LeaseSpec } from '@n8n/leases';
import { mock } from 'vitest-mock-extended';

import { hashLeaseData } from '../lease-data-hash';
import { LeaseKindSync } from '../lease-kind-sync';
import type { SessionClock } from '../lease-session-manager';

describe('LeaseKindSync', () => {
	const KIND = 'test-kind';
	const LOCK_SECONDS = 30;
	const txCtx = { transaction: 'inner' } as unknown as OperationContext;

	let kinds: ReturnType<typeof mock<LeaseKindRepository>>;
	let leases: ReturnType<typeof mock<LeaseRepository>>;
	let source: ReturnType<typeof mock<LeaseSource>>;
	let txRunner: ReturnType<typeof mock<TransactionRunner>>;
	let logger: ReturnType<typeof mock<Logger>>;
	let inTransaction: boolean;
	let sync: LeaseKindSync;

	const spec = (key: string, data: Record<string, unknown> = { name: key }): LeaseSpec => ({
		key,
		data,
	});

	const desired = (key: string, data: Record<string, unknown> = { name: key }): DesiredLease => ({
		key,
		data,
		dataHash: hashLeaseData(data),
	});

	const writtenKeys = (calls: Array<[string, readonly DesiredLease[], OperationContext]>) =>
		calls.flatMap(([, rows]) => rows.map((row) => row.key)).sort();

	const roundId = () => kinds.takeSyncLock.mock.calls[0][1];

	beforeEach(() => {
		vi.useFakeTimers();
		inTransaction = false;
		const clock: SessionClock = { monotonicMs: () => Date.now(), wallMs: () => Date.now() };
		kinds = mock<LeaseKindRepository>();
		kinds.takeSyncLock.mockResolvedValue(true);
		kinds.confirmAndExtendSyncLock.mockResolvedValue(true);
		kinds.releaseSyncLock.mockResolvedValue();
		leases = mock<LeaseRepository>();
		leases.fetchStoredDigests.mockResolvedValue([]);
		leases.insertMissing.mockResolvedValue();
		leases.replaceDataAndRevokeHeld.mockImplementation(async (_kind, rows) => rows.map((row) => row.key));
		leases.removeOrMarkRemoved.mockResolvedValue({ marked: [], skipped: [] });
		source = mock<LeaseSource>();
		source.listDesired.mockResolvedValue([]);
		txRunner = mock<TransactionRunner>();
		txRunner.run.mockImplementation(async (_ctx, work) => {
			inTransaction = true;
			try {
				return await work(txCtx);
			} finally {
				inTransaction = false;
			}
		});
		logger = mock<Logger>();
		sync = new LeaseKindSync({
			kind: KIND,
			source,
			config: { syncLockSeconds: LOCK_SECONDS },
			kinds,
			leases,
			txRunner,
			clock,
			logger,
		});
	});

	afterEach(() => {
		vi.clearAllTimers();
		vi.useRealTimers();
	});

	it('inserts the desired keys that are not stored', async () => {
		source.listDesired.mockResolvedValue([spec('a'), spec('b', { n: 2 })]);

		await sync.syncKeys(['a', 'b']);

		expect(leases.fetchStoredDigests).toHaveBeenCalledWith(KIND, ['a', 'b'], txCtx);
		expect(leases.insertMissing).toHaveBeenCalledWith(
			KIND,
			expect.arrayContaining([desired('a'), desired('b', { n: 2 })]),
			txCtx,
		);
		expect(writtenKeys(leases.insertMissing.mock.calls)).toEqual(['a', 'b']);
		expect(writtenKeys(leases.replaceDataAndRevokeHeld.mock.calls)).toEqual([]);
	});

	it('asks the source once for each key in scope', async () => {
		await sync.syncKeys(['a', 'b', 'a']);

		expect(source.listDesired).toHaveBeenCalledTimes(1);
		expect([...source.listDesired.mock.calls[0][0]].sort()).toEqual(['a', 'b']);
	});

	it('writes only keys in scope and ignores other specs from the source', async () => {
		source.listDesired.mockResolvedValue([spec('a'), spec('outside')]);
		leases.fetchStoredDigests.mockResolvedValue([{ key: 'b', dataHash: 'stale', removed: false }]);

		await sync.syncKeys(['a', 'b']);

		expect(writtenKeys(leases.insertMissing.mock.calls)).toEqual(['a']);
		expect(writtenKeys(leases.replaceDataAndRevokeHeld.mock.calls)).toEqual([]);
	});

	it('replaces the data only of keys whose hash changed', async () => {
		source.listDesired.mockResolvedValue([
			spec('same'),
			spec('changed', { name: 'new' }),
			spec('missing'),
		]);
		leases.fetchStoredDigests.mockResolvedValue([
			{ key: 'same', dataHash: hashLeaseData({ name: 'same' }), removed: false },
			{ key: 'changed', dataHash: hashLeaseData({ name: 'old' }), removed: false },
		]);

		await sync.syncKeys(['same', 'changed', 'missing']);

		expect(leases.replaceDataAndRevokeHeld).toHaveBeenCalledWith(
			KIND,
			[desired('changed', { name: 'new' })],
			txCtx,
		);
		expect(writtenKeys(leases.replaceDataAndRevokeHeld.mock.calls)).toEqual(['changed']);
		expect(writtenKeys(leases.insertMissing.mock.calls)).toEqual(['missing']);
	});

	it('asks the source before the transaction and never inside it', async () => {
		const calledInTransaction: boolean[] = [];
		source.listDesired.mockImplementation(async () => {
			calledInTransaction.push(inTransaction);
			return [spec('a')];
		});

		await sync.syncKeys(['a']);

		expect(calledInTransaction).toEqual([false]);
		expect(source.listDesired.mock.invocationCallOrder[0]).toBeLessThan(
			txRunner.run.mock.invocationCallOrder[0],
		);
		expect(txRunner.run).toHaveBeenCalledTimes(1);
	});

	it('confirms the lock first in the transaction with the round id and lock length', async () => {
		source.listDesired.mockResolvedValue([spec('a')]);

		await sync.syncKeys(['a']);

		expect(kinds.confirmAndExtendSyncLock).toHaveBeenCalledWith(
			KIND,
			roundId(),
			LOCK_SECONDS,
			txCtx,
		);
		expect(kinds.confirmAndExtendSyncLock.mock.invocationCallOrder[0]).toBeLessThan(
			leases.fetchStoredDigests.mock.invocationCallOrder[0],
		);
	});

	it('writes nothing and rejects with an operational error when the lock is lost', async () => {
		source.listDesired.mockResolvedValue([spec('a')]);
		kinds.confirmAndExtendSyncLock.mockResolvedValue(false);

		await expect(sync.syncKeys(['a'])).rejects.toThrow(OperationalError);

		expect(leases.fetchStoredDigests).not.toHaveBeenCalled();
		expect(leases.insertMissing).not.toHaveBeenCalled();
		expect(leases.replaceDataAndRevokeHeld).not.toHaveBeenCalled();
	});

	it('releases the lock inside the transaction after the writes', async () => {
		source.listDesired.mockResolvedValue([spec('a')]);

		await sync.syncKeys(['a']);

		expect(kinds.releaseSyncLock).toHaveBeenCalledTimes(1);
		expect(kinds.releaseSyncLock).toHaveBeenCalledWith(KIND, roundId(), txCtx);
		expect(leases.insertMissing.mock.invocationCallOrder[0]).toBeLessThan(
			kinds.releaseSyncLock.mock.invocationCallOrder[0],
		);
	});

	it('releases the lock outside the transaction when the write fails', async () => {
		source.listDesired.mockResolvedValue([spec('a')]);
		leases.insertMissing.mockRejectedValue(new Error('write failed'));

		await expect(sync.syncKeys(['a'])).rejects.toThrow('write failed');

		expect(kinds.releaseSyncLock).toHaveBeenCalledWith(KIND, roundId(), {});
	});

	it('releases the lock when the source fails', async () => {
		source.listDesired.mockRejectedValue(new Error('source failed'));

		await expect(sync.syncKeys(['a'])).rejects.toThrow('source failed');

		expect(txRunner.run).not.toHaveBeenCalled();
		expect(kinds.releaseSyncLock).toHaveBeenCalledWith(KIND, roundId(), {});
	});

	it('rethrows the original error and logs when the release also fails', async () => {
		source.listDesired.mockResolvedValue([spec('a')]);
		leases.fetchStoredDigests.mockRejectedValue(new Error('read failed'));
		kinds.releaseSyncLock.mockRejectedValue(new Error('release failed'));

		await expect(sync.syncKeys(['a'])).rejects.toThrow('read failed');

		expect(logger.warn.mock.calls.length + logger.error.mock.calls.length).toBeGreaterThan(0);
	});

	it('ends a round that waits for the lock without writing when stopped', async () => {
		kinds.takeSyncLock.mockResolvedValue(false);
		let settled = false;
		void sync.syncKeys(['a']).then(
			() => (settled = true),
			() => (settled = true),
		);
		await vi.advanceTimersByTimeAsync(1000);

		await sync.stop();
		await vi.advanceTimersByTimeAsync(1000);

		expect(settled).toBe(true);
		expect(source.listDesired).not.toHaveBeenCalled();
		expect(txRunner.run).not.toHaveBeenCalled();
		expect(leases.insertMissing).not.toHaveBeenCalled();
		expect(leases.replaceDataAndRevokeHeld).not.toHaveBeenCalled();
	});

	it('removes the stored keys in scope that the source no longer has', async () => {
		source.listDesired.mockResolvedValue([spec('a')]);
		leases.fetchStoredDigests.mockResolvedValue([
			{ key: 'a', dataHash: hashLeaseData({ name: 'a' }), removed: false },
			{ key: 'b', dataHash: 'stale', removed: false },
		]);

		await sync.syncKeys(['a', 'b', 'c']);

		expect(leases.removeOrMarkRemoved).toHaveBeenCalledWith(KIND, ['b'], txCtx);
		expect(leases.removeOrMarkRemoved.mock.invocationCallOrder[0]).toBeLessThan(
			kinds.releaseSyncLock.mock.invocationCallOrder[0],
		);
	});

	it('replaces a removed row that the source has again', async () => {
		source.listDesired.mockResolvedValue([spec('a')]);
		leases.fetchStoredDigests.mockResolvedValue([
			{ key: 'a', dataHash: hashLeaseData({ name: 'a' }), removed: true },
		]);

		await sync.syncKeys(['a']);

		expect(leases.replaceDataAndRevokeHeld).toHaveBeenCalledWith(KIND, [desired('a')], txCtx);
		expect(writtenKeys(leases.insertMissing.mock.calls)).toEqual([]);
	});

	it('inserts a replaced key again when its row was deleted before the update', async () => {
		source.listDesired.mockResolvedValue([spec('a'), spec('b')]);
		leases.fetchStoredDigests.mockResolvedValue([
			{ key: 'a', dataHash: hashLeaseData({ name: 'a' }), removed: true },
			{ key: 'b', dataHash: 'stale', removed: false },
		]);
		leases.replaceDataAndRevokeHeld.mockResolvedValue(['b']);

		await sync.syncKeys(['a', 'b']);

		expect(leases.insertMissing).toHaveBeenCalledWith(KIND, [desired('a')], txCtx);
		expect(leases.insertMissing.mock.invocationCallOrder[0]).toBeGreaterThan(
			leases.replaceDataAndRevokeHeld.mock.invocationCallOrder[0],
		);
		expect(writtenKeys(leases.insertMissing.mock.calls)).toEqual(['a']);
	});

	describe('retry list', () => {
		let stored: Set<string>;
		let stuck: Set<string>;

		const runsWith = (key: string) =>
			source.listDesired.mock.calls.filter(([keys]) => keys.includes(key)).length;

		beforeEach(() => {
			stored = new Set();
			stuck = new Set();
			leases.fetchStoredDigests.mockImplementation(async (_kind, keys) =>
				keys
					.filter((key) => stored.has(key))
					.map((key) => ({ key, dataHash: 'stale', removed: false })),
			);
			leases.removeOrMarkRemoved.mockImplementation(async (_kind, keys) => {
				const marked = keys.filter((key) => stuck.has(key));
				for (const key of keys) if (!stuck.has(key)) stored.delete(key);
				return { marked, skipped: [] };
			});
		});

		const expectRetryAfter = async (key: string, delayMs: number) => {
			const before = runsWith(key);
			await vi.advanceTimersByTimeAsync(delayMs - 1);
			expect(runsWith(key)).toBe(before);
			await vi.advanceTimersByTimeAsync(1);
			expect(runsWith(key)).toBe(before + 1);
		};

		it('resyncs marked keys after 1 s and doubles the delay up to 60 s while they stay', async () => {
			stored = new Set(['x']);
			stuck = new Set(['x']);

			await sync.syncKeys(['x']);

			for (const delayMs of [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000]) {
				await expectRetryAfter('x', delayMs);
			}
		});

		it('resyncs a key from an ordinary round after 1 s when the delay has backed off', async () => {
			stored = new Set(['x']);
			stuck = new Set(['x']);
			await sync.syncKeys(['x']);
			for (const delayMs of [1000, 2000, 4000]) {
				await expectRetryAfter('x', delayMs);
			}

			stored.add('y');
			stuck.add('y');
			await sync.syncKeys(['y']);

			await expectRetryAfter('y', 1000);
		});

		it('resyncs skipped keys after 1 s', async () => {
			stored = new Set(['x']);
			leases.removeOrMarkRemoved.mockResolvedValueOnce({ marked: [], skipped: ['x'] });

			await sync.syncKeys(['x']);

			await expectRetryAfter('x', 1000);
		});

		it('goes back to 1 s when a retry run ends with fewer of its keys on the list', async () => {
			stored = new Set(['x', 'y']);
			stuck = new Set(['x', 'y']);
			await sync.syncKeys(['x', 'y']);
			await expectRetryAfter('x', 1000);

			stuck.delete('y');
			await expectRetryAfter('x', 2000);

			await expectRetryAfter('x', 1000);
		});

		it('doubles the delay and keeps the keys when a retry run throws', async () => {
			stored = new Set(['x']);
			stuck = new Set(['x']);
			await sync.syncKeys(['x']);
			leases.fetchStoredDigests.mockRejectedValueOnce(new Error('read failed'));

			await expectRetryAfter('x', 1000);

			await expectRetryAfter('x', 2000);
		});

		it('does not count keys added by another round during a retry run', async () => {
			stored = new Set(['x']);
			stuck = new Set(['x']);
			await sync.syncKeys(['x']);
			await expectRetryAfter('x', 1000);

			let openGate!: () => void;
			const gate = new Promise<void>((resolve) => (openGate = resolve));
			source.listDesired.mockImplementation(async (keys) => {
				if (keys.includes('x')) await gate;
				return [];
			});
			stuck.delete('x');
			await vi.advanceTimersByTimeAsync(2000);
			expect(runsWith('x')).toBe(3);

			stored.add('z');
			stuck.add('z');
			await sync.syncKeys(['z']);
			openGate();
			await vi.advanceTimersByTimeAsync(0);
			const zRuns = runsWith('z');

			await vi.advanceTimersByTimeAsync(1000);

			expect(runsWith('z')).toBeGreaterThan(zRuns);
		});

		it('retries a key marked during a retry run after 1 s when the run keeps its own keys stuck', async () => {
			stored = new Set(['x']);
			stuck = new Set(['x']);
			await sync.syncKeys(['x']);
			for (const delayMs of [1000, 2000]) {
				await expectRetryAfter('x', delayMs);
			}

			let openGate!: () => void;
			const gate = new Promise<void>((resolve) => (openGate = resolve));
			source.listDesired.mockImplementation(async (keys) => {
				if (keys.includes('x')) await gate;
				return [];
			});
			await vi.advanceTimersByTimeAsync(4000);
			expect(runsWith('x')).toBe(4);

			stored.add('z');
			stuck.add('z');
			await sync.syncKeys(['z']);
			openGate();
			await vi.advanceTimersByTimeAsync(0);

			await expectRetryAfter('z', 1000);
		});

		it('does not double the delay when another round marks a key the retry run deleted', async () => {
			stored = new Set(['x']);
			stuck = new Set(['x']);
			await sync.syncKeys(['x']);

			let openGate!: () => void;
			const gate = new Promise<void>((resolve) => (openGate = resolve));
			source.listDesired.mockImplementationOnce(async () => {
				await gate;
				return [];
			});
			await vi.advanceTimersByTimeAsync(1000);
			expect(runsWith('x')).toBe(2);

			await sync.syncKeys(['x']);
			stuck.delete('x');
			openGate();
			await vi.advanceTimersByTimeAsync(0);
			stuck.add('x');

			await expectRetryAfter('x', 1000);
		});

		it('arms nothing when no key is marked or skipped', async () => {
			stored = new Set(['x']);

			await sync.syncKeys(['x']);
			await vi.advanceTimersByTimeAsync(120_000);

			expect(source.listDesired).toHaveBeenCalledTimes(1);
		});

		it('logs nothing when stopped while a retry run waits for the lock', async () => {
			stored = new Set(['x']);
			stuck = new Set(['x']);
			await sync.syncKeys(['x']);
			kinds.takeSyncLock.mockResolvedValue(false);
			await vi.advanceTimersByTimeAsync(1500);

			await sync.stop();

			expect(logger.warn).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(120_000);
			expect(logger.warn).not.toHaveBeenCalled();
			expect(logger.error).not.toHaveBeenCalled();
			expect(logger.info).not.toHaveBeenCalled();
			expect(logger.debug).not.toHaveBeenCalled();
		});

		it('cancels the retry on stop', async () => {
			stored = new Set(['x']);
			stuck = new Set(['x']);
			await sync.syncKeys(['x']);

			await sync.stop();
			await vi.advanceTimersByTimeAsync(120_000);

			expect(source.listDesired).toHaveBeenCalledTimes(1);
		});
	});

	it('rejects a sync after stop', async () => {
		await sync.stop();

		await expect(sync.syncKeys(['a'])).rejects.toThrow(OperationalError);
		expect(kinds.takeSyncLock).not.toHaveBeenCalled();
		expect(leases.insertMissing).not.toHaveBeenCalled();
	});
});
