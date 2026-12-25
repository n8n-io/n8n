import type { Logger } from '@n8n/backend-common';
import type { LeasesConfig } from '@n8n/config';
import type {
	LeaseKindRepository,
	LeaseRepository,
	LeaseSessionRepository,
	NewLeaseSession,
	TransactionRunner,
} from '@n8n/db';
import { OperationalError, UnexpectedError } from '@n8n/errors';
import { InvalidLeaseKindOptionsError } from '@n8n/leases';
import type { LeaseKindName, LeaseKindOptions, LeaseMetrics, LeaseSource } from '@n8n/leases';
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
		renewJitterRatio: 0.1,
		marginSeconds: 5,
		claimPollMs: 2000,
		claimPollJitterRatio: 0.2,
		claimBatch: 25,
		heldLeaseCheckTimeoutMs: 4000,
		backoffBaseSeconds: 5,
		backoffMaxSeconds: 300,
		syncLockSeconds: 30,
		fullPassSeconds: 300,
		handoverSeconds: 30,
		disarmGraceSeconds: 10,
		shutdownGraceSeconds: 10,
	});
	const options: LeaseKindOptions = { startTimeoutSeconds: 60, maxFailedStarts: 5 };
	const hold = async () => {};

	let kinds: ReturnType<typeof mock<LeaseKindRepository>>;
	let sessions: ReturnType<typeof mock<LeaseSessionRepository>>;
	let leases: ReturnType<typeof mock<LeaseRepository>>;
	let txRunner: ReturnType<typeof mock<TransactionRunner>>;
	let logger: ReturnType<typeof mock<Logger>>;
	let metrics: ReturnType<typeof mock<LeaseMetrics>>;
	let provider: DatabaseLeaseProvider;

	const sourceWithWorkingSync = () => {
		const source = mock<LeaseSource>();
		source.pageDesired.mockResolvedValue({ specs: [], nextCursor: undefined });
		source.listDesired.mockResolvedValue([]);
		kinds.takeSyncLock.mockResolvedValue(true);
		kinds.confirmAndExtendSyncLock.mockResolvedValue(true);
		kinds.releaseSyncLock.mockResolvedValue();
		leases.fetchStoredDigests.mockResolvedValue([]);
		leases.insertMissing.mockResolvedValue();
		leases.fetchRefsAfterId.mockResolvedValue([]);
		txRunner.run.mockImplementation(async (ctx, work) => await work(ctx));
		return source;
	};

	const insertedSessions = () =>
		sessions.insertSession.mock.calls.map(([inserted]: [NewLeaseSession, unknown]) => inserted);

	beforeEach(() => {
		vi.useFakeTimers();
		const clock: SessionClock = { monotonicMs: () => 0, wallMs: () => 1_800_000_000_000 };
		kinds = mock<LeaseKindRepository>();
		kinds.insertIfMissing.mockResolvedValue();
		sessions = mock<LeaseSessionRepository>();
		sessions.insertSession.mockResolvedValue();
		sessions.renewLive.mockResolvedValue(true);
		sessions.deleteSession.mockResolvedValue();
		leases = mock<LeaseRepository>();
		leases.hasClaimableWithoutLocking.mockResolvedValue(false);
		leases.fetchHeldIdsAndTokens.mockResolvedValue([]);
		txRunner = mock<TransactionRunner>();
		logger = mock<Logger>();
		metrics = mock<LeaseMetrics>({ recording: false });
		provider = new DatabaseLeaseProvider({
			config,
			kinds,
			sessions,
			leases,
			txRunner,
			hostId: 'host-1',
			bootId: 'boot-1',
			clock,
			logger,
			metrics,
		});
	});

	afterEach(async () => {
		await provider.stop().catch(() => {});
		vi.restoreAllMocks();
		vi.clearAllTimers();
		vi.useRealTimers();
	});

	it.each([7, 19, 31, 2_147_484])(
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

	it('rejects a kind whose start timeout is above the timer limit, and starts no session', async () => {
		await expect(
			provider.registerHolder('test-kind', { ...options, startTimeoutSeconds: 2_147_484 }, hold),
		).rejects.toThrow(InvalidLeaseKindOptionsError);
		await vi.advanceTimersByTimeAsync(10_000);

		expect(sessions.insertSession).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});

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

	it('rejects a sync of a kind that registers after stop with an operational error', async () => {
		await provider.stop();
		provider.registerSource('test-kind', mock<LeaseSource>());
		await provider.registerHolder('test-kind', options, hold);

		await expect(provider.sync('test-kind', [{ workflowId: 'a' }])).rejects.toThrow(
			OperationalError,
		);
	});

	it('syncs the keys of a registered kind with the source registered for it', async () => {
		const source = mock<LeaseSource>();
		source.listDesired.mockResolvedValue([{ key: { workflowId: 'a' }, data: { name: 'a' } }]);
		kinds.takeSyncLock.mockResolvedValue(true);
		kinds.confirmAndExtendSyncLock.mockResolvedValue(true);
		kinds.releaseSyncLock.mockResolvedValue();
		leases.fetchStoredDigests.mockResolvedValue([]);
		leases.insertMissing.mockResolvedValue();
		txRunner.run.mockImplementation(async (ctx, work) => await work(ctx));
		const otherSource = mock<LeaseSource>();
		provider.registerSource('test-kind', source);
		provider.registerSource('other-kind', otherSource);
		await provider.registerHolder('test-kind', options, hold);
		await provider.registerHolder('other-kind', options, hold);

		await provider.sync('test-kind', [{ workflowId: 'a' }]);

		expect(source.listDesired).toHaveBeenCalledWith([{ workflowId: 'a' }]);
		expect(otherSource.listDesired).not.toHaveBeenCalled();
		expect(leases.insertMissing).toHaveBeenCalledWith(
			'test-kind',
			[expect.objectContaining({ key: { workflowId: 'a' }, data: { name: 'a' } })],
			expect.anything(),
		);
	});

	it('rejects a sync of an unknown kind with an unexpected error', async () => {
		await expect(
			provider.sync('unknown-kind' as LeaseKindName, [{ workflowId: 'a' }]),
		).rejects.toThrow(UnexpectedError);
	});

	it('pages the source on a sync of a registered kind without keys', async () => {
		const source = sourceWithWorkingSync();
		provider.registerSource('test-kind', source);
		await provider.registerHolder('test-kind', options, hold);
		await vi.advanceTimersByTimeAsync(1000);
		source.pageDesired.mockClear();

		const syncing = expect(provider.sync('test-kind')).resolves.toBeUndefined();
		await vi.advanceTimersByTimeAsync(1000);
		await syncing;

		expect(source.pageDesired).toHaveBeenCalledWith(undefined, 1000);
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

	it('maps the status rows of a registered kind with its maxFailedStarts', async () => {
		const EXHAUSTED = {
			key: { workflowId: 'a' },
			state: 'failing',
			detail: 'exhausted',
			attempts: 5,
			lastError: null,
			holder: null,
			fencingToken: 1,
		};
		leases.fetchStatusRows.mockResolvedValue([
			{
				key: { workflowId: 'a' },
				fencingToken: 1,
				failedStartAttempts: 5,
				lastError: null,
				ready: false,
				revoked: false,
				holderHostId: null,
				holderLive: false,
			},
		]);
		await provider.registerHolder('test-kind', { ...options, maxFailedStarts: 5 }, hold);

		const statuses = await provider.status('test-kind', [{ workflowId: 'a' }]);

		expect(statuses).toEqual([EXHAUSTED]);
		expect(leases.fetchStatusRows).toHaveBeenCalledWith(
			'test-kind',
			[{ workflowId: 'a' }],
			expect.anything(),
		);
	});

	it('reads each requested key once', async () => {
		leases.fetchStatusRows.mockResolvedValue([]);
		await provider.registerHolder('test-kind', options, hold);

		await provider.status('test-kind', [{ workflowId: 'a' }, { workflowId: 'a' }]);

		expect(leases.fetchStatusRows).toHaveBeenCalledWith(
			'test-kind',
			[{ workflowId: 'a' }],
			expect.anything(),
		);
	});

	it('rejects status with an operational error for a kind it skipped after stop', async () => {
		await provider.stop();
		await provider.registerHolder('test-kind', options, hold);

		await expect(provider.status('test-kind', [{ workflowId: 'a' }])).rejects.toThrow(
			OperationalError,
		);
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

	it('reads the database server version once for all kinds', async () => {
		leases.readPostgresServerVersion.mockResolvedValue(170000);

		await provider.registerHolder('kind-a', options, hold);
		await provider.registerHolder('kind-b', options, hold);

		expect(leases.readPostgresServerVersion).toHaveBeenCalledTimes(1);
		expect(leases.readPostgresServerVersion).toHaveBeenCalledWith({});
	});

	it('gives the claimer a transaction bound from the lease length and margin on Postgres 17 and later', async () => {
		leases.readPostgresServerVersion.mockResolvedValue(170000);

		await provider.registerHolder('test-kind', { ...options, leaseSeconds: 30 }, hold);

		const claimer = Reflect.get(provider, 'claimers').get('test-kind');
		expect(Reflect.get(claimer, 'deps').fenceBound).toEqual({
			type: 'transaction',
			timeoutMs: (30 - 5) * 1000,
		});
	});

	it('reads the server version again after a failed read', async () => {
		leases.readPostgresServerVersion
			.mockRejectedValueOnce(new Error('database unavailable'))
			.mockResolvedValue(170000);

		await expect(provider.registerHolder('test-kind', options, hold)).rejects.toThrow(
			'database unavailable',
		);
		await expect(provider.registerHolder('test-kind', options, hold)).resolves.toBeUndefined();

		expect(leases.readPostgresServerVersion).toHaveBeenCalledTimes(2);
		expect(sessions.insertSession).toHaveBeenCalledTimes(1);
	});

	it('starts no session when stop runs while the server version read is pending', async () => {
		let resolveVersion!: (version: number) => void;
		leases.readPostgresServerVersion.mockReturnValue(
			new Promise<number>((resolve) => (resolveVersion = resolve)),
		);
		const start = vi.spyOn(LeaseSessionManager.prototype, 'start');

		const registering = provider.registerHolder('test-kind', options, hold);
		await provider.stop();
		resolveVersion(170000);

		await expect(registering).resolves.toBeUndefined();
		await vi.advanceTimersByTimeAsync(10_000);
		expect(start).not.toHaveBeenCalled();
		expect(sessions.insertSession).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('rejects each registration after one lease length while one server version read stays pending', async () => {
		leases.readPostgresServerVersion.mockReturnValue(new Promise<number>(() => {}));

		const outcomes: unknown[] = [];
		for (const kind of ['kind-a', 'kind-b'] as const) {
			let outcome: unknown = 'pending';
			const registering = provider.registerHolder(kind, options, hold).then(
				() => (outcome = 'resolved'),
				(error: unknown) => (outcome = error),
			);
			await vi.advanceTimersByTimeAsync(config.leaseSeconds * 1000 - 1);
			outcomes.push(outcome);
			await vi.advanceTimersByTimeAsync(1);
			await registering;
			outcomes.push(outcome);
		}

		expect(outcomes).toEqual([
			'pending',
			expect.any(OperationalError),
			'pending',
			expect.any(OperationalError),
		]);
		expect(leases.readPostgresServerVersion).toHaveBeenCalledTimes(1);
	});

	it('reads the server version again when a read that a registration gave up on fails', async () => {
		let failVersion!: (error: Error) => void;
		leases.readPostgresServerVersion
			.mockReturnValueOnce(new Promise<number>((_, reject) => (failVersion = reject)))
			.mockResolvedValue(170000);

		const registering = expect(provider.registerHolder('test-kind', options, hold)).rejects.toThrow(
			OperationalError,
		);
		await vi.advanceTimersByTimeAsync(config.leaseSeconds * 1000);
		await registering;
		failVersion(new Error('database unavailable'));
		await vi.advanceTimersByTimeAsync(0);

		await expect(provider.registerHolder('test-kind', options, hold)).resolves.toBeUndefined();
	});

	it('ends a registration without a session when stop runs and the server version read stays pending', async () => {
		leases.readPostgresServerVersion.mockReturnValue(new Promise<number>(() => {}));

		const registering = provider.registerHolder('test-kind', options, hold);
		await provider.stop();

		await expect(registering).resolves.toBeUndefined();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('passes the session events of a kind with a source to the claimer', async () => {
		const setListener = vi.spyOn(LeaseSessionManager.prototype, 'setListener');
		const started = vi
			.spyOn(LeaseClaimer.prototype, 'onSessionStarted')
			.mockImplementation(() => {});
		const renewed = vi
			.spyOn(LeaseClaimer.prototype, 'onSessionRenewed')
			.mockImplementation(() => {});
		const lost = vi.spyOn(LeaseClaimer.prototype, 'onSessionLost').mockImplementation(() => {});
		provider.registerSource('test-kind', sourceWithWorkingSync());

		await provider.registerHolder('test-kind', options, hold);
		await vi.advanceTimersByTimeAsync(1000);
		const [listener] = setListener.mock.calls[0];
		listener.onSessionRenewed('session-1');
		listener.onSessionLost('session-1');

		expect(started).toHaveBeenCalledTimes(1);
		expect(renewed).toHaveBeenCalledWith('session-1');
		expect(lost).toHaveBeenCalledWith('session-1');
	});

	it('runs the startup sync when the claimer throws on session start', async () => {
		vi.spyOn(LeaseClaimer.prototype, 'onSessionStarted').mockImplementation(() => {
			throw new Error('claimer failed');
		});
		const source = sourceWithWorkingSync();
		provider.registerSource('test-kind', source);

		await provider.registerHolder('test-kind', options, hold);
		await vi.advanceTimersByTimeAsync(1000);

		expect(source.pageDesired).toHaveBeenCalledTimes(1);
	});

	it('lets the claimer poll for the first session of the kind', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);

		await provider.registerHolder('test-kind', options, hold);
		await vi.advanceTimersByTimeAsync(2000 * 1.2);

		const [inserted] = insertedSessions();
		expect(leases.hasClaimableWithoutLocking).toHaveBeenCalledWith(
			expect.objectContaining({ leaseKind: 'test-kind', claimingSessionId: inserted.id }),
			expect.any(Number),
			{},
		);
	});

	it('reports the held leases of the kind through the lease metrics', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);

		await provider.registerHolder('test-kind', options, hold);
		await vi.advanceTimersByTimeAsync(2000 * 1.2);

		expect(metrics.setLeasesHeld).toHaveBeenCalledWith('test-kind', 0);
	});

	it('reports a lost session of the kind through the lease metrics', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		sessions.renewLive.mockResolvedValue(false);

		await provider.registerHolder('test-kind', options, hold);
		await vi.advanceTimersByTimeAsync(5 * 1000 * 1.1);

		expect(metrics.recordSessionLost).toHaveBeenCalledWith('test-kind');
	});

	it('stops the claimer and keeps no claimer for a kind whose first session fails to insert', async () => {
		const stopClaimer = vi.spyOn(LeaseClaimer.prototype, 'stop');
		sessions.insertSession.mockRejectedValueOnce(new Error('database unavailable'));

		await expect(provider.registerHolder('test-kind', options, hold)).rejects.toThrow(
			'database unavailable',
		);
		await vi.advanceTimersByTimeAsync(10_000);
		await provider.stop();

		expect(stopClaimer).toHaveBeenCalledTimes(1);
		expect(leases.hasClaimableWithoutLocking).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});

	describe('stop order of claimer and session manager', () => {
		const claimerStopsByKind = new Map<string, () => void>();

		const kindOf = (instance: object): string =>
			(Reflect.get(instance, 'deps') as { kind: string }).kind;

		const holdClaimerStops = () =>
			vi.spyOn(LeaseClaimer.prototype, 'stop').mockImplementation(async function (
				this: LeaseClaimer,
			) {
				await new Promise<void>((resolve) => claimerStopsByKind.set(kindOf(this), resolve));
			});

		const stoppedManagerKinds = (stopManager: { mock: { contexts: unknown[] } }): string[] =>
			stopManager.mock.contexts.map((manager) => kindOf(manager as object));

		afterEach(async () => {
			for (const finish of claimerStopsByKind.values()) finish();
			claimerStopsByKind.clear();
			await vi.advanceTimersByTimeAsync(0);
		});

		it('stops the session manager of a kind once its own claimer stops, without waiting for other kinds', async () => {
			holdClaimerStops();
			const stopManager = vi.spyOn(LeaseSessionManager.prototype, 'stop');
			await provider.registerHolder('kind-a', options, hold);
			await provider.registerHolder('kind-b', options, hold);
			const stopping = provider.stop();
			await vi.advanceTimersByTimeAsync(0);
			expect([...claimerStopsByKind.keys()].sort()).toEqual(['kind-a', 'kind-b']);
			expect(stoppedManagerKinds(stopManager)).toEqual([]);

			claimerStopsByKind.get('kind-b')!();
			await vi.advanceTimersByTimeAsync(0);

			expect(stoppedManagerKinds(stopManager)).toEqual(['kind-b']);

			claimerStopsByKind.get('kind-a')!();
			await stopping;
			expect(stoppedManagerKinds(stopManager)).toEqual(['kind-b', 'kind-a']);
		});

		it('stops the claimer before the session manager when the first session insert fails', async () => {
			holdClaimerStops();
			const stopManager = vi.spyOn(LeaseSessionManager.prototype, 'stop');
			sessions.insertSession.mockRejectedValueOnce(new Error('database unavailable'));

			await expect(provider.registerHolder('test-kind', options, hold)).rejects.toThrow(
				'database unavailable',
			);
			await vi.advanceTimersByTimeAsync(0);
			expect(stoppedManagerKinds(stopManager)).toEqual([]);

			claimerStopsByKind.get('test-kind')!();
			await vi.advanceTimersByTimeAsync(0);

			expect(stoppedManagerKinds(stopManager)).toEqual(['test-kind']);
		});
	});

	describe('startup sync', () => {
		it('runs one full sync of the kind when its first session starts', async () => {
			const source = sourceWithWorkingSync();
			provider.registerSource('test-kind', source);

			await provider.registerHolder('test-kind', options, hold);
			await vi.advanceTimersByTimeAsync(1000);

			expect(source.pageDesired).toHaveBeenCalledTimes(1);
			expect(source.pageDesired).toHaveBeenCalledWith(undefined, 1000);
		});

		it('does not run the startup sync again when the kind starts a new session', async () => {
			const setListener = vi.spyOn(LeaseSessionManager.prototype, 'setListener');
			const source = sourceWithWorkingSync();
			provider.registerSource('test-kind', source);
			await provider.registerHolder('test-kind', options, hold);
			await vi.advanceTimersByTimeAsync(1000);
			const [listener] = setListener.mock.calls[0];

			listener.onSessionLost('session-1');
			listener.onSessionStarted('session-2');
			await vi.advanceTimersByTimeAsync(1000);

			expect(source.pageDesired).toHaveBeenCalledTimes(1);
		});

		it('logs a warning with the kind and still registers the kind when the startup sync fails', async () => {
			const source = sourceWithWorkingSync();
			source.pageDesired.mockRejectedValue(new Error('source unavailable'));
			provider.registerSource('test-kind', source);

			await expect(provider.registerHolder('test-kind', options, hold)).resolves.toBeUndefined();
			await vi.advanceTimersByTimeAsync(1000);

			expect(source.pageDesired).toHaveBeenCalled();
			expect(logger.warn).toHaveBeenCalledWith(
				'Startup lease sync failed',
				expect.objectContaining({ kind: 'test-kind' }),
			);
		});

		it('ends the startup sync on stop without a warning while its source read never returns', async () => {
			const source = sourceWithWorkingSync();
			source.pageDesired.mockReturnValueOnce(new Promise(() => {}));
			provider.registerSource('test-kind', source);
			await provider.registerHolder('test-kind', options, hold);
			await vi.advanceTimersByTimeAsync(0);
			expect(source.pageDesired).toHaveBeenCalledTimes(1);

			await provider.stop();

			expect(logger.warn).not.toHaveBeenCalled();
		});
	});

	describe('periodic full pass', () => {
		const TICK_MIN_MS = 54_000;
		const TICK_MAX_MS = 66_000;
		const WRITTEN_AT = new Date('2026-01-01T00:00:00.000Z');

		const registerSynced = async (kind: LeaseKindName = 'test-kind') => {
			const source = sourceWithWorkingSync();
			provider.registerSource(kind, source);
			await provider.registerHolder(kind, options, hold);
			await vi.advanceTimersByTimeAsync(1000);
			source.pageDesired.mockClear();
			return source;
		};

		it('does not set the last full sync time before a kind registers', async () => {
			kinds.setAndFetchLastFullSyncAtIfDue.mockResolvedValue(WRITTEN_AT);
			provider.registerSource('test-kind', sourceWithWorkingSync());

			await vi.advanceTimersByTimeAsync(3 * TICK_MAX_MS);

			expect(kinds.setAndFetchLastFullSyncAtIfDue).not.toHaveBeenCalled();
			expect(vi.getTimerCount()).toBe(0);
		});

		it('sets the last full sync time of each registered kind with a source', async () => {
			kinds.setAndFetchLastFullSyncAtIfDue.mockResolvedValue(WRITTEN_AT);
			const sourceA = await registerSynced('kind-a');
			const sourceB = await registerSynced('kind-b');
			await provider.registerHolder('kind-without-source' as LeaseKindName, options, hold);

			await vi.advanceTimersByTimeAsync(TICK_MAX_MS);

			expect(kinds.setAndFetchLastFullSyncAtIfDue).toHaveBeenCalledWith('kind-a', 300, {});
			expect(kinds.setAndFetchLastFullSyncAtIfDue).toHaveBeenCalledWith('kind-b', 300, {});
			expect(kinds.setAndFetchLastFullSyncAtIfDue).not.toHaveBeenCalledWith(
				'kind-without-source',
				expect.anything(),
				expect.anything(),
			);
			expect(sourceA.pageDesired).toHaveBeenCalledWith(undefined, 1000);
			expect(sourceB.pageDesired).toHaveBeenCalledWith(undefined, 1000);
		});

		it('runs no sync when another instance set the last full sync time', async () => {
			kinds.setAndFetchLastFullSyncAtIfDue.mockResolvedValue(undefined);
			const source = await registerSynced();

			await vi.advanceTimersByTimeAsync(TICK_MAX_MS);

			expect(kinds.setAndFetchLastFullSyncAtIfDue).toHaveBeenCalledWith('test-kind', 300, {});
			expect(source.pageDesired).not.toHaveBeenCalled();
		});

		it('does not start a second pass of a kind while its pass is in flight', async () => {
			kinds.setAndFetchLastFullSyncAtIfDue.mockResolvedValue(WRITTEN_AT);
			const source = await registerSynced();
			let finishPage!: () => void;
			source.pageDesired.mockImplementationOnce(
				async () =>
					await new Promise((resolve) => {
						finishPage = () => resolve({ specs: [], nextCursor: undefined });
					}),
			);

			await vi.advanceTimersByTimeAsync(TICK_MAX_MS);
			expect(kinds.setAndFetchLastFullSyncAtIfDue).toHaveBeenCalledTimes(1);
			await vi.advanceTimersByTimeAsync(TICK_MAX_MS);

			expect(kinds.setAndFetchLastFullSyncAtIfDue).toHaveBeenCalledTimes(1);
			expect(source.pageDesired).toHaveBeenCalledTimes(1);
			finishPage();
		});

		it('logs a warning with the kind when the pass fails and runs the next tick', async () => {
			kinds.setAndFetchLastFullSyncAtIfDue.mockResolvedValue(WRITTEN_AT);
			const source = await registerSynced();
			source.pageDesired.mockRejectedValueOnce(new Error('source unavailable'));

			await vi.advanceTimersByTimeAsync(TICK_MAX_MS);
			expect(logger.warn).toHaveBeenCalledWith(
				expect.any(String),
				expect.objectContaining({ kind: 'test-kind' }),
			);
			await vi.advanceTimersByTimeAsync(TICK_MAX_MS);

			expect(kinds.setAndFetchLastFullSyncAtIfDue).toHaveBeenCalledTimes(2);
			expect(source.pageDesired).toHaveBeenCalledTimes(2);
		});

		it('logs a warning with the kind when setting the last full sync time fails and runs the next tick', async () => {
			kinds.setAndFetchLastFullSyncAtIfDue.mockRejectedValueOnce(new Error('database unavailable'));
			kinds.setAndFetchLastFullSyncAtIfDue.mockResolvedValue(WRITTEN_AT);
			const source = await registerSynced();

			await vi.advanceTimersByTimeAsync(TICK_MAX_MS);
			expect(logger.warn).toHaveBeenCalledWith(
				expect.any(String),
				expect.objectContaining({ kind: 'test-kind' }),
			);
			expect(source.pageDesired).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(TICK_MAX_MS);

			expect(kinds.setAndFetchLastFullSyncAtIfDue).toHaveBeenCalledTimes(2);
			expect(source.pageDesired).toHaveBeenCalledTimes(1);
		});

		it('clears the last full sync time when the pass fails', async () => {
			kinds.setAndFetchLastFullSyncAtIfDue.mockResolvedValue(WRITTEN_AT);
			const source = await registerSynced();
			source.pageDesired.mockRejectedValueOnce(new Error('source unavailable'));

			await vi.advanceTimersByTimeAsync(TICK_MAX_MS);

			expect(kinds.clearLastFullSyncAtIfUnchanged).toHaveBeenCalledWith(
				'test-kind',
				WRITTEN_AT,
				{},
			);
		});

		it('logs a warning with the kind when clearing the last full sync time fails', async () => {
			kinds.setAndFetchLastFullSyncAtIfDue.mockResolvedValue(WRITTEN_AT);
			kinds.clearLastFullSyncAtIfUnchanged.mockRejectedValue(new Error('database unavailable'));
			const source = await registerSynced();
			source.pageDesired.mockRejectedValueOnce(new Error('source unavailable'));

			await vi.advanceTimersByTimeAsync(TICK_MAX_MS);

			expect(logger.warn).toHaveBeenCalledWith(
				expect.any(String),
				expect.objectContaining({ kind: 'test-kind', error: new Error('database unavailable') }),
			);
		});

		it('clears the last full sync time when a stop interrupts the pass', async () => {
			kinds.setAndFetchLastFullSyncAtIfDue.mockResolvedValue(WRITTEN_AT);
			const source = await registerSynced();
			let finishPage!: () => void;
			source.pageDesired.mockImplementationOnce(
				async () =>
					await new Promise((resolve) => {
						finishPage = () => resolve({ specs: [], nextCursor: undefined });
					}),
			);
			await vi.advanceTimersByTimeAsync(TICK_MAX_MS);

			const stopping = provider.stop();
			finishPage();
			await vi.advanceTimersByTimeAsync(1000);
			await stopping;

			expect(kinds.clearLastFullSyncAtIfUnchanged).toHaveBeenCalledWith(
				'test-kind',
				WRITTEN_AT,
				{},
			);
			expect(logger.warn).not.toHaveBeenCalledWith('Periodic lease sync failed', expect.anything());
		});

		it('keeps the last full sync time after a successful pass', async () => {
			kinds.setAndFetchLastFullSyncAtIfDue.mockResolvedValue(WRITTEN_AT);
			const source = await registerSynced();

			await vi.advanceTimersByTimeAsync(TICK_MAX_MS);

			expect(source.pageDesired).toHaveBeenCalledTimes(1);
			expect(kinds.clearLastFullSyncAtIfUnchanged).not.toHaveBeenCalled();
		});

		it('does not set the last full sync time after stop', async () => {
			kinds.setAndFetchLastFullSyncAtIfDue.mockResolvedValue(undefined);
			await registerSynced();
			await vi.advanceTimersByTimeAsync(TICK_MAX_MS);
			expect(kinds.setAndFetchLastFullSyncAtIfDue).toHaveBeenCalledTimes(1);

			await provider.stop();
			await vi.advanceTimersByTimeAsync(3 * TICK_MAX_MS);

			expect(kinds.setAndFetchLastFullSyncAtIfDue).toHaveBeenCalledTimes(1);
		});

		it('waits on stop for the pass in flight', async () => {
			kinds.setAndFetchLastFullSyncAtIfDue.mockResolvedValue(WRITTEN_AT);
			const source = await registerSynced();
			source.pageDesired.mockImplementationOnce(async () => await new Promise(() => {}));
			let finishClear!: () => void;
			kinds.clearLastFullSyncAtIfUnchanged.mockImplementationOnce(
				async () => await new Promise<void>((resolve) => (finishClear = resolve)),
			);
			await vi.advanceTimersByTimeAsync(TICK_MAX_MS);
			expect(source.pageDesired).toHaveBeenCalledTimes(1);

			let stopped = false;
			const stopping = provider.stop().then(() => {
				stopped = true;
			});
			await vi.advanceTimersByTimeAsync(1000);
			expect(stopped).toBe(false);

			finishClear();
			await stopping;
			expect(stopped).toBe(true);
		});

		it('does not set the last full sync time for the startup sync', async () => {
			const source = sourceWithWorkingSync();
			provider.registerSource('test-kind', source);

			await provider.registerHolder('test-kind', options, hold);
			await vi.advanceTimersByTimeAsync(1000);

			expect(source.pageDesired).toHaveBeenCalledTimes(1);
			expect(kinds.setAndFetchLastFullSyncAtIfDue).not.toHaveBeenCalled();
		});

		it('does not set the last full sync time for a sync of the kind', async () => {
			const source = await registerSynced();

			const syncing = provider.sync('test-kind');
			await vi.advanceTimersByTimeAsync(1000);
			await syncing;

			expect(source.pageDesired).toHaveBeenCalledTimes(1);
			expect(kinds.setAndFetchLastFullSyncAtIfDue).not.toHaveBeenCalled();
		});

		it('ticks one fifth of the full pass interval apart, within ten percent', async () => {
			const start = Date.now();
			const tickTimes: number[] = [];
			kinds.setAndFetchLastFullSyncAtIfDue.mockImplementation(async () => {
				tickTimes.push(Date.now() - start);
				return undefined;
			});
			await registerSynced();

			await vi.advanceTimersByTimeAsync(TICK_MIN_MS - 1000 - 1);
			expect(tickTimes).toEqual([]);
			await vi.advanceTimersByTimeAsync(4 * TICK_MAX_MS);

			expect(tickTimes.length).toBeGreaterThanOrEqual(4);
			for (const [index, time] of tickTimes.entries()) {
				const gap = time - (index === 0 ? 0 : tickTimes[index - 1]);
				expect(gap).toBeGreaterThanOrEqual(TICK_MIN_MS);
				expect(gap).toBeLessThanOrEqual(TICK_MAX_MS);
			}
		});
	});
});
