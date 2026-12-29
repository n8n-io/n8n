import type { Logger } from '@n8n/backend-common';
import type { LeasesConfig } from '@n8n/config';
import type {
	ClaimableFilter,
	ClaimableLease,
	HeldLeaseToken,
	LeaseHoldEnding,
	LeaseHolderFence,
	LeaseKindRepository,
	LeaseRepository,
	LeaseSessionRepository,
	StoredLeaseKey,
	TransactionRunner,
} from '@n8n/db';
import { OperationalError } from '@n8n/errors';
import type { LeaseMetrics } from '@n8n/leases';
import { withTimeout } from '@n8n/utils/promise/with-timeout';

import { backoffSeconds, jitteredRuntimeBackoffSeconds } from './claim-backoff';
import type { FenceBound } from './fence-bound';
import { HeldLease } from './held-lease';
import { canonicalLeaseKey } from './lease-key';
import type { LeaseSessionListener, SessionClock } from './lease-session-manager';
import { settled, track } from './promises';

export interface LeaseClaimerDeps {
	kind: string;
	maxFailedStarts: number | null;
	startTimeoutSeconds: number;
	config: Pick<
		LeasesConfig,
		| 'claimPollMs'
		| 'claimPollJitterRatio'
		| 'claimBatch'
		| 'heldLeaseCheckTimeoutMs'
		| 'backoffBaseSeconds'
		| 'backoffMaxSeconds'
		| 'runtimeBackoffSeconds'
		| 'renewSeconds'
		| 'renewJitterRatio'
		| 'handoverSeconds'
		| 'disarmGraceSeconds'
		| 'shutdownGraceSeconds'
		| 'marginSeconds'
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
	hold: (lease: HeldLease) => Promise<void>;
	logger: Logger;
	metrics: LeaseMetrics;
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

interface FailedRelease {
	lease: HeldLease;
	ending: LeaseHoldEnding;
}

export class LeaseClaimer implements LeaseSessionListener {
	private readonly heldLeasesByKey = new Map<string, HeldLease>();

	private readonly holdersInFlight = new Set<Promise<void>>();

	private readonly keysWithUnfinishedHolders = new Map<string, StoredLeaseKey>();

	private readonly failedReleases: FailedRelease[] = [];

	// Leases not yet ended; `heldLeasesByKey` keeps an aborted lease until its holder returns.
	private heldCount = 0;

	private readyCount = 0;

	private polling = false;

	private checkingHeldLeases = false;

	private queuedCheckSessionId: string | undefined;

	private retryRun: Promise<void> | undefined;

	private abandonedReadPending = false;

	private stopped = false;

	private stopping: Promise<void> | undefined;

	private pollTimer: NodeJS.Timeout | undefined;

	private pollInFlight: Promise<void> | undefined;

	private unconfirmedClaim: LeaseHolderFence[] = [];

	private lastSuccessfulCheckStartMs = 0;

	constructor(private readonly deps: LeaseClaimerDeps) {}

	onSessionStarted(_sessionId: string): void {
		this.lastSuccessfulCheckStartMs = this.deps.clock.monotonicMs();
		if (this.stopped || this.polling) return;
		this.polling = true;
		this.schedulePoll();
	}

	onSessionRenewed(sessionId: string): void {
		if (this.stopped) return;
		// One run at a time, because a release that timed out can still hold a pooled connection.
		if (this.retryRun === undefined) {
			this.retryRun = this.retryFailedReleases().finally(() => {
				this.retryRun = undefined;
			});
		}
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
			if (queued !== undefined && !this.stopped && queued === this.deps.session.currentSessionId)
				this.onSessionRenewed(queued);
		});
	}

	onSessionLost(_sessionId: string): void {
		this.abortAllLost();
	}

	async stop(): Promise<void> {
		this.stopping ??= this.shutDown();
		await this.stopping;
	}

	private async shutDown(): Promise<void> {
		this.stopped = true;
		clearTimeout(this.pollTimer);
		this.pollTimer = undefined;
		for (const lease of this.heldLeasesByKey.values()) lease.abort('shutdown');
		await this.waitForRoundAndHolders();
		await this.releaseSession();
	}

	/** Waits at most the shutdown grace, then warns for each holder and claim round still running. */
	private async waitForRoundAndHolders(): Promise<void> {
		const { kind, logger } = this.deps;
		const { shutdownGraceSeconds } = this.deps.config;
		const roundAndHolders = Promise.all([this.pollInFlight, ...this.holdersInFlight]);
		await settled(
			withTimeout(roundAndHolders, shutdownGraceSeconds * 1000, () => new Error('timeout')),
		);
		for (const key of this.keysWithUnfinishedHolders.values()) {
			logger.warn('Lease holder did not return within the shutdown grace', {
				kind,
				key,
				shutdownGraceSeconds,
			});
		}
		if (this.pollInFlight) {
			logger.warn('Lease claim round did not finish within the shutdown grace', {
				kind,
				shutdownGraceSeconds,
			});
		}
	}

	private async releaseSession(): Promise<void> {
		const { kind, leases, logger, metrics, session } = this.deps;
		// Failed releases go first, because the session release gives back each row still in the session.
		await this.retryRun;
		let databaseAnswers = true;
		for (const { lease, ending } of this.failedReleases.splice(0)) {
			if (databaseAnswers) databaseAnswers = await this.releaseOrWarn(lease, ending);
		}
		const sessionId = session.currentSessionId;
		if (sessionId !== undefined) {
			const fencingTokens = [...this.heldLeasesByKey.values()]
				.filter((lease) => lease.leaseSessionId === sessionId && this.startTimedOut(lease))
				.map((lease) => lease.fencingToken);
			const startFailed =
				fencingTokens.length > 0 ? { fencingTokens, error: this.startTimeoutError } : null;
			try {
				await leases.releaseAllOfSession(kind, sessionId, startFailed, {});
			} catch (error) {
				logger.warn('Failed to release the leases of the session', { kind, sessionId, error });
				metrics.recordError(kind, 'release');
			}
		}
	}

	/** Keeps a release that throws or times out, so the next renewal sends it again, and returns its error. */
	private async releaseError(lease: HeldLease, ending: LeaseHoldEnding): Promise<unknown> {
		const { kind, config, leases, metrics } = this.deps;
		const timeoutMs = config.heldLeaseCheckTimeoutMs;
		let releaseError: unknown;
		try {
			const write = leases.releaseIfStillHeld(lease.fence, ending, timeoutMs, {});
			// The database timeout cannot end a write on a dead connection, so the release also gives up on its own.
			await withTimeout(write, timeoutMs, () => new OperationalError('Lease release timed out'));
		} catch (error) {
			releaseError = error ?? new OperationalError('Lease release failed');
			metrics.recordError(kind, 'release');
			this.failedReleases.push({ lease, ending });
		}
		return releaseError;
	}

	/** Returns false if the release failed. */
	private async releaseOrWarn(lease: HeldLease, ending: LeaseHoldEnding): Promise<boolean> {
		const error = await this.releaseError(lease, ending);
		if (error !== undefined) {
			this.deps.logger.warn('Failed to release lease', {
				kind: this.deps.kind,
				key: lease.key,
				error,
			});
		}
		return error === undefined;
	}

	private async retryFailedReleases(): Promise<void> {
		let failedAgain = 0;
		let lastError: unknown;
		for (const failed of this.failedReleases.splice(0)) {
			// Kept for the shutdown pass in `releaseSession`.
			if (this.stopped) this.failedReleases.push(failed);
			else {
				const error = await this.releaseError(failed.lease, failed.ending);
				if (error !== undefined) {
					failedAgain++;
					lastError = error;
				}
			}
		}
		if (failedAgain > 0) {
			const { kind, logger } = this.deps;
			logger.warn('Failed to send failed lease releases again', {
				kind,
				failedAgain,
				error: lastError,
			});
		}
	}

	private async checkHeldLeases(sessionId: string): Promise<void> {
		const { kind, config, clock, leases, logger, session } = this.deps;
		// An abandoned read can still hold a pooled connection, so at most one may be pending.
		if (this.abandonedReadPending) {
			logger.debug('Skipped held lease check while an abandoned read is pending', {
				kind,
				sessionId,
			});
			this.deps.metrics.recordError(kind, 'held-check-timeout');
			this.abortAllIfChecksStale(sessionId);
			return;
		}
		const readStartedMs = clock.monotonicMs();
		const read = leases.fetchHeldIdsAndTokens(kind, sessionId, config.heldLeaseCheckTimeoutMs, {});
		let timer: NodeJS.Timeout | undefined;
		// The database timeout cannot end a read on a dead connection, so the check also gives up on its own.
		const timedOut = new Promise<'timedOut'>((resolve) => {
			timer = setTimeout(() => resolve('timedOut'), config.heldLeaseCheckTimeoutMs);
		});
		let rows: HeldLeaseToken[] | 'timedOut';
		try {
			rows = await Promise.race([read, timedOut]);
		} catch (error) {
			logger.warn('Failed to check held leases', { kind, sessionId, error });
			this.deps.metrics.recordError(kind, 'held-check');
			// Failed reads cannot show a revoke, so past the threshold the holder gives up every lease before another instance may claim one.
			this.abortAllIfChecksStale(sessionId);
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
			this.deps.metrics.recordError(kind, 'held-check-timeout');
			this.abortAllIfChecksStale(sessionId);
			return;
		}
		// A read proves the state only as of its start.
		if (session.currentSessionId === sessionId) this.lastSuccessfulCheckStartMs = readStartedMs;
		const rowsById = new Map(rows.map((row) => [row.id, row]));
		for (const lease of this.heldLeasesByKey.values()) {
			// The read can miss a lease claimed after it started, so a missing row does not prove that the lease is lost.
			if (lease.leaseSessionId !== sessionId || lease.createdAtMs >= readStartedMs) continue;
			const row = rowsById.get(lease.id);
			if (row?.fencingToken !== lease.fencingToken || row.revoked) lease.abort('lost');
		}
	}

	/** Time since the start of the last successful read after which a held lease can no longer be trusted. */
	private failSafeMs(): number {
		const {
			handoverSeconds,
			renewSeconds,
			renewJitterRatio,
			marginSeconds,
			heldLeaseCheckTimeoutMs,
		} = this.deps.config;
		return (
			(handoverSeconds - (renewSeconds * (1 + renewJitterRatio) + marginSeconds)) * 1000 -
			heldLeaseCheckTimeoutMs
		);
	}

	private abortAllIfChecksStale(sessionId: string): void {
		const { kind, clock, logger, session } = this.deps;
		if (session.currentSessionId !== sessionId) return;
		const elapsedMs = clock.monotonicMs() - this.lastSuccessfulCheckStartMs;
		const failSafeMs = this.failSafeMs();
		if (elapsedMs <= failSafeMs) return;
		let gaveUpAny = false;
		for (const lease of this.heldLeasesByKey.values()) {
			if (lease.abort('lost')) gaveUpAny = true;
		}
		if (gaveUpAny) {
			logger.warn('Gave up held leases after no held lease check succeeded', {
				kind,
				sessionId,
				elapsedMs,
				failSafeMs,
			});
			this.deps.metrics.recordError(kind, 'fail-safe');
		}
	}

	private abortAllLost(): void {
		for (const lease of this.heldLeasesByKey.values()) lease.abort('lost');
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
			this.deps.metrics.recordError(this.deps.kind, 'claim-round');
		}
	}

	private async claimRound(): Promise<boolean> {
		const { kind, config, leases, kinds, sessions, txRunner, session, metrics, clock } = this.deps;
		const sessionId = session.currentSessionId;
		if (sessionId === undefined) return false;

		// Runs before the next claim, which can reuse the token of a rolled-back claim on the same row.
		await this.releaseUnconfirmedClaim();

		const filter = this.claimableFilter(sessionId);
		if (!(await leases.hasClaimableWithoutLocking(filter, {}))) {
			// Every round with a session writes the gauges, because the host drops writes until its metrics start.
			metrics.setLeasesHeld(kind, this.heldCount);
			metrics.setLeasesReady(kind, this.readyCount);
			return false;
		}

		const claimed = await txRunner.run({}, async (ctx) => {
			const counter = await kinds.lockAndFetchTokenCounter(kind, ctx);
			if (counter === undefined) return [];
			// The session can expire while the claim waits for the kind lock.
			if (!(await sessions.existsUnexpired(sessionId, ctx))) return [];
			const lockReadAtMs = clock.monotonicMs();
			const rows = await leases.lockAndFetchClaimable(filter, config.claimBatch, ctx);
			// `advanceTokenCounter` rejects a count of zero.
			if (rows.length === 0) return [];
			await kinds.advanceTokenCounter(kind, rows.length, ctx);
			const assignments = rows.map((row, i) => {
				const failedStartAttempts = row.failedStartAttempts + 1;
				return {
					id: row.id,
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
			this.unconfirmedClaim = assignments.map(({ id, fencingToken }) => ({
				leaseKind: kind,
				id,
				leaseSessionId: sessionId,
				fencingToken,
			}));
			return rows.map((row, i) => ({
				row,
				fencingToken: assignments[i].fencingToken,
				failedStartAttempts: assignments[i].failedStartAttempts,
				lockReadAtMs,
			}));
		});
		this.unconfirmedClaim = [];

		// Counts every committed claim, also one not started because the claimer stopped or the session changed.
		if (claimed.length > 0) metrics.recordClaims(kind, claimed.length);
		// Holders start only after commit, and a session that has since been replaced no longer holds these rows.
		if (this.stopped || session.currentSessionId !== sessionId) return false;
		for (const { row, fencingToken, failedStartAttempts, lockReadAtMs } of claimed) {
			this.startHolder(row, fencingToken, failedStartAttempts, sessionId, lockReadAtMs);
		}
		metrics.setLeasesHeld(kind, this.heldCount);
		metrics.setLeasesReady(kind, this.readyCount);
		return claimed.length === config.claimBatch;
	}

	private async releaseUnconfirmedClaim(): Promise<void> {
		if (this.unconfirmedClaim.length > 0) {
			const { kind, leases, kinds, txRunner } = this.deps;
			await txRunner.run({}, async (ctx) => {
				// The kind lock waits for a claim commit that is still in progress, so the releases see its result.
				await kinds.lockAndFetchTokenCounter(kind, ctx);
				for (const fence of this.unconfirmedClaim) {
					await leases.releaseIfStillHeld(
						fence,
						{ type: 'start-given-back' },
						this.deps.config.heldLeaseCheckTimeoutMs,
						ctx,
					);
				}
			});
			this.unconfirmedClaim = [];
		}
	}

	private claimableFilter(sessionId: string): ClaimableFilter {
		return {
			leaseKind: this.deps.kind,
			claimingSessionId: sessionId,
			maxFailedStartAttempts: this.deps.maxFailedStarts,
			excludedKeys: [...this.keysWithUnfinishedHolders.values()],
			handoverSeconds: this.deps.config.handoverSeconds,
		};
	}

	private startHolder(
		row: ClaimableLease,
		fencingToken: number,
		failedStartAttempts: number,
		leaseSessionId: string,
		lockReadAtMs: number,
	): void {
		const createdAtMs = this.deps.clock.monotonicMs();
		const revokedBeforeStartMs =
			row.revokedAt === null
				? undefined
				: row.lockedAt.getTime() - row.revokedAt.getTime() + (createdAtMs - lockReadAtMs);
		const lease = new HeldLease({
			kind: this.deps.kind,
			id: row.id,
			key: row.key,
			data: row.data,
			fencingToken,
			leaseSessionId,
			createdAtMs,
			leases: this.deps.leases,
			onEnded: () => this.leaseEnded(lease),
			onReady: () => this.leaseReady(createdAtMs, revokedBeforeStartMs),
			onFenceChecked: (held) =>
				this.deps.metrics.recordFenceCheck(this.deps.kind, held ? 'held' : 'refused'),
			// Undefined once the manager's session is not this lease's session.
			remainingMs: () => {
				const { session } = this.deps;
				return session.currentSessionId === leaseSessionId ? session.remainingMs : undefined;
			},
			readyTimeoutMs: this.deps.startTimeoutSeconds * 1000,
			fenceBound: this.deps.fenceBound,
		});
		const canonicalKey = canonicalLeaseKey(lease.key);
		this.heldLeasesByKey.set(canonicalKey, lease);
		this.keysWithUnfinishedHolders.set(canonicalKey, lease.key);
		this.heldCount++;
		track(this.holdersInFlight, this.runHolder(lease, failedStartAttempts));
	}

	private get startTimeoutError(): string {
		return `Holder did not become ready within ${this.deps.startTimeoutSeconds} seconds`;
	}

	private startTimedOut(lease: HeldLease): boolean {
		return !lease.isReady && lease.getEndReason() === 'start-timeout';
	}

	private endingOf(lease: HeldLease, threw: boolean, message: string): LeaseHoldEnding {
		const endReason = lease.getEndReason();
		if (this.startTimedOut(lease)) return { type: 'start-failed', error: this.startTimeoutError };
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

	private async runHolder(lease: HeldLease, failedStartAttempts: number): Promise<void> {
		const { kind, hold, logger, startTimeoutSeconds, config, maxFailedStarts, metrics } = this.deps;
		let threw = false;
		let message = '';
		const startTimer = setTimeout(() => {
			if (!lease.isReady) lease.abort('start-timeout');
		}, startTimeoutSeconds * 1000);
		let graceTimer: NodeJS.Timeout | undefined;
		const onAbort = () => {
			graceTimer = setTimeout(() => {
				logger.warn('Lease holder did not return after its lease ended', {
					kind,
					key: lease.key,
					reason: lease.getEndReason(),
					disarmGraceSeconds: config.disarmGraceSeconds,
				});
			}, config.disarmGraceSeconds * 1000);
		};
		// Attached before `hold` so an abort in the holder's first tick still arms the warning.
		lease.signal.addEventListener('abort', onAbort, { once: true });
		try {
			await hold(lease);
		} catch (error) {
			threw = true;
			message = messageOf(error);
			logger.warn('Lease holder failed', { kind, key: lease.key, error });
			if (lease.getEndReason() === undefined) metrics.recordError(kind, 'holder');
		}
		// The lease stays registered during the release write, so a later abort must not arm a warning.
		lease.signal.removeEventListener('abort', onAbort);
		clearTimeout(graceTimer);
		await lease.readyCallSettled();
		clearTimeout(startTimer);
		const ending = this.endingOf(lease, threw, message);
		// The claim already wrote the attempt, so the lease leaves the claim set also when the release fails.
		if (ending.type === 'start-failed' && failedStartAttempts === maxFailedStarts) {
			metrics.recordParked(kind);
		}
		await this.releaseOrWarn(lease, ending);
		lease.finish();
		const canonicalKey = canonicalLeaseKey(lease.key);
		// Guards against a claim that returns a key whose holder has not finished.
		if (this.heldLeasesByKey.get(canonicalKey) === lease) this.heldLeasesByKey.delete(canonicalKey);
		// Remove the key only after the holder returns and its release settles or times out, so this process never runs two holders for one key.
		this.keysWithUnfinishedHolders.delete(canonicalKey);
	}

	private leaseReady(createdAtMs: number, revokedBeforeStartMs: number | undefined): void {
		const { kind, clock, metrics } = this.deps;
		this.readyCount++;
		metrics.setLeasesReady(kind, this.readyCount);
		const claimToReadyMs = clock.monotonicMs() - createdAtMs;
		metrics.recordClaimToReady(kind, claimToReadyMs / 1000);
		if (revokedBeforeStartMs !== undefined) {
			metrics.recordHandover(kind, (revokedBeforeStartMs + claimToReadyMs) / 1000);
		}
	}

	private leaseEnded(lease: HeldLease): void {
		this.heldCount--;
		this.deps.metrics.setLeasesHeld(this.deps.kind, this.heldCount);
		if (!lease.isReady) return;
		this.readyCount--;
		this.deps.metrics.setLeasesReady(this.deps.kind, this.readyCount);
	}
}
