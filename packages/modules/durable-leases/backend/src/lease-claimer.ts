import type { Logger } from '@n8n/backend-common';
import type { LeasesConfig } from '@n8n/config';
import type {
	ClaimableFilter,
	ClaimableLease,
	HeldLeaseToken,
	LeaseHoldEnding,
	LeaseKindRepository,
	LeaseRepository,
	LeaseSessionRepository,
	TransactionRunner,
} from '@n8n/db';
import type { Lease } from '@n8n/leases';

import { backoffSeconds, jitteredRuntimeBackoffSeconds } from './claim-backoff';
import type { LeaseTransaction } from './durable-lease.service';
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
		| 'heldLeaseCheckTimeoutMs'
		| 'backoffBaseSeconds'
		| 'backoffMaxSeconds'
		| 'runtimeBackoffSeconds'
	>;
	leases: LeaseRepository;
	kinds: LeaseKindRepository;
	sessions: LeaseSessionRepository;
	txRunner: TransactionRunner;
	session: { readonly currentSessionId: string | undefined };
	clock: SessionClock;
	hold: (lease: Lease<LeaseTransaction>) => Promise<void>;
	logger: Logger;
}

const UNSHOWABLE_ERROR_MESSAGE = 'Holder failed with a value that cannot be shown as text';

/** Never throws: it runs in the holder's catch block, and a throw would skip the release. */
function messageOf(error: unknown): string {
	try {
		if (error instanceof Error && typeof error.message === 'string') return error.message;
		return String(error);
	} catch {
		return UNSHOWABLE_ERROR_MESSAGE;
	}
}

export class LeaseClaimer implements LeaseSessionListener {
	private readonly heldLeasesByKey = new Map<string, HeldLease>();

	private readonly holdersInFlight = new Set<Promise<void>>();

	private readonly keysWithUnfinishedHolders = new Set<string>();

	private polling = false;

	private checkingHeldLeases = false;

	private queuedCheckSessionId: string | undefined;

	private abandonedReadPending = false;

	private stopped = false;

	private pollTimer: NodeJS.Timeout | undefined;

	private pollInFlight: Promise<void> | undefined;

	constructor(private readonly deps: LeaseClaimerDeps) {}

	onSessionStarted(_sessionId: string): void {
		if (this.stopped || this.polling) return;
		this.polling = true;
		this.schedulePoll();
	}

	onSessionRenewed(sessionId: string): void {
		if (this.stopped) return;
		if (this.checkingHeldLeases) {
			// Queue one follow-up check so a renewal during a running check is not dropped.
			this.queuedCheckSessionId = sessionId;
			return;
		}
		this.checkingHeldLeases = true;
		void this.checkHeldLeases(sessionId).finally(() => {
			this.checkingHeldLeases = false;
			const queued = this.queuedCheckSessionId;
			this.queuedCheckSessionId = undefined;
			if (queued !== undefined && !this.stopped) this.onSessionRenewed(queued);
		});
	}

	onSessionLost(_sessionId: string): void {
		for (const lease of this.heldLeasesByKey.values()) lease.abort('lost');
	}

	async stop(): Promise<void> {
		this.stopped = true;
		clearTimeout(this.pollTimer);
		this.pollTimer = undefined;
		for (const lease of this.heldLeasesByKey.values()) lease.abort('shutdown');
		// The session manager stops after this, so no claim transaction may still be open.
		await Promise.all([this.pollInFlight, ...this.holdersInFlight]);
	}

	private async checkHeldLeases(sessionId: string): Promise<void> {
		const { kind, config, clock, leases, logger } = this.deps;
		// An abandoned read can still hold a pooled connection, so at most one may be pending.
		if (this.abandonedReadPending) {
			logger.debug('Skipped held lease check while an abandoned read is pending', {
				kind,
				sessionId,
			});
			return;
		}
		const readStartedMs = clock.monotonicMs();
		const read = leases.fetchHeldKeysAndTokens(kind, sessionId, config.heldLeaseCheckTimeoutMs, {});
		let timer: NodeJS.Timeout | undefined;
		// The database timeout cannot end a read on a dead connection, so the check also gives up on its own.
		const timedOut = new Promise<'timedOut'>((resolve) => {
			timer = setTimeout(() => resolve('timedOut'), config.heldLeaseCheckTimeoutMs);
		});
		let rows: HeldLeaseToken[] | 'timedOut';
		try {
			rows = await Promise.race([read, timedOut]);
		} catch (error) {
			// A failed read aborts nothing; the next renewal checks again.
			logger.warn('Failed to check held leases', { kind, sessionId, error });
			return;
		} finally {
			clearTimeout(timer);
		}
		if (rows === 'timedOut') {
			this.abandonedReadPending = true;
			const settle = () => {
				this.abandonedReadPending = false;
			};
			void read.then(settle, settle);
			logger.warn('Held lease check timed out', {
				kind,
				sessionId,
				timeoutMs: config.heldLeaseCheckTimeoutMs,
			});
			return;
		}
		const tokensByKey = new Map(rows.map((row) => [row.key, row.fencingToken]));
		for (const lease of this.heldLeasesByKey.values()) {
			// The read can miss a lease claimed after it started, so a missing row does not prove that the lease is lost.
			if (lease.leaseSessionId !== sessionId || lease.createdAtMs >= readStartedMs) continue;
			if (tokensByKey.get(lease.key) !== lease.fencingToken) lease.abort('lost');
		}
	}

	private schedulePoll(): void {
		if (this.stopped) return;
		// Jitter every poll, the first included, so instances that start together do not poll together.
		const jitter = 1 + (Math.random() * 2 - 1) * this.deps.config.claimPollJitterRatio;
		this.pollTimer = setTimeout(() => {
			this.pollTimer = undefined;
			this.pollInFlight = this.pollLoop().finally(() => {
				this.pollInFlight = undefined;
				this.schedulePoll();
			});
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
		const { kind, config, leases, kinds, sessions, txRunner, session } = this.deps;
		const sessionId = session.currentSessionId;
		if (sessionId === undefined) return false;

		const filter = this.claimableFilter(sessionId);
		if (!(await leases.hasClaimableWithoutLocking(filter, {}))) return false;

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

		// Holders start only after commit, and a session that has since been replaced no longer holds these rows.
		if (this.stopped || session.currentSessionId !== sessionId) return false;
		for (const { row, fencingToken } of claimed) this.startHolder(row, fencingToken, sessionId);
		return claimed.length === config.claimBatch;
	}

	private claimableFilter(sessionId: string): ClaimableFilter {
		return {
			leaseKind: this.deps.kind,
			claimingSessionId: sessionId,
			maxFailedStartAttempts: this.deps.maxFailedStarts,
			excludedKeys: [...this.keysWithUnfinishedHolders],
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
		});
		this.heldLeasesByKey.set(lease.key, lease);
		this.keysWithUnfinishedHolders.add(lease.key);
		track(this.holdersInFlight, this.runHolder(lease));
	}

	private endingOf(lease: HeldLease, threw: boolean, message: string): LeaseHoldEnding {
		const { endReason } = lease;
		if (!lease.isReady) {
			// A lost session or a shutdown aborts the holder before it had a fair start.
			if (endReason === 'lost' || endReason === 'shutdown') return { type: 'start-given-back' };
			return { type: 'start-failed', error: threw ? message : 'Holder returned before ready' };
		}
		if (endReason === undefined && threw) {
			return {
				type: 'run-failed',
				error: message,
				backoffSeconds: jitteredRuntimeBackoffSeconds(
					this.deps.config.runtimeBackoffSeconds,
					Math.random(),
				),
			};
		}
		return { type: 'released' };
	}

	private async runHolder(lease: HeldLease): Promise<void> {
		const { kind, hold, leases, logger } = this.deps;
		let threw = false;
		let message = '';
		try {
			await hold(lease);
		} catch (error) {
			threw = true;
			message = messageOf(error);
			logger.warn('Lease holder failed', { kind, key: lease.key, error });
		}
		try {
			await leases.releaseIfStillHeld(lease.fence, this.endingOf(lease, threw, message), {});
		} catch (error) {
			logger.warn('Failed to release lease', { kind, key: lease.key, error });
		}
		// Guards against a claim that returns a key whose holder has not finished.
		if (this.heldLeasesByKey.get(lease.key) === lease) this.heldLeasesByKey.delete(lease.key);
		// Remove the key only after the holder and its release settle, so this process never runs two holders for one key.
		this.keysWithUnfinishedHolders.delete(lease.key);
	}
}
