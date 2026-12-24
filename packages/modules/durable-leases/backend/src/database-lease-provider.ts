import type { Logger } from '@n8n/backend-common';
import type { LeasesConfig } from '@n8n/config';
import type {
	LeaseKindRepository,
	LeaseRepository,
	LeaseSessionRepository,
	TransactionRunner,
} from '@n8n/db';
import { OperationalError, UnexpectedError } from '@n8n/errors';
import { InvalidLeaseKindOptionsError } from '@n8n/leases';
import { withTimeout } from '@n8n/utils/promise/with-timeout';
import { raceAbort } from '@n8n/utils/race-abort';
import type {
	Lease,
	LeaseKey,
	LeaseKindName,
	LeaseKindOptions,
	LeaseMetrics,
	LeaseProvider,
	LeaseSource,
	LeaseStatus,
} from '@n8n/leases';

import type { LeaseTransaction } from './durable-lease.service';
import { chooseFenceBound } from './fence-bound';
import type { HeldLease } from './held-lease';
import { LeaseClaimer } from './lease-claimer';
import { canonicalLeaseKey, toStoredLeaseKey } from './lease-key';
import { type KindLeaseSource, LeaseKindSync } from './lease-kind-sync';
import {
	LeaseSessionManager,
	type LeaseSessionListener,
	type SessionClock,
} from './lease-session-manager';
import { leaseStatusOf } from './lease-status';
import { assertLeaseTimings, assertStartTimeoutSeconds } from './lease-timings';
import { track } from './promises';

export interface DatabaseLeaseProviderDeps {
	config: LeasesConfig;
	kinds: LeaseKindRepository;
	sessions: LeaseSessionRepository;
	leases: LeaseRepository;
	txRunner: TransactionRunner;
	hostId: string;
	bootId: string;
	clock: SessionClock;
	logger: Logger;
	metrics: LeaseMetrics;
}

const FULL_PASS_TICKS = 5;

const FULL_PASS_JITTER = 0.1;

export class DatabaseLeaseProvider implements LeaseProvider<LeaseTransaction> {
	private readonly sources = new Map<string, KindLeaseSource>();

	private readonly managers = new Map<string, LeaseSessionManager>();

	private readonly claimers = new Map<string, LeaseClaimer>();

	private readonly syncs = new Map<string, LeaseKindSync>();

	private readonly stoppingManagers = new Set<Promise<void>>();

	private readonly startupSyncs = new Set<Promise<void>>();

	private readonly maxFailedStartsByKind = new Map<string, number | null>();

	private readonly periodicKinds = new Set<string>();

	private readonly periodicPasses = new Set<Promise<void>>();

	private periodicTimer: NodeJS.Timeout | undefined;

	private stopped = false;

	private readonly stopController = new AbortController();

	private stopping: Promise<void> | undefined;

	private postgresVersionNumRead: Promise<number | undefined> | undefined;

	constructor(private readonly deps: DatabaseLeaseProviderDeps) {}

	async registerHolder<K extends LeaseKindName>(
		kind: K,
		options: LeaseKindOptions,
		hold: (lease: Lease<LeaseTransaction, K>) => Promise<void>,
	): Promise<void> {
		if (this.skipIfStopped(kind)) return;
		const { config } = this.deps;
		const leaseSeconds = options.leaseSeconds ?? config.leaseSeconds;
		try {
			assertStartTimeoutSeconds(
				options.startTimeoutSeconds,
				`The startTimeoutSeconds option of lease kind "${kind}"`,
			);
		} catch (error) {
			throw new InvalidLeaseKindOptionsError(
				kind,
				'startTimeoutSeconds',
				options.startTimeoutSeconds,
				{ cause: error },
			);
		}
		try {
			assertLeaseTimings(
				{
					leaseSeconds,
					renewSeconds: config.renewSeconds,
					marginSeconds: config.marginSeconds,
					handoverSeconds: config.handoverSeconds,
				},
				`the leaseSeconds option of lease kind "${kind}"`,
			);
		} catch (error) {
			throw new InvalidLeaseKindOptionsError(kind, 'leaseSeconds', leaseSeconds, { cause: error });
		}

		let postgresVersionNum: number | undefined;
		try {
			postgresVersionNum = await this.readPostgresVersionNumWithin(kind, leaseSeconds * 1000);
		} catch (error) {
			if (this.skipIfStopped(kind)) return;
			throw error;
		}
		// Stop can run while the version read is pending.
		if (this.skipIfStopped(kind)) return;
		const fenceBound = chooseFenceBound(postgresVersionNum, {
			leaseSeconds,
			marginSeconds: config.marginSeconds,
		});

		const manager = new LeaseSessionManager({
			kind,
			leaseSeconds,
			renewSeconds: config.renewSeconds,
			renewJitterRatio: config.renewJitterRatio,
			marginSeconds: config.marginSeconds,
			hostId: this.deps.hostId,
			bootId: this.deps.bootId,
			kinds: this.deps.kinds,
			sessions: this.deps.sessions,
			clock: this.deps.clock,
			logger: this.deps.logger,
			metrics: this.deps.metrics,
		});
		const claimer = new LeaseClaimer({
			kind,
			maxFailedStarts: options.maxFailedStarts,
			startTimeoutSeconds: options.startTimeoutSeconds,
			config,
			leases: this.deps.leases,
			kinds: this.deps.kinds,
			sessions: this.deps.sessions,
			txRunner: this.deps.txRunner,
			session: manager,
			fenceBound,
			clock: this.deps.clock,
			// Every row that the claimer of this kind claims has a key of this kind.
			hold: async (lease: HeldLease) => await hold(lease as unknown as Lease<LeaseTransaction, K>),
			logger: this.deps.logger,
			metrics: this.deps.metrics,
		});
		const source = this.sources.get(kind);
		const sync =
			source &&
			new LeaseKindSync({
				kind,
				source,
				config,
				kinds: this.deps.kinds,
				leases: this.deps.leases,
				txRunner: this.deps.txRunner,
				clock: this.deps.clock,
				logger: this.deps.logger,
				metrics: this.deps.metrics,
			});
		this.managers.set(kind, manager);
		this.claimers.set(kind, claimer);
		if (sync) this.syncs.set(kind, sync);
		manager.setListener(sync ? this.withStartupSync(claimer, kind, sync) : claimer);
		try {
			await manager.start();
		} catch (error) {
			// The kind stays unregistered, so its manager must stop beating; a retry starts a new manager.
			// Stop can wait one lease length for an insert that hangs, so the registration does not wait for it.
			this.managers.delete(kind);
			this.claimers.delete(kind);
			this.syncs.delete(kind);
			if (sync) track(this.stoppingManagers, sync.stop());
			track(this.stoppingManagers, this.stopClaimerThenManager(claimer, manager));
			throw error;
		}
		this.maxFailedStartsByKind.set(kind, options.maxFailedStarts);
		if (this.periodicTimer === undefined && !this.stopped) this.armPeriodicTimer();
	}

	private skipIfStopped(kind: string): boolean {
		if (!this.stopped) return false;
		this.deps.logger.debug('Skipped lease kind registration: the lease provider has stopped', {
			kind,
		});
		return true;
	}

	/** Gives up after `timeoutMs` or on stop but keeps the pending read, so at most one read holds a connection. */
	private async readPostgresVersionNumWithin(
		kind: string,
		timeoutMs: number,
	): Promise<number | undefined> {
		this.postgresVersionNumRead ??= this.startPostgresVersionNumRead();
		const readUntilStop = raceAbort(
			this.postgresVersionNumRead,
			this.stopController.signal,
			() => new OperationalError('The lease provider stopped'),
		);
		return await withTimeout(
			readUntilStop,
			timeoutMs,
			() =>
				new OperationalError(
					`Database server version read for lease kind "${kind}" did not finish within the lease length`,
				),
		);
	}

	private async startPostgresVersionNumRead(): Promise<number | undefined> {
		try {
			return await this.deps.leases.readPostgresServerVersion({});
		} catch (error) {
			this.postgresVersionNumRead = undefined;
			throw error;
		}
	}

	registerSource<K extends LeaseKindName>(kind: K, source: LeaseSource<K>): void {
		this.sources.set(kind, source);
	}

	async sync<K extends LeaseKindName>(kind: K, scope?: ReadonlyArray<LeaseKey<K>>): Promise<void> {
		if (this.stopped) throw new OperationalError(`Lease sync of kind "${kind}" has stopped`);
		const sync = this.syncs.get(kind);
		if (!sync) throw new UnexpectedError(`Lease kind "${kind}" has no sync`);
		if (scope === undefined) {
			await sync.syncAll();
			return;
		}
		await sync.syncKeys(scope);
	}

	async status<K extends LeaseKindName>(
		kind: K,
		keys: ReadonlyArray<LeaseKey<K>>,
	): Promise<Array<LeaseStatus<K>>> {
		const maxFailedStarts = this.maxFailedStartsByKind.get(kind);
		if (maxFailedStarts === undefined) {
			throw new OperationalError(`Lease kind "${kind}" is not registered`);
		}
		const unique = new Map(keys.map(toStoredLeaseKey).map((key) => [canonicalLeaseKey(key), key]));
		const rows = await this.deps.leases.fetchStatusRows(kind, [...unique.values()], {});
		return rows.map((row) => leaseStatusOf<K>(row, maxFailedStarts));
	}

	/** Passes the session events to the claimer and starts one full sync on the first session start of the registration. */
	private withStartupSync(
		claimer: LeaseClaimer,
		kind: string,
		sync: LeaseKindSync,
	): LeaseSessionListener {
		let started = false;
		return {
			onSessionStarted: (sessionId) => {
				try {
					claimer.onSessionStarted(sessionId);
				} finally {
					if (!started) {
						started = true;
						track(this.startupSyncs, this.runStartupSync(kind, sync));
					}
				}
			},
			onSessionRenewed: (sessionId) => claimer.onSessionRenewed(sessionId),
			onSessionLost: (sessionId) => claimer.onSessionLost(sessionId),
		};
	}

	private async runStartupSync(kind: string, sync: LeaseKindSync): Promise<void> {
		try {
			await sync.syncAll();
		} catch (error) {
			if (this.stopped) return;
			// Registration must not fail here; a later full sync repairs the gap.
			this.deps.logger.warn('Startup lease sync failed', { kind, error });
		}
	}

	private armPeriodicTimer(): void {
		// Several ticks per interval keep a pass at most about a fifth of an interval late; jitter keeps instances from ticking together.
		const jitter = 1 + (Math.random() * 2 - 1) * FULL_PASS_JITTER;
		const delayMs = ((this.deps.config.fullPassSeconds * 1000) / FULL_PASS_TICKS) * jitter;
		this.periodicTimer = setTimeout(() => this.tickPeriodicPass(), delayMs);
	}

	private tickPeriodicPass(): void {
		if (this.stopped) return;
		this.armPeriodicTimer();
		// A kind joins the pass only after its registration resolved.
		for (const kind of this.maxFailedStartsByKind.keys()) {
			const sync = this.syncs.get(kind);
			if (!sync || this.periodicKinds.has(kind)) continue;
			this.periodicKinds.add(kind);
			track(this.periodicPasses, this.runPeriodicPass(kind, sync));
		}
	}

	/** Runs a full sync when this instance is the one that moves the kind's lastFullSyncAt. */
	private async runPeriodicPass(kind: string, sync: LeaseKindSync): Promise<void> {
		let writtenAt: Date | undefined;
		try {
			writtenAt = await this.deps.kinds.setAndFetchLastFullSyncAtIfDue(
				kind,
				this.deps.config.fullPassSeconds,
				{},
			);
			if (writtenAt) await sync.syncAll();
		} catch (error) {
			if (writtenAt) await this.clearLastFullSyncAtIfUnchanged(kind, writtenAt);
			if (this.stopped) return;
			this.deps.logger.warn('Periodic lease sync failed', { kind, error });
		} finally {
			this.periodicKinds.delete(kind);
		}
	}

	private async clearLastFullSyncAtIfUnchanged(kind: string, writtenAt: Date): Promise<void> {
		try {
			await this.deps.kinds.clearLastFullSyncAtIfUnchanged(kind, writtenAt, {});
		} catch (error) {
			this.deps.logger.warn('Failed to clear the last full lease sync time', { kind, error });
		}
	}

	async stop(): Promise<void> {
		this.stopping ??= this.shutDown();
		await this.stopping;
	}

	private async shutDown(): Promise<void> {
		this.stopped = true;
		this.stopController.abort();
		clearTimeout(this.periodicTimer);
		this.periodicTimer = undefined;
		// Each kind stops its claimer first, so its leases are released while its session row still exists.
		const kindStops = [...this.managers].map(async ([kind, manager]) => {
			await this.stopClaimerThenManager(this.claimers.get(kind), manager);
		});
		await Promise.allSettled([
			...[...this.syncs.values()].map(async (sync) => await sync.stop()),
			...kindStops,
			...this.startupSyncs,
			...this.periodicPasses,
			...this.stoppingManagers,
		]);
	}

	private async stopClaimerThenManager(
		claimer: LeaseClaimer | undefined,
		manager: LeaseSessionManager,
	): Promise<void> {
		try {
			await claimer?.stop();
		} finally {
			await manager.stop();
		}
	}
}
