import type { Logger } from '@n8n/backend-common';
import type { LeasesConfig } from '@n8n/config';
import type {
	LeaseKindRepository,
	LeaseRepository,
	LeaseSessionRepository,
	NewLeaseSession,
	TransactionRunner,
} from '@n8n/db';
import { UnexpectedError } from '@n8n/errors';
import { InvalidLeaseKindOptionsError } from '@n8n/leases';
import type { LeaseKindOptions, LeaseSource } from '@n8n/leases';
import { mock } from 'vitest-mock-extended';

import { DatabaseLeaseProvider } from '../database-lease-provider';
import { LeaseClaimer } from '../lease-claimer';
import { LeaseKindSync } from '../lease-kind-sync';
import { LeaseSessionManager } from '../lease-session-manager';
import type { SessionClock } from '../lease-session-manager';

describe('DatabaseLeaseProvider', () => {
	const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
	const config = mock<LeasesConfig>({
		leaseSeconds: 20,
		renewSeconds: 5,
		marginSeconds: 5,
		claimPollMs: 2000,
		claimBatch: 25,
		backoffBaseSeconds: 5,
		backoffMaxSeconds: 300,
		syncLockSeconds: 30,
	});
	const options: LeaseKindOptions = { startTimeoutSeconds: 60, maxFailedStarts: 5 };
	const hold = async () => {};

	let kinds: ReturnType<typeof mock<LeaseKindRepository>>;
	let sessions: ReturnType<typeof mock<LeaseSessionRepository>>;
	let leases: ReturnType<typeof mock<LeaseRepository>>;
	let txRunner: ReturnType<typeof mock<TransactionRunner>>;
	let provider: DatabaseLeaseProvider;

	const insertedSessions = () =>
		sessions.insertSession.mock.calls.map(([inserted]: [NewLeaseSession, unknown]) => inserted);

	beforeEach(() => {
		vi.useFakeTimers();
		const clock: SessionClock = { monotonicMs: () => Date.now(), wallMs: () => 1_800_000_000_000 };
		kinds = mock<LeaseKindRepository>();
		kinds.insertIfMissing.mockResolvedValue();
		sessions = mock<LeaseSessionRepository>();
		sessions.insertSession.mockResolvedValue();
		sessions.renewLive.mockResolvedValue(true);
		sessions.deleteSession.mockResolvedValue();
		leases = mock<LeaseRepository>();
		leases.existsClaimable.mockResolvedValue(false);
		leases.findHeldBySession.mockResolvedValue([]);
		txRunner = mock<TransactionRunner>();
		provider = new DatabaseLeaseProvider({
			config,
			kinds,
			sessions,
			leases,
			txRunner,
			hostId: 'host-1',
			bootId: 'boot-1',
			clock,
			logger: mock<Logger>(),
		});
	});

	afterEach(async () => {
		await provider.stop().catch(() => {});
		vi.restoreAllMocks();
		vi.clearAllTimers();
		vi.useRealTimers();
	});

	it.each([7, 19, 2_147_484])(
		'rejects a kind whose lease length of %s seconds breaks a timing rule, and starts no session',
		async (leaseSeconds) => {
			await expect(
				provider.registerHolder('test-kind', { ...options, leaseSeconds }, hold),
			).rejects.toThrow(InvalidLeaseKindOptionsError);
			await vi.advanceTimersByTimeAsync(10_000);

			expect(sessions.insertSession).not.toHaveBeenCalled();
			expect(vi.getTimerCount()).toBe(0);
		},
	);

	it('gives the timing rule a rejected lease length breaks as the cause', async () => {
		await expect(
			provider.registerHolder('test-kind', { ...options, leaseSeconds: 19 }, hold),
		).rejects.toMatchObject({
			cause: expect.objectContaining({
				message: expect.stringContaining(
					'N8N_LEASES_RENEW_SECONDS must be at most 4 seconds, which is the leaseSeconds option of lease kind "test-kind" (19) minus N8N_LEASES_MARGIN_SECONDS (5), divided by three, got 5',
				),
			}),
		});
	});

	it('rejects the registration and keeps no session when the first session insert fails', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(1);
		sessions.insertSession.mockRejectedValueOnce(new Error('database unavailable'));

		await expect(provider.registerHolder('test-kind', options, hold)).rejects.toThrow(
			'database unavailable',
		);
		await vi.advanceTimersByTimeAsync(3 * 5 * 1000 * 1.1);

		expect(sessions.insertSession).toHaveBeenCalledTimes(1);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('starts a session with the retried lease length when a failed registration is retried', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		sessions.insertSession.mockRejectedValueOnce(new Error('database unavailable'));
		await expect(provider.registerHolder('test-kind', options, hold)).rejects.toThrow(
			'database unavailable',
		);

		await expect(
			provider.registerHolder('test-kind', { ...options, leaseSeconds: 30 }, hold),
		).resolves.toBeUndefined();
		await vi.advanceTimersByTimeAsync(2 * 5 * 1000);

		const [, inserted] = insertedSessions();
		expect(sessions.insertSession).toHaveBeenCalledTimes(2);
		expect(inserted.leaseDurationSeconds).toBe(30);
		expect(sessions.renewLive).toHaveBeenCalledTimes(2);
		for (const [id, leaseSeconds] of sessions.renewLive.mock.calls) {
			expect(id).toBe(inserted.id);
			expect(leaseSeconds).toBe(30);
		}
	});

	it('waits on stop for the delete of a session that a failed registration left', async () => {
		let finishInsert!: () => void;
		sessions.insertSession.mockImplementationOnce(
			async () => await new Promise<void>((resolve) => (finishInsert = resolve)),
		);
		const registering = expect(provider.registerHolder('test-kind', options, hold)).rejects.toThrow(
			'did not finish within the lease length',
		);
		await vi.advanceTimersByTimeAsync(20 * 1000);
		await registering;

		let finishDelete!: () => void;
		sessions.deleteSession.mockImplementationOnce(
			async () => await new Promise<void>((resolve) => (finishDelete = resolve)),
		);
		let stopped = false;
		const stopping = provider.stop().then(() => {
			stopped = true;
		});
		finishInsert();
		await vi.advanceTimersByTimeAsync(0);

		const [inserted] = insertedSessions();
		expect(sessions.deleteSession).toHaveBeenCalledWith(inserted.id, {});
		expect(stopped).toBe(false);

		finishDelete();
		await stopping;
		expect(stopped).toBe(true);
	});

	it('starts no session for a kind that registers after stop', async () => {
		await provider.stop();

		await expect(provider.registerHolder('test-kind', options, hold)).resolves.toBeUndefined();
		await vi.advanceTimersByTimeAsync(10_000);

		expect(sessions.insertSession).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('syncs the keys of a registered kind with the source registered for it', async () => {
		const source = mock<LeaseSource>();
		source.listDesired.mockResolvedValue([{ key: 'a', data: { name: 'a' } }]);
		kinds.takeSyncLock.mockResolvedValue(true);
		kinds.confirmSyncLock.mockResolvedValue(true);
		kinds.releaseSyncLock.mockResolvedValue();
		leases.findDigests.mockResolvedValue([]);
		leases.insertNew.mockResolvedValue();
		txRunner.run.mockImplementation(async (ctx, work) => await work(ctx));
		provider.registerSource('test-kind', source);
		await provider.registerHolder('test-kind', options, hold);

		await provider.sync('test-kind', ['a']);

		expect(source.listDesired).toHaveBeenCalledWith(['a']);
		expect(leases.insertNew).toHaveBeenCalledWith(
			'test-kind',
			[expect.objectContaining({ key: 'a', data: { name: 'a' } })],
			expect.anything(),
		);
	});

	it('runs the sync of the kind for the given keys', async () => {
		const syncKeys = vi.spyOn(LeaseKindSync.prototype, 'syncKeys').mockResolvedValue();
		provider.registerSource('kind-a', mock<LeaseSource>());
		provider.registerSource('kind-b', mock<LeaseSource>());
		await provider.registerHolder('kind-a', options, hold);
		await provider.registerHolder('kind-b', options, hold);

		await provider.sync('kind-b', ['x', 'y']);

		expect(syncKeys).toHaveBeenCalledTimes(1);
		expect(syncKeys).toHaveBeenCalledWith(['x', 'y']);
		expect(syncKeys.mock.contexts[0]).toBeInstanceOf(LeaseKindSync);
	});

	it('rejects a sync of an unknown kind with an unexpected error', async () => {
		await expect(provider.sync('unknown-kind', ['a'])).rejects.toThrow(UnexpectedError);
	});

	it('rejects a sync of a registered kind without keys', async () => {
		provider.registerSource('test-kind', mock<LeaseSource>());
		await provider.registerHolder('test-kind', options, hold);

		await expect(provider.sync('test-kind')).rejects.toThrow(UnexpectedError);
	});

	it('stops the sync of each kind on stop', async () => {
		const stopSync = vi.spyOn(LeaseKindSync.prototype, 'stop');
		provider.registerSource('kind-a', mock<LeaseSource>());
		provider.registerSource('kind-b', mock<LeaseSource>());
		await provider.registerHolder('kind-a', options, hold);
		await provider.registerHolder('kind-b', options, hold);

		await provider.stop();

		expect(stopSync).toHaveBeenCalledTimes(2);
	});

	it('rejects status with an unexpected error', async () => {
		await expect(provider.status('test-kind', ['a'])).rejects.toThrow(UnexpectedError);
	});

	it('inserts each session with a new id, the kind, the host, the boot and the lease length', async () => {
		await provider.registerHolder('kind-a', { ...options, leaseSeconds: 30 }, hold);
		await provider.registerHolder('kind-b', options, hold);

		const [first, second] = insertedSessions();
		expect(first).toEqual({
			id: expect.stringMatching(UUID_PATTERN),
			leaseKind: 'kind-a',
			hostId: 'host-1',
			bootId: 'boot-1',
			leaseDurationSeconds: 30,
		});
		expect(second).toEqual({
			id: expect.stringMatching(UUID_PATTERN),
			leaseKind: 'kind-b',
			hostId: 'host-1',
			bootId: 'boot-1',
			leaseDurationSeconds: 20,
		});
		expect(second.id).not.toBe(first.id);
	});

	it('sets the claimer as the session listener before the manager starts', async () => {
		const setListener = vi.spyOn(LeaseSessionManager.prototype, 'setListener');
		const start = vi.spyOn(LeaseSessionManager.prototype, 'start');

		await provider.registerHolder('test-kind', options, hold);

		expect(setListener).toHaveBeenCalledTimes(1);
		expect(setListener.mock.calls[0][0]).toBeInstanceOf(LeaseClaimer);
		expect(setListener.mock.invocationCallOrder[0]).toBeLessThan(start.mock.invocationCallOrder[0]);
	});

	it('lets the claimer poll for the first session of the kind', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);

		await provider.registerHolder('test-kind', options, hold);
		await vi.advanceTimersByTimeAsync(5 * 1000 + 2000 * 1.2);

		const [inserted] = insertedSessions();
		expect(leases.existsClaimable).toHaveBeenCalledWith(
			expect.objectContaining({ leaseKind: 'test-kind', ownSessionId: inserted.id }),
			{},
		);
	});

	it('stops the claimer and keeps no claimer for a kind whose first session fails to insert', async () => {
		const stopClaimer = vi.spyOn(LeaseClaimer.prototype, 'stop');
		sessions.insertSession.mockRejectedValueOnce(new Error('database unavailable'));

		await expect(provider.registerHolder('test-kind', options, hold)).rejects.toThrow(
			'database unavailable',
		);
		await vi.advanceTimersByTimeAsync(10_000);

		expect(stopClaimer).toHaveBeenCalledTimes(1);
		expect(Reflect.get(provider, 'claimers')).toEqual(new Map());
		expect(leases.existsClaimable).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('stops the claimers before the session managers', async () => {
		const stopClaimer = vi.spyOn(LeaseClaimer.prototype, 'stop');
		const stopManager = vi.spyOn(LeaseSessionManager.prototype, 'stop');
		await provider.registerHolder('kind-a', options, hold);
		await provider.registerHolder('kind-b', options, hold);

		await provider.stop();

		expect(stopClaimer).toHaveBeenCalledTimes(2);
		expect(stopManager).toHaveBeenCalledTimes(2);
		expect(Math.max(...stopClaimer.mock.invocationCallOrder)).toBeLessThan(
			Math.min(...stopManager.mock.invocationCallOrder),
		);
	});

	it('waits for a claimer to stop before it stops its session manager', async () => {
		let finishClaimerStop!: () => void;
		vi.spyOn(LeaseClaimer.prototype, 'stop').mockImplementation(
			async () => await new Promise<void>((resolve) => (finishClaimerStop = resolve)),
		);
		const stopManager = vi.spyOn(LeaseSessionManager.prototype, 'stop');
		await provider.registerHolder('test-kind', options, hold);

		const stopping = provider.stop();
		await vi.advanceTimersByTimeAsync(0);
		expect(stopManager).not.toHaveBeenCalled();

		finishClaimerStop();
		await stopping;
		expect(stopManager).toHaveBeenCalledTimes(1);
	});
});
