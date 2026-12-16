import type { Logger } from '@n8n/backend-common';
import type {
	DesiredLease,
	LeaseKindRepository,
	LeaseRepository,
	OperationContext,
	StoredLeaseKey,
	TransactionRunner,
} from '@n8n/db';
import { OperationalError, UnexpectedError } from '@n8n/errors';
import type { LeaseKey, LeaseMetrics, LeaseSource, LeaseSpec } from '@n8n/leases';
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
	let metrics: ReturnType<typeof mock<LeaseMetrics>>;
	let inTransaction: boolean;
	let sync: LeaseKindSync;

	const spec = (key: string, data: Record<string, unknown> = { name: key }): LeaseSpec => ({
		key: { workflowId: key },
		data,
	});

	const desired = (key: string, data: Record<string, unknown> = { name: key }): DesiredLease => ({
		key: { workflowId: key },
		data,
		dataHash: hashLeaseData(data),
	});

	const writtenKeys = (calls: Array<[string, readonly DesiredLease[], OperationContext]>) =>
		calls.flatMap(([, rows]) => rows.map((row) => row.key.workflowId)).sort();

	const roundId = () => kinds.takeSyncLock.mock.calls[0][1];

	const k = (...names: string[]) => names.map((name) => ({ workflowId: name }));

	const namesOf = (keys: readonly StoredLeaseKey[]) => keys.map((key) => key.workflowId);

	const refs = (...names: string[]) =>
		names.map((name, index) => ({ id: index + 1, key: { workflowId: name } }));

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
		leases.replaceDataAndRevokeHeld.mockImplementation(async (_kind, rows) =>
			rows.map((row) => row.key),
		);
		leases.removeOrMarkRemoved.mockResolvedValue({ deleted: [], marked: [], skipped: [] });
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
		metrics = mock<LeaseMetrics>({ recording: true });
		sync = new LeaseKindSync({
			kind: KIND,
			source,
			config: { syncLockSeconds: LOCK_SECONDS },
			kinds,
			leases,
			txRunner,
			clock,
			logger,
			metrics,
		});
	});

	afterEach(() => {
		vi.clearAllTimers();
		vi.useRealTimers();
	});

	it('inserts the desired keys that are not stored', async () => {
		source.listDesired.mockResolvedValue([spec('a'), spec('b', { n: 2 })]);

		await sync.syncKeys(k('a', 'b'));

		expect(leases.fetchStoredDigests).toHaveBeenCalledWith(KIND, k('a', 'b'), txCtx);
		expect(leases.insertMissing).toHaveBeenCalledWith(
			KIND,
			expect.arrayContaining([desired('a'), desired('b', { n: 2 })]),
			txCtx,
		);
		expect(writtenKeys(leases.insertMissing.mock.calls)).toEqual(['a', 'b']);
		expect(writtenKeys(leases.replaceDataAndRevokeHeld.mock.calls)).toEqual([]);
	});

	it('asks the source once for each key in scope', async () => {
		await sync.syncKeys(k('a', 'b', 'a'));

		expect(source.listDesired).toHaveBeenCalledTimes(1);
		expect(namesOf(source.listDesired.mock.calls[0][0]).sort()).toEqual(['a', 'b']);
	});

	it('keeps keys apart that hold the same value in different fields', async () => {
		source.listDesired.mockResolvedValue([
			{ key: { workflowId: 'a' }, data: { n: 1 } },
			{ key: { nodeId: 'a' }, data: { n: 2 } },
		] as LeaseSpec[]);

		await sync.syncKeys([{ workflowId: 'a' }, { nodeId: 'a' }] as LeaseKey[]);

		expect(source.listDesired).toHaveBeenCalledWith([{ workflowId: 'a' }, { nodeId: 'a' }]);
		expect(leases.insertMissing).toHaveBeenCalledWith(
			KIND,
			[
				{ key: { workflowId: 'a' }, data: { n: 1 }, dataHash: hashLeaseData({ n: 1 }) },
				{ key: { nodeId: 'a' }, data: { n: 2 }, dataHash: hashLeaseData({ n: 2 }) },
			],
			txCtx,
		);
	});

	it('stores only the key fields of a key from the caller or the source', async () => {
		const sourceKey = { workflowId: 'a', label: 'x' };
		const callerKey = { workflowId: 'a', label: 'y' };
		source.listDesired.mockResolvedValue([{ key: sourceKey, data: { name: 'a' } }]);

		await sync.syncKeys([callerKey]);

		expect(source.listDesired).toHaveBeenCalledWith([{ workflowId: 'a' }]);
		expect(leases.fetchStoredDigests).toHaveBeenCalledWith(KIND, [{ workflowId: 'a' }], txCtx);
		expect(leases.insertMissing).toHaveBeenCalledWith(KIND, [desired('a')], txCtx);
	});

	it('skips a desired lease with an empty key field and writes the others', async () => {
		source.listDesired.mockResolvedValue([
			spec('a'),
			{ key: { workflowId: 'b', nodeId: '' }, data: { name: 'b' } },
		] as LeaseSpec[]);

		await sync.syncKeys([{ workflowId: 'a' }, { workflowId: 'b', nodeId: '' }] as LeaseKey[]);

		expect(leases.insertMissing).toHaveBeenCalledWith(KIND, [desired('a')], txCtx);
		expect(logger.warn).toHaveBeenCalledWith(
			expect.any(String),
			expect.objectContaining({ key: { workflowId: 'b', nodeId: '' } }),
		);
	});

	it('writes only keys in scope and ignores other specs from the source', async () => {
		source.listDesired.mockResolvedValue([spec('a'), spec('outside')]);
		leases.fetchStoredDigests.mockResolvedValue([
			{ key: { workflowId: 'b' }, dataHash: 'stale', removed: false, held: false, revoked: false },
		]);

		await sync.syncKeys(k('a', 'b'));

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
			{
				key: { workflowId: 'same' },
				dataHash: hashLeaseData({ name: 'same' }),
				removed: false,
				held: false,
				revoked: false,
			},
			{
				key: { workflowId: 'changed' },
				dataHash: hashLeaseData({ name: 'old' }),
				removed: false,
				held: false,
				revoked: false,
			},
		]);

		await sync.syncKeys(k('same', 'changed', 'missing'));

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

		await sync.syncKeys(k('a'));

		expect(calledInTransaction).toEqual([false]);
		expect(source.listDesired.mock.invocationCallOrder[0]).toBeLessThan(
			txRunner.run.mock.invocationCallOrder[0],
		);
		expect(txRunner.run).toHaveBeenCalledTimes(1);
	});

	it('confirms the lock first in the transaction with the round id and lock length', async () => {
		source.listDesired.mockResolvedValue([spec('a')]);

		await sync.syncKeys(k('a'));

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

		await expect(sync.syncKeys(k('a'))).rejects.toThrow(OperationalError);

		expect(leases.fetchStoredDigests).not.toHaveBeenCalled();
		expect(leases.insertMissing).not.toHaveBeenCalled();
		expect(leases.replaceDataAndRevokeHeld).not.toHaveBeenCalled();
	});

	it('releases the lock inside the transaction after the writes', async () => {
		source.listDesired.mockResolvedValue([spec('a')]);

		await sync.syncKeys(k('a'));

		expect(kinds.releaseSyncLock).toHaveBeenCalledTimes(1);
		expect(kinds.releaseSyncLock).toHaveBeenCalledWith(KIND, roundId(), txCtx);
		expect(leases.insertMissing.mock.invocationCallOrder[0]).toBeLessThan(
			kinds.releaseSyncLock.mock.invocationCallOrder[0],
		);
	});

	it('releases the lock outside the transaction when the write fails', async () => {
		source.listDesired.mockResolvedValue([spec('a')]);
		leases.insertMissing.mockRejectedValue(new Error('write failed'));

		await expect(sync.syncKeys(k('a'))).rejects.toThrow('write failed');

		expect(kinds.releaseSyncLock).toHaveBeenCalledWith(KIND, roundId(), {});
	});

	it('releases the lock when the source fails', async () => {
		source.listDesired.mockRejectedValue(new Error('source failed'));

		await expect(sync.syncKeys(k('a'))).rejects.toThrow('source failed');

		expect(txRunner.run).not.toHaveBeenCalled();
		expect(kinds.releaseSyncLock).toHaveBeenCalledWith(KIND, roundId(), {});
	});

	it('rethrows the original error and logs when the release also fails', async () => {
		source.listDesired.mockResolvedValue([spec('a')]);
		leases.fetchStoredDigests.mockRejectedValue(new Error('read failed'));
		kinds.releaseSyncLock.mockRejectedValue(new Error('release failed'));

		await expect(sync.syncKeys(k('a'))).rejects.toThrow('read failed');

		expect(logger.warn.mock.calls.length + logger.error.mock.calls.length).toBeGreaterThan(0);
	});

	it('ends a round that waits for the lock without writing when stopped', async () => {
		kinds.takeSyncLock.mockResolvedValue(false);
		let settled = false;
		void sync.syncKeys(k('a')).then(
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
			{
				key: { workflowId: 'a' },
				dataHash: hashLeaseData({ name: 'a' }),
				removed: false,
				held: false,
				revoked: false,
			},
			{ key: { workflowId: 'b' }, dataHash: 'stale', removed: false, held: false, revoked: false },
		]);

		await sync.syncKeys(k('a', 'b', 'c'));

		expect(leases.removeOrMarkRemoved).toHaveBeenCalledWith(KIND, k('b'), txCtx);
		expect(leases.removeOrMarkRemoved.mock.invocationCallOrder[0]).toBeLessThan(
			kinds.releaseSyncLock.mock.invocationCallOrder[0],
		);
	});

	it('replaces a removed row that the source has again', async () => {
		source.listDesired.mockResolvedValue([spec('a')]);
		leases.fetchStoredDigests.mockResolvedValue([
			{
				key: { workflowId: 'a' },
				dataHash: hashLeaseData({ name: 'a' }),
				removed: true,
				held: false,
				revoked: false,
			},
		]);

		await sync.syncKeys(k('a'));

		expect(leases.replaceDataAndRevokeHeld).toHaveBeenCalledWith(KIND, [desired('a')], txCtx);
		expect(writtenKeys(leases.insertMissing.mock.calls)).toEqual([]);
	});

	it('inserts a replaced key again when its row was deleted before the update', async () => {
		source.listDesired.mockResolvedValue([spec('a'), spec('b')]);
		leases.fetchStoredDigests.mockResolvedValue([
			{
				key: { workflowId: 'a' },
				dataHash: hashLeaseData({ name: 'a' }),
				removed: true,
				held: false,
				revoked: false,
			},
			{ key: { workflowId: 'b' }, dataHash: 'stale', removed: false, held: false, revoked: false },
		]);
		leases.replaceDataAndRevokeHeld.mockResolvedValue(k('b'));

		await sync.syncKeys(k('a', 'b'));

		expect(leases.insertMissing).toHaveBeenCalledWith(KIND, [desired('a')], txCtx);
		expect(leases.insertMissing.mock.invocationCallOrder[0]).toBeGreaterThan(
			leases.replaceDataAndRevokeHeld.mock.invocationCallOrder[0],
		);
		expect(writtenKeys(leases.insertMissing.mock.calls)).toEqual(['a']);
	});

	describe('metrics', () => {
		const digest = (key: string, held: boolean, revoked = false) => ({
			key: { workflowId: key },
			dataHash: 'stale',
			removed: false,
			held,
			revoked,
		});

		it('counts a committed round as ok and its inserted, revoked and removed rows', async () => {
			source.listDesired.mockResolvedValue([
				spec('new'),
				spec('held'),
				spec('again'),
				spec('free'),
				spec('deleted'),
			]);
			leases.fetchStoredDigests
				.mockResolvedValueOnce([
					digest('held', true),
					digest('again', true, true),
					digest('free', false),
					digest('deleted', true),
					digest('gone-held', true),
					digest('gone-free', false),
					digest('gone-locked', false),
					digest('already-deleted', false),
				])
				.mockResolvedValueOnce([
					digest('held', true, true),
					digest('again', true, true),
					digest('free', false),
					digest('gone-held', true, true),
				]);
			leases.replaceDataAndRevokeHeld.mockResolvedValue(k('held', 'again', 'free'));
			leases.removeOrMarkRemoved.mockResolvedValue({
				deleted: k('gone-free'),
				marked: k('gone-held'),
				skipped: k('gone-locked'),
			});

			await sync.syncKeys(
				k(
					'new',
					'held',
					'again',
					'free',
					'deleted',
					'gone-held',
					'gone-free',
					'gone-locked',
					'already-deleted',
				),
			);

			expect(metrics.recordSyncRound).toHaveBeenCalledTimes(1);
			expect(metrics.recordSyncRound).toHaveBeenCalledWith(KIND, 'ok');
			expect(metrics.recordSyncRows).toHaveBeenCalledTimes(1);
			expect(metrics.recordSyncRows).toHaveBeenCalledWith(KIND, {
				inserted: 2,
				revoked: 2,
				removed: 1,
			});
		});

		it('counts no revoke for a row whose holder released it before the write', async () => {
			source.listDesired.mockResolvedValue([spec('replaced')]);
			leases.fetchStoredDigests
				.mockResolvedValueOnce([digest('replaced', true), digest('marked', true)])
				.mockResolvedValueOnce([digest('replaced', false), digest('marked', false, true)]);
			leases.replaceDataAndRevokeHeld.mockResolvedValue(k('replaced'));
			leases.removeOrMarkRemoved.mockResolvedValue({
				deleted: [],
				marked: k('marked'),
				skipped: [],
			});

			await sync.syncKeys(k('replaced', 'marked'));

			expect(metrics.recordSyncRows).toHaveBeenCalledWith(KIND, {
				inserted: 0,
				revoked: 0,
				removed: 0,
			});
		});

		it('reads the stored rows only once when metrics do not record', async () => {
			(metrics as { recording: boolean }).recording = false;
			source.listDesired.mockResolvedValue([spec('a')]);
			leases.fetchStoredDigests.mockResolvedValue([digest('a', true)]);

			await sync.syncKeys(k('a'));

			expect(leases.fetchStoredDigests).toHaveBeenCalledTimes(1);
		});

		it('counts a round whose lock take throws as failed', async () => {
			kinds.takeSyncLock.mockRejectedValue(new Error('db down'));

			await expect(sync.syncKeys(k('a'))).rejects.toThrow('db down');

			expect(metrics.recordSyncRound).toHaveBeenCalledExactlyOnceWith(KIND, 'failed');
		});

		it('counts a round whose lock is lost as failed and records no rows', async () => {
			source.listDesired.mockResolvedValue([spec('a')]);
			kinds.confirmAndExtendSyncLock.mockResolvedValue(false);

			await expect(sync.syncKeys(k('a'))).rejects.toThrow(OperationalError);

			expect(metrics.recordSyncRound).toHaveBeenCalledTimes(1);
			expect(metrics.recordSyncRound).toHaveBeenCalledWith(KIND, 'failed');
			expect(metrics.recordSyncRows).not.toHaveBeenCalled();
		});

		it('counts a round whose source fails as failed', async () => {
			source.listDesired.mockRejectedValue(new Error('source failed'));

			await expect(sync.syncKeys(k('a'))).rejects.toThrow('source failed');

			expect(metrics.recordSyncRound).toHaveBeenCalledTimes(1);
			expect(metrics.recordSyncRound).toHaveBeenCalledWith(KIND, 'failed');
		});

		it('records no rows when the commit fails after the transaction body', async () => {
			source.listDesired.mockResolvedValue([spec('a')]);
			txRunner.run.mockImplementationOnce(async (_ctx, work) => {
				await work(txCtx);
				throw new Error('commit failed');
			});

			await expect(sync.syncKeys(k('a'))).rejects.toThrow('commit failed');

			expect(metrics.recordSyncRows).not.toHaveBeenCalled();
			expect(metrics.recordSyncRound).toHaveBeenCalledWith(KIND, 'failed');
		});

		it('a round ended by stop counts nothing', async () => {
			kinds.takeSyncLock.mockResolvedValue(false);
			const round = sync.syncKeys(k('a')).catch((error: unknown) => error);
			await vi.advanceTimersByTimeAsync(1000);

			await sync.stop();

			expect(await round).toBeInstanceOf(OperationalError);
			expect(metrics.recordSyncRound).not.toHaveBeenCalled();
		});

		it('counts a round that finds the lock busy for the lock length as lock-busy', async () => {
			kinds.takeSyncLock.mockResolvedValue(false);
			const round = sync.syncKeys(k('a')).catch((error: unknown) => error);

			await vi.advanceTimersByTimeAsync(LOCK_SECONDS * 1000 + 1000);

			expect(await round).toBeInstanceOf(OperationalError);
			expect(metrics.recordSyncRound).toHaveBeenCalledTimes(1);
			expect(metrics.recordSyncRound).toHaveBeenCalledWith(KIND, 'lock-busy');
			expect(source.listDesired).not.toHaveBeenCalled();
		});
	});

	describe('retry list', () => {
		let stored: Set<string>;
		let stuck: Set<string>;

		const runsWith = (key: string) =>
			source.listDesired.mock.calls.filter(([keys]) => namesOf(keys).includes(key)).length;

		beforeEach(() => {
			stored = new Set();
			stuck = new Set();
			leases.fetchStoredDigests.mockImplementation(async (_kind, keys) =>
				keys
					.filter((key) => stored.has(key.workflowId ?? ''))
					.map((key) => ({ key, dataHash: 'stale', removed: false, held: false, revoked: false })),
			);
			leases.removeOrMarkRemoved.mockImplementation(async (_kind, keys) => {
				const marked = keys.filter((key) => stuck.has(key.workflowId ?? ''));
				const deleted = keys.filter(
					(key) => !stuck.has(key.workflowId ?? '') && stored.has(key.workflowId ?? ''),
				);
				for (const key of deleted) stored.delete(key.workflowId ?? '');
				return { deleted, marked, skipped: [] };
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

			await sync.syncKeys(k('x'));

			for (const delayMs of [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000]) {
				await expectRetryAfter('x', delayMs);
			}
		});

		it('resyncs a key from an ordinary round after 1 s when the delay has backed off', async () => {
			stored = new Set(['x']);
			stuck = new Set(['x']);
			await sync.syncKeys(k('x'));
			for (const delayMs of [1000, 2000, 4000]) {
				await expectRetryAfter('x', delayMs);
			}

			stored.add('y');
			stuck.add('y');
			await sync.syncKeys(k('y'));

			await expectRetryAfter('y', 1000);
		});

		it('keeps the backed-off delay when an ordinary round reports a listed key again', async () => {
			stored = new Set(['x']);
			stuck = new Set(['x']);
			await sync.syncKeys(k('x'));
			for (const delayMs of [1000, 2000, 4000]) {
				await expectRetryAfter('x', delayMs);
			}

			await sync.syncKeys(k('x'));

			await expectRetryAfter('x', 8000);
		});

		it('resyncs skipped keys after 1 s', async () => {
			stored = new Set(['x']);
			leases.removeOrMarkRemoved.mockResolvedValueOnce({
				deleted: [],
				marked: [],
				skipped: k('x'),
			});

			await sync.syncKeys(k('x'));

			await expectRetryAfter('x', 1000);
		});

		it('goes back to 1 s when a retry run ends with fewer of its keys on the list', async () => {
			stored = new Set(['x', 'y']);
			stuck = new Set(['x', 'y']);
			await sync.syncKeys(k('x', 'y'));
			await expectRetryAfter('x', 1000);

			stuck.delete('y');
			await expectRetryAfter('x', 2000);

			await expectRetryAfter('x', 1000);
		});

		it('doubles the delay and keeps the keys when a retry run throws', async () => {
			stored = new Set(['x']);
			stuck = new Set(['x']);
			await sync.syncKeys(k('x'));
			leases.fetchStoredDigests.mockRejectedValueOnce(new Error('read failed'));

			await expectRetryAfter('x', 1000);

			await expectRetryAfter('x', 2000);
		});

		it('treats a key added by another round during a retry run as neither shrinking nor staying', async () => {
			stored = new Set(['x']);
			stuck = new Set(['x']);
			await sync.syncKeys(k('x'));
			for (const delayMs of [1000, 2000]) {
				await expectRetryAfter('x', delayMs);
			}

			let openGate!: () => void;
			const gate = new Promise<void>((resolve) => (openGate = resolve));
			source.listDesired.mockImplementation(async (keys) => {
				if (namesOf(keys).includes('x')) await gate;
				return [];
			});
			await vi.advanceTimersByTimeAsync(4000);
			expect(runsWith('x')).toBe(4);

			stored.add('z');
			stuck.add('z');
			await sync.syncKeys(k('z'));
			openGate();
			await vi.advanceTimersByTimeAsync(0);

			await expectRetryAfter('z', 1000);
			await expectRetryAfter('z', 4000);
		});

		it('does not double the delay when another round marks a key the retry run deleted', async () => {
			stored = new Set(['x']);
			stuck = new Set(['x']);
			await sync.syncKeys(k('x'));

			let openGate!: () => void;
			const gate = new Promise<void>((resolve) => (openGate = resolve));
			source.listDesired.mockImplementationOnce(async () => {
				await gate;
				return [];
			});
			await vi.advanceTimersByTimeAsync(1000);
			expect(runsWith('x')).toBe(2);

			await sync.syncKeys(k('x'));
			stuck.delete('x');
			openGate();
			await vi.advanceTimersByTimeAsync(0);
			stuck.add('x');

			await expectRetryAfter('x', 1000);
		});

		it('arms nothing when no key is marked or skipped', async () => {
			stored = new Set(['x']);

			await sync.syncKeys(k('x'));
			await vi.advanceTimersByTimeAsync(120_000);

			expect(source.listDesired).toHaveBeenCalledTimes(1);
		});

		it('logs nothing when stopped while a retry run waits for the lock', async () => {
			stored = new Set(['x']);
			stuck = new Set(['x']);
			await sync.syncKeys(k('x'));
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
			await sync.syncKeys(k('x'));

			await sync.stop();
			await vi.advanceTimersByTimeAsync(120_000);

			expect(source.listDesired).toHaveBeenCalledTimes(1);
		});

		it('resyncs a stored key that a full sync marks after 1 s', async () => {
			stored = new Set(['x']);
			stuck = new Set(['x']);
			source.pageDesired.mockResolvedValue({ specs: [], nextCursor: undefined });
			leases.fetchRefsAfterId.mockResolvedValueOnce(refs('x')).mockResolvedValue([]);
			const running = sync.syncAll();
			await vi.advanceTimersByTimeAsync(300);
			await running;
			const runsAfterFullSync = runsWith('x');

			await vi.advanceTimersByTimeAsync(1000);

			expect(runsWith('x')).toBe(runsAfterFullSync + 1);
		});
	});

	describe('full sync', () => {
		const PAGE = 1000;

		const advanceUntilSettled = async (...calls: Array<Promise<void>>) => {
			let done = false;
			const all = Promise.allSettled(calls).finally(() => {
				done = true;
			});
			for (let step = 0; step < 1000 && !done; step++) await vi.advanceTimersByTimeAsync(100);
			return await all;
		};

		const runSyncAll = async () => {
			const [result] = await advanceUntilSettled(sync.syncAll());
			if (result.status === 'rejected') throw result.reason;
		};

		const settleAll = async (...calls: Array<Promise<void>>) =>
			(await advanceUntilSettled(...calls)).map((result) => result.status);

		beforeEach(() => {
			source.pageDesired.mockResolvedValue({ specs: [], nextCursor: undefined });
			leases.fetchRefsAfterId.mockResolvedValue([]);
		});

		it('counts each page round and each stored-key round as one sync round', async () => {
			source.pageDesired
				.mockResolvedValueOnce({ specs: [spec('a')], nextCursor: 'c1' })
				.mockResolvedValueOnce({ specs: [], nextCursor: undefined });
			leases.fetchRefsAfterId.mockResolvedValueOnce(refs('a'));

			await runSyncAll();

			expect(metrics.recordSyncRound.mock.calls).toEqual([
				[KIND, 'ok'],
				[KIND, 'ok'],
				[KIND, 'ok'],
			]);
		});

		it('writes every page of the source until it has no next cursor without asking listDesired', async () => {
			source.pageDesired
				.mockResolvedValueOnce({ specs: [spec('a')], nextCursor: 'c1' })
				.mockResolvedValueOnce({ specs: [spec('b', { n: 2 }), spec('c')], nextCursor: 'c2' })
				.mockResolvedValueOnce({ specs: [], nextCursor: undefined });
			leases.fetchStoredDigests.mockImplementation(async (_kind, keys) =>
				namesOf(keys).includes('b')
					? [
							{
								key: { workflowId: 'b' },
								dataHash: 'stale',
								removed: false,
								held: false,
								revoked: false,
							},
						]
					: [],
			);

			await runSyncAll();

			expect(source.pageDesired.mock.calls).toEqual([
				[undefined, PAGE],
				['c1', PAGE],
				['c2', PAGE],
			]);
			expect(leases.insertMissing).toHaveBeenCalledWith(KIND, [desired('a')], txCtx);
			expect(writtenKeys(leases.insertMissing.mock.calls)).toEqual(['a', 'c']);
			expect(leases.replaceDataAndRevokeHeld).toHaveBeenCalledWith(
				KIND,
				[desired('b', { n: 2 })],
				txCtx,
			);
			expect(writtenKeys(leases.replaceDataAndRevokeHeld.mock.calls)).toEqual(['b']);
			expect(leases.removeOrMarkRemoved).not.toHaveBeenCalled();
			const firstStoredPage = leases.fetchRefsAfterId.mock.invocationCallOrder[0];
			expect(firstStoredPage).toBeDefined();
			for (const order of source.listDesired.mock.invocationCallOrder) {
				expect(order).toBeGreaterThan(firstStoredPage);
			}
		});

		it('removes the stored keys the source no longer has and keeps the ones it has', async () => {
			source.pageDesired.mockResolvedValue({ specs: [spec('a')], nextCursor: undefined });
			leases.fetchRefsAfterId.mockResolvedValueOnce(refs('a', 'gone')).mockResolvedValue([]);
			source.listDesired.mockImplementation(async (keys) =>
				namesOf(keys).includes('a') ? [spec('a')] : [],
			);
			leases.fetchStoredDigests.mockImplementation(async (_kind, keys) =>
				keys
					.filter((key) => key.workflowId === 'a' || key.workflowId === 'gone')
					.map((key) => ({
						key,
						dataHash: hashLeaseData({ name: key.workflowId }),
						removed: false,
						held: false,
						revoked: false,
					})),
			);

			await runSyncAll();

			expect(leases.fetchRefsAfterId).toHaveBeenCalledWith(KIND, undefined, PAGE, {});
			expect(namesOf(source.listDesired.mock.calls[0][0]).sort()).toEqual(['a', 'gone']);
			expect(leases.removeOrMarkRemoved).toHaveBeenCalledWith(KIND, k('gone'), txCtx);
			const removed = leases.removeOrMarkRemoved.mock.calls.flatMap(([, keys]) => namesOf(keys));
			expect(removed).not.toContain('a');
		});

		it('pages the stored keys from the last ID of each full page until a short page', async () => {
			const fullPage = refs(
				...Array.from({ length: PAGE }, (_, index) => `key-${String(index).padStart(4, '0')}`),
			);
			leases.fetchRefsAfterId
				.mockResolvedValueOnce(fullPage)
				.mockResolvedValueOnce([{ id: PAGE + 1, key: { workflowId: 'key-1000' } }]);

			await runSyncAll();

			expect(leases.fetchRefsAfterId.mock.calls).toEqual([
				[KIND, undefined, PAGE, {}],
				[KIND, PAGE, PAGE, {}],
			]);
		});

		it('rejects with an unexpected error naming the kind when the source cursor does not advance', async () => {
			source.pageDesired.mockResolvedValue({ specs: [spec('a')], nextCursor: 'c1' });

			const outcome = runSyncAll();

			await expect(outcome).rejects.toThrow(UnexpectedError);
			await expect(outcome).rejects.toThrow(KIND);
			expect(source.pageDesired.mock.calls).toEqual([
				[undefined, PAGE],
				['c1', PAGE],
			]);
			expect(leases.fetchRefsAfterId).not.toHaveBeenCalled();
		});

		it('writes a key the source added during a full sync before a call made then resolves', async () => {
			let specs = [spec('a')];
			source.pageDesired.mockImplementation(async () => ({ specs, nextCursor: undefined }));

			const first = sync.syncAll();
			await vi.advanceTimersByTimeAsync(0);
			expect(source.pageDesired).toHaveBeenCalledTimes(1);
			specs = [spec('a'), spec('k')];
			const second = sync.syncAll();

			expect(await settleAll(first, second)).toEqual(['fulfilled', 'fulfilled']);
			expect(writtenKeys(leases.insertMissing.mock.calls)).toContain('k');
		});

		it('runs one more full sync for the calls made during a run and another for a call made after it starts', async () => {
			const first = sync.syncAll();
			await vi.advanceTimersByTimeAsync(0);
			const second = sync.syncAll();
			const third = sync.syncAll();
			for (let step = 0; step < 100 && source.pageDesired.mock.calls.length < 2; step++) {
				await vi.advanceTimersByTimeAsync(100);
			}
			expect(source.pageDesired).toHaveBeenCalledTimes(2);
			const fourth = sync.syncAll();

			expect(await settleAll(first, second, third, fourth)).toEqual([
				'fulfilled',
				'fulfilled',
				'fulfilled',
				'fulfilled',
			]);
			expect(source.pageDesired).toHaveBeenCalledTimes(3);
			expect(leases.fetchRefsAfterId).toHaveBeenCalledTimes(3);
		});

		it('runs the queued full sync after the run in flight fails', async () => {
			source.pageDesired.mockRejectedValueOnce(new Error('source down'));

			const first = sync.syncAll();
			const second = sync.syncAll();

			expect(await settleAll(first, second)).toEqual(['rejected', 'fulfilled']);
			expect(source.pageDesired).toHaveBeenCalledTimes(2);
		});

		it('rejects a queued full sync when stopped before it starts', async () => {
			const first = sync.syncAll();
			await vi.advanceTimersByTimeAsync(0);
			const second = sync.syncAll();

			await sync.stop();

			expect(await settleAll(first, second)).toEqual(['rejected', 'rejected']);
			expect(source.pageDesired).toHaveBeenCalledTimes(1);
		});

		it('takes and releases the lock once for each page', async () => {
			source.pageDesired
				.mockResolvedValueOnce({ specs: [spec('a')], nextCursor: 'c1' })
				.mockResolvedValueOnce({ specs: [spec('b')], nextCursor: undefined });
			leases.fetchRefsAfterId.mockResolvedValueOnce(refs('a', 'b'));

			await runSyncAll();

			const takes = kinds.takeSyncLock.mock.invocationCallOrder;
			const releases = kinds.releaseSyncLock.mock.invocationCallOrder;
			expect(takes).toHaveLength(3);
			expect(releases).toHaveLength(3);
			for (let round = 0; round < 3; round++) {
				expect(takes[round]).toBeLessThan(releases[round]);
				if (round > 0) expect(releases[round - 1]).toBeLessThan(takes[round]);
			}
		});

		it.each([
			[0, 100],
			[1, 300],
		])('with random %s waits %s ms between rounds', async (random, pause) => {
			vi.spyOn(Math, 'random').mockReturnValue(random);
			source.pageDesired
				.mockResolvedValueOnce({ specs: [spec('a')], nextCursor: 'c1' })
				.mockResolvedValueOnce({ specs: [spec('b')], nextCursor: undefined });

			const running = sync.syncAll();
			await vi.advanceTimersByTimeAsync(0);
			expect(kinds.takeSyncLock).toHaveBeenCalledTimes(1);

			await vi.advanceTimersByTimeAsync(pause - 1);
			expect(kinds.takeSyncLock).toHaveBeenCalledTimes(1);

			await vi.advanceTimersByTimeAsync(1);
			expect(kinds.takeSyncLock).toHaveBeenCalledTimes(2);

			await vi.advanceTimersByTimeAsync(1000);
			await running;
		});

		it('ends a full sync stopped between rounds without another round or a warning', async () => {
			source.pageDesired
				.mockResolvedValueOnce({ specs: [spec('a')], nextCursor: 'c1' })
				.mockResolvedValueOnce({ specs: [spec('b')], nextCursor: undefined });
			const running = sync.syncAll().then(
				() => 'resolved',
				() => 'rejected',
			);
			await vi.advanceTimersByTimeAsync(0);
			expect(kinds.takeSyncLock).toHaveBeenCalledTimes(1);

			await sync.stop();
			await vi.advanceTimersByTimeAsync(1000);

			expect(await running).toBe('rejected');
			expect(kinds.takeSyncLock).toHaveBeenCalledTimes(1);
			expect(source.pageDesired).toHaveBeenCalledTimes(1);
			expect(leases.fetchRefsAfterId).not.toHaveBeenCalled();
			expect(logger.warn).not.toHaveBeenCalled();
		});

		it('ends a full sync on stop while a source page read never returns', async () => {
			source.pageDesired.mockReturnValue(new Promise(() => {}));
			const running = sync.syncAll().then(
				() => 'resolved',
				() => 'rejected',
			);
			await vi.advanceTimersByTimeAsync(0);
			expect(source.pageDesired).toHaveBeenCalledTimes(1);

			await sync.stop();

			expect(await running).toBe('rejected');
			expect(txRunner.run).not.toHaveBeenCalled();
			expect(metrics.recordSyncRound).not.toHaveBeenCalled();
		});

		it('rejects a full sync after stop', async () => {
			await sync.stop();

			await expect(sync.syncAll()).rejects.toThrow(OperationalError);
			expect(source.pageDesired).not.toHaveBeenCalled();
			expect(kinds.takeSyncLock).not.toHaveBeenCalled();
		});
	});

	it('ends a sync on stop while a source read never returns', async () => {
		source.listDesired.mockReturnValue(new Promise(() => {}));
		const running = sync.syncKeys(k('a')).then(
			() => 'resolved',
			() => 'rejected',
		);
		await vi.advanceTimersByTimeAsync(0);
		expect(source.listDesired).toHaveBeenCalledTimes(1);

		await sync.stop();

		expect(await running).toBe('rejected');
		expect(txRunner.run).not.toHaveBeenCalled();
		expect(metrics.recordSyncRound).not.toHaveBeenCalled();
	});

	it('does not read the source when stopped while the lock is taken', async () => {
		kinds.takeSyncLock.mockImplementation(async () => {
			void sync.stop();
			return true;
		});

		await expect(sync.syncKeys(k('a'))).rejects.toThrow(OperationalError);
		expect(source.listDesired).not.toHaveBeenCalled();
	});

	it('rejects a sync after stop', async () => {
		await sync.stop();

		await expect(sync.syncKeys(k('a'))).rejects.toThrow(OperationalError);
		expect(kinds.takeSyncLock).not.toHaveBeenCalled();
		expect(leases.insertMissing).not.toHaveBeenCalled();
	});
});
