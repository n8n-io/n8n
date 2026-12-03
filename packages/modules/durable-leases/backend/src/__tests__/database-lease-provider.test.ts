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
import type { LeaseKindOptions, LeaseMetrics, LeaseSource } from '@n8n/leases';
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
		backoffBaseSeconds: 5,
		backoffMaxSeconds: 300,
		syncLockSeconds: 30,
		fullPassSeconds: 300,
	});
	const options: LeaseKindOptions = { startTimeoutSeconds: 60, maxFailedStarts: 5 };
	const hold = async () => {};

	let kinds: ReturnType<typeof mock<LeaseKindRepository>>;
	let sessions: ReturnType<typeof mock<LeaseSessionRepository>>;
	let leases: ReturnType<typeof mock<LeaseRepository>>;
	let txRunner: ReturnType<typeof mock<TransactionRunner>>;
	let logger: ReturnType<typeof mock<Logger>>;
	let provider: DatabaseLeaseProvider;

	const pagedSource = () => {
		const source = mock<LeaseSource>();
		source.pageDesired.mockResolvedValue({ specs: [], nextCursor: undefined });
		source.listDesired.mockResolvedValue([]);
		kinds.takeSyncLock.mockResolvedValue(true);
		kinds.confirmAndExtendSyncLock.mockResolvedValue(true);
		kinds.releaseSyncLock.mockResolvedValue();
		leases.fetchStoredDigests.mockResolvedValue([]);
		leases.insertMissing.mockResolvedValue();
		leases.fetchKeysAfter.mockResolvedValue([]);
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
		leases.fetchHeldKeysAndTokens.mockResolvedValue([]);
		txRunner = mock<TransactionRunner>();
		logger = mock<Logger>();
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
			metrics: mock<LeaseMetrics>({ recording: false }),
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

		await provider.sync('test-kind', ['a']);

		expect(source.listDesired).toHaveBeenCalledWith(['a']);
		expect(otherSource.listDesired).not.toHaveBeenCalled();
		expect(leases.insertMissing).toHaveBeenCalledWith(
			'test-kind',
			[expect.objectContaining({ key: 'a', data: { name: 'a' } })],
			expect.anything(),
		);
	});

	it('rejects a sync of an unknown kind with an unexpected error', async () => {
		await expect(provider.sync('unknown-kind', ['a'])).rejects.toThrow(UnexpectedError);
	});

	it('pages the source on a sync of a registered kind without keys', async () => {
		const source = pagedSource();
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

	it('sets the session listener before the manager starts and passes the session events to the claimer and the startup sync', async () => {
		const setListener = vi.spyOn(LeaseSessionManager.prototype, 'setListener');
		const start = vi.spyOn(LeaseSessionManager.prototype, 'start');
		const started = vi
			.spyOn(LeaseClaimer.prototype, 'onSessionStarted')
			.mockImplementation(() => {});
		const renewed = vi
			.spyOn(LeaseClaimer.prototype, 'onSessionRenewed')
			.mockImplementation(() => {});
		const lost = vi.spyOn(LeaseClaimer.prototype, 'onSessionLost').mockImplementation(() => {});
		const source = pagedSource();
		provider.registerSource('test-kind', source);

		await provider.registerHolder('test-kind', options, hold);
		await vi.advanceTimersByTimeAsync(1000);
		const [listener] = setListener.mock.calls[0];
		listener.onSessionRenewed('session-1');
		listener.onSessionLost('session-1');

		expect(setListener).toHaveBeenCalledTimes(1);
		expect(setListener.mock.invocationCallOrder[0]).toBeLessThan(start.mock.invocationCallOrder[0]);
		expect(started).toHaveBeenCalledTimes(1);
		expect(source.pageDesired).toHaveBeenCalledTimes(1);
		expect(renewed).toHaveBeenCalledWith('session-1');
		expect(lost).toHaveBeenCalledWith('session-1');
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

	it('lets the claimer poll for the first session of the kind', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);

		await provider.registerHolder('test-kind', options, hold);
		await vi.advanceTimersByTimeAsync(2000 * 1.2);

		const [inserted] = insertedSessions();
		expect(leases.hasClaimableWithoutLocking).toHaveBeenCalledWith(
			expect.objectContaining({ leaseKind: 'test-kind', claimingSessionId: inserted.id }),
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
		await provider.stop();

		expect(stopClaimer).toHaveBeenCalledTimes(1);
		expect(leases.hasClaimableWithoutLocking).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('waits for every claimer to stop before it stops the session managers', async () => {
		const claimerStops: Array<() => void> = [];
		const stopClaimer = vi
			.spyOn(LeaseClaimer.prototype, 'stop')
			.mockImplementation(
				async () => await new Promise<void>((resolve) => claimerStops.push(resolve)),
			);
		const stopManager = vi.spyOn(LeaseSessionManager.prototype, 'stop');
		await provider.registerHolder('kind-a', options, hold);
		await provider.registerHolder('kind-b', options, hold);

		const stopping = provider.stop();
		await vi.advanceTimersByTimeAsync(0);
		expect(stopClaimer).toHaveBeenCalledTimes(2);
		expect(stopManager).not.toHaveBeenCalled();

		claimerStops[0]();
		await vi.advanceTimersByTimeAsync(0);
		expect(stopManager).not.toHaveBeenCalled();

		claimerStops[1]();
		await stopping;
		expect(stopManager).toHaveBeenCalledTimes(2);
	});

	describe('startup sync', () => {
		it('runs one full sync of the kind when its first session starts', async () => {
			const source = pagedSource();
			provider.registerSource('test-kind', source);

			await provider.registerHolder('test-kind', options, hold);
			await vi.advanceTimersByTimeAsync(1000);

			expect(source.pageDesired).toHaveBeenCalledTimes(1);
			expect(source.pageDesired).toHaveBeenCalledWith(undefined, 1000);
		});

		it('does not run the startup sync again when the kind starts a new session', async () => {
			const setListener = vi.spyOn(LeaseSessionManager.prototype, 'setListener');
			const source = pagedSource();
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
			const source = pagedSource();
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

		it('waits on stop for the startup sync in flight', async () => {
			const source = pagedSource();
			let finishPage!: () => void;
			source.pageDesired.mockImplementationOnce(
				async () =>
					await new Promise((resolve) => {
						finishPage = () => resolve({ specs: [], nextCursor: undefined });
					}),
			);
			provider.registerSource('test-kind', source);
			await provider.registerHolder('test-kind', options, hold);
			await vi.advanceTimersByTimeAsync(0);
			expect(source.pageDesired).toHaveBeenCalledTimes(1);

			let stopped = false;
			const stopping = provider.stop().then(() => {
				stopped = true;
			});
			await vi.advanceTimersByTimeAsync(1000);
			expect(stopped).toBe(false);

			finishPage();
			await vi.advanceTimersByTimeAsync(1000);
			await stopping;
			expect(stopped).toBe(true);
		});
	});

	describe('periodic full pass', () => {
		const TICK_MIN_MS = 54_000;
		const TICK_MAX_MS = 66_000;
		const TAKEN_AT = new Date('2026-01-01T00:00:00.000Z');

		const registerSynced = async (kind = 'test-kind') => {
			const source = pagedSource();
			provider.registerSource(kind, source);
			await provider.registerHolder(kind, options, hold);
			await vi.advanceTimersByTimeAsync(1000);
			source.pageDesired.mockClear();
			return source;
		};

		it('takes no turn before a kind registers', async () => {
			kinds.takeFullSyncTurn.mockResolvedValue(TAKEN_AT);
			provider.registerSource('test-kind', pagedSource());

			await vi.advanceTimersByTimeAsync(3 * TICK_MAX_MS);

			expect(kinds.takeFullSyncTurn).not.toHaveBeenCalled();
			expect(vi.getTimerCount()).toBe(0);
		});

		it('takes a turn for each registered kind with a source', async () => {
			kinds.takeFullSyncTurn.mockResolvedValue(TAKEN_AT);
			const sourceA = await registerSynced('kind-a');
			const sourceB = await registerSynced('kind-b');
			await provider.registerHolder('kind-without-source', options, hold);

			await vi.advanceTimersByTimeAsync(TICK_MAX_MS);

			expect(kinds.takeFullSyncTurn).toHaveBeenCalledWith('kind-a', 300, {});
			expect(kinds.takeFullSyncTurn).toHaveBeenCalledWith('kind-b', 300, {});
			expect(kinds.takeFullSyncTurn).not.toHaveBeenCalledWith(
				'kind-without-source',
				expect.anything(),
				expect.anything(),
			);
			expect(sourceA.pageDesired).toHaveBeenCalledWith(undefined, 1000);
			expect(sourceB.pageDesired).toHaveBeenCalledWith(undefined, 1000);
		});

		it('runs no sync when another instance has the turn', async () => {
			kinds.takeFullSyncTurn.mockResolvedValue(undefined);
			const source = await registerSynced();

			await vi.advanceTimersByTimeAsync(TICK_MAX_MS);

			expect(kinds.takeFullSyncTurn).toHaveBeenCalledWith('test-kind', 300, {});
			expect(source.pageDesired).not.toHaveBeenCalled();
		});

		it('does not start a second pass of a kind while its pass is in flight', async () => {
			kinds.takeFullSyncTurn.mockResolvedValue(TAKEN_AT);
			const source = await registerSynced();
			let finishPage!: () => void;
			source.pageDesired.mockImplementationOnce(
				async () =>
					await new Promise((resolve) => {
						finishPage = () => resolve({ specs: [], nextCursor: undefined });
					}),
			);

			await vi.advanceTimersByTimeAsync(TICK_MAX_MS);
			expect(kinds.takeFullSyncTurn).toHaveBeenCalledTimes(1);
			await vi.advanceTimersByTimeAsync(TICK_MAX_MS);

			expect(kinds.takeFullSyncTurn).toHaveBeenCalledTimes(1);
			expect(source.pageDesired).toHaveBeenCalledTimes(1);
			finishPage();
		});

		it('logs a warning with the kind when the pass fails and runs the next tick', async () => {
			kinds.takeFullSyncTurn.mockResolvedValue(TAKEN_AT);
			const source = await registerSynced();
			source.pageDesired.mockRejectedValueOnce(new Error('source unavailable'));

			await vi.advanceTimersByTimeAsync(TICK_MAX_MS);
			expect(logger.warn).toHaveBeenCalledWith(
				expect.any(String),
				expect.objectContaining({ kind: 'test-kind' }),
			);
			await vi.advanceTimersByTimeAsync(TICK_MAX_MS);

			expect(kinds.takeFullSyncTurn).toHaveBeenCalledTimes(2);
			expect(source.pageDesired).toHaveBeenCalledTimes(2);
		});

		it('logs a warning with the kind when taking the turn fails and runs the next tick', async () => {
			kinds.takeFullSyncTurn.mockRejectedValueOnce(new Error('database unavailable'));
			kinds.takeFullSyncTurn.mockResolvedValue(TAKEN_AT);
			const source = await registerSynced();

			await vi.advanceTimersByTimeAsync(TICK_MAX_MS);
			expect(logger.warn).toHaveBeenCalledWith(
				expect.any(String),
				expect.objectContaining({ kind: 'test-kind' }),
			);
			expect(source.pageDesired).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(TICK_MAX_MS);

			expect(kinds.takeFullSyncTurn).toHaveBeenCalledTimes(2);
			expect(source.pageDesired).toHaveBeenCalledTimes(1);
		});

		it('hands the turn back when the pass fails', async () => {
			kinds.takeFullSyncTurn.mockResolvedValue(TAKEN_AT);
			const source = await registerSynced();
			source.pageDesired.mockRejectedValueOnce(new Error('source unavailable'));

			await vi.advanceTimersByTimeAsync(TICK_MAX_MS);

			expect(kinds.returnFullSyncTurn).toHaveBeenCalledWith('test-kind', TAKEN_AT, {});
		});

		it('logs a warning with the kind when handing the turn back fails', async () => {
			kinds.takeFullSyncTurn.mockResolvedValue(TAKEN_AT);
			kinds.returnFullSyncTurn.mockRejectedValue(new Error('database unavailable'));
			const source = await registerSynced();
			source.pageDesired.mockRejectedValueOnce(new Error('source unavailable'));

			await vi.advanceTimersByTimeAsync(TICK_MAX_MS);

			expect(logger.warn).toHaveBeenCalledWith(
				expect.any(String),
				expect.objectContaining({ kind: 'test-kind', error: new Error('database unavailable') }),
			);
		});

		it('hands the turn back when a stop interrupts the pass', async () => {
			kinds.takeFullSyncTurn.mockResolvedValue(TAKEN_AT);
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

			expect(kinds.returnFullSyncTurn).toHaveBeenCalledWith('test-kind', TAKEN_AT, {});
		});

		it('keeps the turn after a successful pass', async () => {
			kinds.takeFullSyncTurn.mockResolvedValue(TAKEN_AT);
			const source = await registerSynced();

			await vi.advanceTimersByTimeAsync(TICK_MAX_MS);

			expect(source.pageDesired).toHaveBeenCalledTimes(1);
			expect(kinds.returnFullSyncTurn).not.toHaveBeenCalled();
		});

		it('takes no turn after stop', async () => {
			kinds.takeFullSyncTurn.mockResolvedValue(undefined);
			await registerSynced();
			await vi.advanceTimersByTimeAsync(TICK_MAX_MS);
			expect(kinds.takeFullSyncTurn).toHaveBeenCalledTimes(1);

			await provider.stop();
			await vi.advanceTimersByTimeAsync(3 * TICK_MAX_MS);

			expect(kinds.takeFullSyncTurn).toHaveBeenCalledTimes(1);
		});

		it('waits on stop for the pass in flight', async () => {
			kinds.takeFullSyncTurn.mockResolvedValue(TAKEN_AT);
			const source = await registerSynced();
			let finishPage!: () => void;
			source.pageDesired.mockImplementationOnce(
				async () =>
					await new Promise((resolve) => {
						finishPage = () => resolve({ specs: [], nextCursor: undefined });
					}),
			);
			await vi.advanceTimersByTimeAsync(TICK_MAX_MS);
			expect(source.pageDesired).toHaveBeenCalledTimes(1);

			let stopped = false;
			const stopping = provider.stop().then(() => {
				stopped = true;
			});
			await vi.advanceTimersByTimeAsync(1000);
			expect(stopped).toBe(false);

			finishPage();
			await vi.advanceTimersByTimeAsync(1000);
			await stopping;
			expect(stopped).toBe(true);
		});

		it('does not take a turn for the startup sync', async () => {
			const source = pagedSource();
			provider.registerSource('test-kind', source);

			await provider.registerHolder('test-kind', options, hold);
			await vi.advanceTimersByTimeAsync(1000);

			expect(source.pageDesired).toHaveBeenCalledTimes(1);
			expect(kinds.takeFullSyncTurn).not.toHaveBeenCalled();
		});

		it('does not take a turn for a sync of the kind', async () => {
			const source = await registerSynced();

			const syncing = provider.sync('test-kind');
			await vi.advanceTimersByTimeAsync(1000);
			await syncing;

			expect(source.pageDesired).toHaveBeenCalledTimes(1);
			expect(kinds.takeFullSyncTurn).not.toHaveBeenCalled();
		});

		it('ticks one fifth of the full pass interval apart, within ten percent', async () => {
			const start = Date.now();
			const tickTimes: number[] = [];
			kinds.takeFullSyncTurn.mockImplementation(async () => {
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
