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

import { leaseDataHash } from '../lease-data-hash';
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
		dataHash: leaseDataHash(data),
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
		leases.replaceDataAndRevokeHeld.mockResolvedValue();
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
		leases.fetchStoredDigests.mockResolvedValue([{ key: 'b', dataHash: 'stale' }]);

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
			{ key: 'same', dataHash: leaseDataHash({ name: 'same' }) },
			{ key: 'changed', dataHash: leaseDataHash({ name: 'old' }) },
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

	it('rejects a sync after stop', async () => {
		await sync.stop();

		await expect(sync.syncKeys(['a'])).rejects.toThrow(OperationalError);
		expect(kinds.takeSyncLock).not.toHaveBeenCalled();
		expect(leases.insertMissing).not.toHaveBeenCalled();
	});
});
