import type { Logger } from '@n8n/backend-common';
import type { LeasesConfig } from '@n8n/config';
import type {
	ClaimableFilter,
	ClaimableLease,
	LeaseKindRepository,
	LeaseRepository,
	LeaseSessionRepository,
	TransactionRunner,
} from '@n8n/db';
import type { Lease, LeaseMetrics } from '@n8n/leases';

import { backoffSeconds } from './claim-backoff';
import type { LeaseTransaction } from './durable-lease.service';
import type { FenceBound } from './fence-bound';
import { HeldLease } from './held-lease';
import type { LeaseSessionListener, SessionClock } from './lease-session-manager';
import { track } from './promises';

export interface LeaseClaimerDeps {
	kind: string;
	maxFailedStarts: number | null;
	config: Pick<
		LeasesConfig,
		| 'claimPollMs'
		| 'claimPollJitterRatio'
		| 'claimBatch'
		| 'backoffBaseSeconds'
		| 'backoffMaxSeconds'
		| 'renewSeconds'
	>;
	leases: LeaseRepository;
	kinds: LeaseKindRepository;
	sessions: LeaseSessionRepository;
	txRunner: TransactionRunner;
	session: {
		readonly currentSessionId: string | undefined;
		readonly remainingMs: number | undefined;
	};
	fenceBound: FenceBound;
	clock: SessionClock;
	hold: (lease: Lease<LeaseTransaction>) => Promise<void>;
	logger: Logger;
	metrics: LeaseMetrics;
}

export class LeaseClaimer implements LeaseSessionListener {
	private readonly heldLeasesByKey = new Map<string, HeldLease>();

	private readonly holdersInFlight = new Set<Promise<void>>();

	// Leases not yet ended; `heldLeasesByKey` keeps an aborted lease until its holder returns.
	private heldCount = 0;

	private readyCount = 0;

	private polling = false;

	private stopped = false;

	private pollTimer: NodeJS.Timeout | undefined;

	private claimNotBefore = 0;

	constructor(private readonly deps: LeaseClaimerDeps) {}

	onSessionStarted(_sessionId: string): void {
		// A new session waits one renewal interval before it claims, because its view of the live sessions is new.
		this.claimNotBefore = this.deps.clock.monotonicMs() + this.deps.config.renewSeconds * 1000;
		if (this.stopped || this.polling) return;
		this.polling = true;
		this.schedulePoll();
	}

	onSessionLost(_sessionId: string): void {
		for (const lease of this.heldLeasesByKey.values()) lease.abort('lost');
	}

	async stop(): Promise<void> {
		this.stopped = true;
		clearTimeout(this.pollTimer);
		this.pollTimer = undefined;
		for (const lease of this.heldLeasesByKey.values()) lease.abort('shutdown');
		await Promise.all(this.holdersInFlight);
	}

	private schedulePoll(): void {
		if (this.stopped) return;
		// Jitter every poll, the first included, so instances that start together do not poll together.
		const jitter = 1 + (Math.random() * 2 - 1) * this.deps.config.claimPollJitterRatio;
		this.pollTimer = setTimeout(() => {
			this.pollTimer = undefined;
			void this.pollLoop().finally(() => this.schedulePoll());
		}, this.deps.config.claimPollMs * jitter);
	}

	private async pollLoop(): Promise<void> {
		try {
			let batchFull = true;
			while (batchFull && !this.stopped) batchFull = await this.claimRound();
		} catch (error) {
			this.deps.logger.warn('Lease claim round failed', { kind: this.deps.kind, error });
		}
	}

	private async claimRound(): Promise<boolean> {
		const { kind, config, leases, kinds, sessions, txRunner, session, metrics } = this.deps;
		const sessionId = session.currentSessionId;
		if (sessionId === undefined) return false;
		if (this.deps.clock.monotonicMs() < this.claimNotBefore) return false;

		const filter = this.claimableFilter(sessionId);
		if (!(await leases.hasClaimableWithoutLocking(filter, {}))) {
			// Every round writes the gauge, because the host drops writes until its metrics start.
			metrics.setLeasesHeld(kind, this.heldCount);
			metrics.setLeasesReady(kind, this.readyCount);
			return false;
		}

		const claimed = await txRunner.run({}, async (ctx) => {
			const counter = await kinds.lockAndFetchTokenCounter(kind, ctx);
			if (counter === undefined) return [];
			// The session can expire while the claim waits for the kind lock.
			if (!(await sessions.existsUnexpired(sessionId, ctx))) return [];
			const rows = await leases.lockAndFetchClaimable(filter, config.claimBatch, ctx);
			// `advanceTokenCounter` rejects a count of zero.
			if (rows.length === 0) return [];
			await kinds.advanceTokenCounter(kind, rows.length, ctx);
			const assignments = rows.map((row, i) => {
				const failedStartAttempts = row.failedStartAttempts + 1;
				return {
					key: row.key,
					fencingToken: counter + i + 1,
					failedStartAttempts,
					backoffSeconds: backoffSeconds(
						failedStartAttempts,
						config.backoffBaseSeconds,
						config.backoffMaxSeconds,
					),
				};
			});
			await leases.assignToSession(kind, sessionId, assignments, ctx);
			return rows.map((row, i) => ({ row, fencingToken: assignments[i].fencingToken }));
		});

		// Counts every committed claim, also one not started because the claimer stopped or the session changed.
		if (claimed.length > 0) metrics.recordClaims(kind, claimed.length);
		// Holders start only after commit, and a session that has since been replaced no longer holds these rows.
		if (this.stopped || session.currentSessionId !== sessionId) return false;
		for (const { row, fencingToken } of claimed) this.startHolder(row, fencingToken, sessionId);
		metrics.setLeasesHeld(kind, this.heldCount);
		metrics.setLeasesReady(kind, this.readyCount);
		return claimed.length === config.claimBatch;
	}

	private claimableFilter(sessionId: string): ClaimableFilter {
		return {
			leaseKind: this.deps.kind,
			claimingSessionId: sessionId,
			maxFailedStartAttempts: this.deps.maxFailedStarts,
			excludedKeys: [],
		};
	}

	private startHolder(row: ClaimableLease, fencingToken: number, leaseSessionId: string): void {
		const lease = new HeldLease({
			kind: this.deps.kind,
			key: row.key,
			data: row.data,
			fencingToken,
			leaseSessionId,
			createdAtMs: this.deps.clock.monotonicMs(),
			leases: this.deps.leases,
			onEnded: () => this.leaseEnded(lease),
			onReady: () => this.leaseReady(),
			onFenceChecked: (held) =>
				this.deps.metrics.recordFenceCheck(this.deps.kind, held ? 'held' : 'refused'),
			// Undefined once the manager's session is not this lease's session.
			remainingMs: () => {
				const { session } = this.deps;
				return session.currentSessionId === leaseSessionId ? session.remainingMs : undefined;
			},
			fenceBound: this.deps.fenceBound,
		});
		this.heldLeasesByKey.set(lease.key, lease);
		this.heldCount++;
		track(this.holdersInFlight, this.runHolder(lease));
	}

	private async runHolder(lease: HeldLease): Promise<void> {
		const { kind, hold, leases, logger } = this.deps;
		try {
			await hold(lease);
		} catch (error) {
			logger.debug('Lease holder failed', { kind, key: lease.key, error });
		}
		try {
			await leases.releaseIfStillHeld(lease.fence, {});
		} catch (error) {
			logger.warn('Failed to release lease', { kind, key: lease.key, error });
		}
		lease.finish();
		// A newer lease of the same key can replace this one before this holder finishes.
		if (this.heldLeasesByKey.get(lease.key) === lease) this.heldLeasesByKey.delete(lease.key);
	}

	private leaseReady(): void {
		this.readyCount++;
		this.deps.metrics.setLeasesReady(this.deps.kind, this.readyCount);
	}

	private leaseEnded(lease: HeldLease): void {
		this.heldCount--;
		this.deps.metrics.setLeasesHeld(this.deps.kind, this.heldCount);
		if (!lease.isReady) return;
		this.readyCount--;
		this.deps.metrics.setLeasesReady(this.deps.kind, this.readyCount);
	}
}
