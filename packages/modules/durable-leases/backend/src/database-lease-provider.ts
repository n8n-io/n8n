import type { Logger } from '@n8n/backend-common';
import type { LeasesConfig } from '@n8n/config';
import type {
	LeaseKindRepository,
	LeaseRepository,
	LeaseSessionRepository,
	TransactionRunner,
} from '@n8n/db';
import { UnexpectedError } from '@n8n/errors';
import { InvalidLeaseKindOptionsError } from '@n8n/leases';
import type {
	Lease,
	LeaseKindOptions,
	LeaseMetrics,
	LeaseProvider,
	LeaseSource,
	LeaseStatus,
} from '@n8n/leases';

import type { LeaseTransaction } from './durable-lease.service';
import { chooseFenceBound } from './fence-bound';
import { LeaseClaimer } from './lease-claimer';
import { LeaseKindSync } from './lease-kind-sync';
import {
	LeaseSessionManager,
	type LeaseSessionListener,
	type SessionClock,
} from './lease-session-manager';
import { assertLeaseTimings } from './lease-timings';
import { track } from './promises';
import { fanOutListener } from './session-listener-fan-out';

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

type Holder = (lease: Lease<LeaseTransaction>) => Promise<void>;

const FULL_PASS_TICKS = 5;

const FULL_PASS_JITTER = 0.1;

export class DatabaseLeaseProvider implements LeaseProvider<LeaseTransaction> {
	private readonly sources = new Map<string, LeaseSource>();

	private readonly managers = new Map<string, LeaseSessionManager>();

	private readonly claimers = new Map<string, LeaseClaimer>();

	private readonly syncs = new Map<string, LeaseKindSync>();

	private readonly stoppingManagers = new Set<Promise<void>>();

	private readonly syncedKinds = new Set<string>();

	private readonly startupSyncs = new Set<Promise<void>>();

	private readonly registeredKinds = new Set<string>();

	private readonly periodicKinds = new Set<string>();

	private readonly periodicPasses = new Set<Promise<void>>();

	private periodicTimer: NodeJS.Timeout | undefined;

	private stopped = false;

	private stopping: Promise<void> | undefined;

	private serverVersion: Promise<number | undefined> | undefined;

	constructor(private readonly deps: DatabaseLeaseProviderDeps) {}

	async registerHolder(kind: string, options: LeaseKindOptions, hold: Holder): Promise<void> {
		if (this.stopped) {
			this.deps.logger.debug('Skipped lease kind registration: the lease provider has stopped', {
				kind,
			});
			return;
		}
		const { config } = this.deps;
		const leaseSeconds = options.leaseSeconds ?? config.leaseSeconds;
		try {
			assertLeaseTimings(
				{ leaseSeconds, renewSeconds: config.renewSeconds, marginSeconds: config.marginSeconds },
				`the leaseSeconds option of lease kind "${kind}"`,
			);
		} catch (error) {
			throw new InvalidLeaseKindOptionsError(kind, 'leaseSeconds', leaseSeconds, { cause: error });
		}

		const serverVersion = await this.readServerVersion();
		// Stop can run while the version read is pending.
		if (this.stopped) {
			this.deps.logger.debug('Skipped lease kind registration: the lease provider has stopped', {
				kind,
			});
			return;
		}
		const fenceBound = chooseFenceBound(serverVersion, {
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
			config,
			leases: this.deps.leases,
			kinds: this.deps.kinds,
			sessions: this.deps.sessions,
			txRunner: this.deps.txRunner,
			session: manager,
			fenceBound,
			clock: this.deps.clock,
			hold,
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
		manager.setListener(fanOutListener([claimer, this.startupListener(kind, sync)]));
		try {
			await manager.start();
		} catch (error) {
			// The kind stays unregistered, so its manager must stop beating; a retry starts a new manager.
			// Stop can wait one lease length for an insert that hangs, so the registration does not wait for it.
			this.managers.delete(kind);
			this.claimers.delete(kind);
			this.syncs.delete(kind);
			this.syncedKinds.delete(kind);
			if (sync) track(this.stoppingManagers, sync.stop());
			track(this.stoppingManagers, claimer.stop());
			track(this.stoppingManagers, manager.stop());
			throw error;
		}
		this.registeredKinds.add(kind);
		if (this.periodicTimer === undefined && !this.stopped) this.armPeriodicTimer();
	}

	private async readServerVersion(): Promise<number | undefined> {
		this.serverVersion ??= this.deps.leases.readPostgresServerVersion({});
		try {
			return await this.serverVersion;
		} catch (error) {
			this.serverVersion = undefined;
			throw error;
		}
	}

	registerSource(kind: string, source: LeaseSource): void {
		this.sources.set(kind, source);
	}

	async sync(kind: string, scope?: readonly string[]): Promise<void> {
		const sync = this.syncs.get(kind);
		if (!sync) throw new UnexpectedError(`Lease kind "${kind}" has no sync`);
		if (scope === undefined) {
			await sync.syncAll();
			return;
		}
		await sync.syncKeys(scope);
	}

	async status(kind: string, _keys: readonly string[]): Promise<LeaseStatus[]> {
		throw new UnexpectedError(`Lease status is not available for kind "${kind}"`);
	}

	/** Starts one full sync per kind, on the first session start in this process. */
	private startupListener(kind: string, sync: LeaseKindSync | undefined): LeaseSessionListener {
		return {
			onSessionStarted: () => {
				if (!sync || this.syncedKinds.has(kind)) return;
				this.syncedKinds.add(kind);
				track(this.startupSyncs, this.runStartupSync(kind, sync));
			},
			onSessionRenewed: () => {},
			onSessionLost: () => {},
		};
	}

	private async runStartupSync(kind: string, sync: LeaseKindSync): Promise<void> {
		try {
			await sync.syncAll();
		} catch (error) {
			if (this.stopped) return;
			// Registration must not fail here; the periodic pass repairs the gap.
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
		for (const kind of this.registeredKinds) {
			const sync = this.syncs.get(kind);
			if (!sync || this.periodicKinds.has(kind)) continue;
			this.periodicKinds.add(kind);
			track(this.periodicPasses, this.runPeriodicPass(kind, sync));
		}
	}

	/** Runs a full sync when this instance wins the kind's turn; the instance that moves lastFullSyncAt first wins. */
	private async runPeriodicPass(kind: string, sync: LeaseKindSync): Promise<void> {
		let takenAt: Date | undefined;
		try {
			takenAt = await this.deps.kinds.takeFullSyncTurn(kind, this.deps.config.fullPassSeconds, {});
			if (takenAt) await sync.syncAll();
		} catch (error) {
			if (takenAt) await this.returnFullSyncTurn(kind, takenAt);
			if (this.stopped) return;
			this.deps.logger.warn('Periodic lease sync failed', { kind, error });
		} finally {
			this.periodicKinds.delete(kind);
		}
	}

	private async returnFullSyncTurn(kind: string, takenAt: Date): Promise<void> {
		try {
			await this.deps.kinds.returnFullSyncTurn(kind, takenAt, {});
		} catch (error) {
			this.deps.logger.warn('Failed to hand back the full lease sync turn', { kind, error });
		}
	}

	async stop(): Promise<void> {
		this.stopping ??= this.shutDown();
		await this.stopping;
	}

	private async shutDown(): Promise<void> {
		this.stopped = true;
		clearTimeout(this.periodicTimer);
		this.periodicTimer = undefined;
		// Claimers stop first, so holders release their leases while the session row still exists.
		await Promise.allSettled([
			...[...this.syncs.values()].map(async (sync) => await sync.stop()),
			...[...this.claimers.values()].map(async (claimer) => await claimer.stop()),
			...this.startupSyncs,
			...this.periodicPasses,
		]);
		const stops = [...this.managers.values()].map(async (manager) => await manager.stop());
		await Promise.allSettled([...stops, ...this.stoppingManagers]);
	}
}
