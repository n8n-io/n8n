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
import { LeaseSessionManager, type SessionClock } from './lease-session-manager';
import { assertLeaseTimings } from './lease-timings';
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

type Holder = (lease: Lease<LeaseTransaction>) => Promise<void>;

export class DatabaseLeaseProvider implements LeaseProvider<LeaseTransaction> {
	private readonly sources = new Map<string, LeaseSource>();

	private readonly managers = new Map<string, LeaseSessionManager>();

	private readonly claimers = new Map<string, LeaseClaimer>();

	private readonly stoppingManagers = new Set<Promise<void>>();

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
		this.managers.set(kind, manager);
		this.claimers.set(kind, claimer);
		manager.setListener(claimer);
		try {
			await manager.start();
		} catch (error) {
			// The kind stays unregistered, so its manager must stop beating; a retry starts a new manager.
			// Stop can wait one lease length for an insert that hangs, so the registration does not wait for it.
			this.managers.delete(kind);
			this.claimers.delete(kind);
			track(this.stoppingManagers, claimer.stop());
			track(this.stoppingManagers, manager.stop());
			throw error;
		}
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

	async sync(kind: string, _scope?: readonly string[]): Promise<void> {
		throw new UnexpectedError(`Lease sync is not available for kind "${kind}"`);
	}

	async status(kind: string, _keys: readonly string[]): Promise<LeaseStatus[]> {
		throw new UnexpectedError(`Lease status is not available for kind "${kind}"`);
	}

	async stop(): Promise<void> {
		this.stopping ??= this.shutDown();
		await this.stopping;
	}

	private async shutDown(): Promise<void> {
		this.stopped = true;
		// Claimers stop first, so holders release their leases while the session row still exists.
		await Promise.allSettled(
			[...this.claimers.values()].map(async (claimer) => await claimer.stop()),
		);
		const stops = [...this.managers.values()].map(async (manager) => await manager.stop());
		await Promise.allSettled([...stops, ...this.stoppingManagers]);
	}
}
