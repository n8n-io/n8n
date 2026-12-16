import type { Logger } from '@n8n/backend-common';
import type { LeasesConfig } from '@n8n/config';
import type {
	DesiredLease,
	LeaseKindRepository,
	LeaseRepository,
	StoredLeaseDigest,
	StoredLeaseKey,
	TransactionRunner,
} from '@n8n/db';
import { OperationalError, UnexpectedError } from '@n8n/errors';
import type { LeaseKeyFields, LeaseMetrics } from '@n8n/leases';
import { raceAbort } from '@n8n/utils/race-abort';
import { sleep } from '@n8n/utils/sleep';

import { hashLeaseData } from './lease-data-hash';
import { canonicalLeaseKey, toStoredLeaseKey } from './lease-key';
import type { SessionClock } from './lease-session-manager';
import { LeaseSyncLock, LeaseSyncLockBusyError } from './lease-sync-lock';
import { settled, track } from './promises';

const RETRY_MIN_DELAY_MS = 1000;

const RETRY_MAX_DELAY_MS = 60_000;

const FULL_SYNC_PAGE_SIZE = 1000;

const FULL_SYNC_MIN_PAUSE_MS = 100;

const FULL_SYNC_MAX_PAUSE_MS = 300;

class LeaseSyncStoppedError extends OperationalError {}

interface KindLeaseSpec {
	key: Partial<LeaseKeyFields>;
	data: Record<string, unknown>;
}

/** The `LeaseSource` of one kind, with the key type of every kind. */
export interface KindLeaseSource {
	listDesired(keys: readonly StoredLeaseKey[]): Promise<KindLeaseSpec[]>;
	pageDesired(
		cursor: string | undefined,
		limit: number,
	): Promise<{ specs: KindLeaseSpec[]; nextCursor: string | undefined }>;
}

export interface LeaseKindSyncDeps {
	kind: string;
	source: KindLeaseSource;
	config: Pick<LeasesConfig, 'syncLockSeconds'>;
	kinds: LeaseKindRepository;
	leases: LeaseRepository;
	txRunner: TransactionRunner;
	clock: SessionClock;
	logger: Logger;
	metrics: LeaseMetrics;
}

export class LeaseKindSync {
	private readonly lock: LeaseSyncLock;

	private readonly abort = new AbortController();

	private readonly rounds = new Set<Promise<void>>();

	private stopped = false;

	private readonly retryKeys = new Map<string, StoredLeaseKey>();

	private retryTimer: NodeJS.Timeout | undefined;

	private retryDueMs = 0;

	private retrying = false;

	private retryRun: Promise<void> | undefined;

	private retryDelayMs = RETRY_MIN_DELAY_MS;

	private fullRun: Promise<void> | undefined;

	private queuedFullRun: Promise<void> | undefined;

	private newKeysDuringRetry = false;

	constructor(private readonly deps: LeaseKindSyncDeps) {
		this.lock = new LeaseSyncLock({
			kind: deps.kind,
			lockSeconds: deps.config.syncLockSeconds,
			kinds: deps.kinds,
			clock: deps.clock,
		});
	}

	/** Writes the source's desired leases for the keys, one round at a time per kind. */
	async syncKeys(keys: ReadonlyArray<Partial<LeaseKeyFields>>): Promise<void> {
		const retry = await this.syncRound(keys.map(toStoredLeaseKey));
		this.addNewRetryKeys(retry);
	}

	/** Writes every desired lease of the source, then removes the stored leases the source no longer has. */
	async syncAll(): Promise<void> {
		this.assertNotStopped();
		if (this.queuedFullRun !== undefined) {
			await this.queuedFullRun;
			return;
		}
		if (this.fullRun === undefined) {
			await this.startFullRun();
			return;
		}
		// The run in flight may have read the source before the caller's change, so the caller waits for the next run.
		const queued = settled(this.fullRun).then(async () => {
			this.queuedFullRun = undefined;
			this.assertNotStopped();
			await this.startFullRun();
		});
		this.queuedFullRun = queued;
		track(this.rounds, settled(queued));
		await queued;
	}

	async stop(): Promise<void> {
		this.stopped = true;
		clearTimeout(this.retryTimer);
		this.retryTimer = undefined;
		this.abort.abort();
		await Promise.allSettled([...this.rounds, this.retryRun]);
	}

	private async startFullRun(): Promise<void> {
		const run = this.runFullSync().finally(() => {
			this.fullRun = undefined;
		});
		this.fullRun = run;
		track(this.rounds, settled(run));
		await run;
	}

	private assertNotStopped(): void {
		if (this.stopped) throw this.stoppedError();
	}

	private stoppedError(): OperationalError {
		return new LeaseSyncStoppedError(`Lease sync of kind "${this.deps.kind}" has stopped`);
	}

	/** Rejects at once when the sync stops, so a stop does not wait for a source read that hangs. */
	private async unlessStopped<T>(read: () => Promise<T>): Promise<T> {
		this.assertNotStopped();
		return await raceAbort(read(), this.abort.signal, () => this.stoppedError());
	}

	private async syncRound(keys: readonly StoredLeaseKey[]): Promise<StoredLeaseKey[]> {
		this.assertNotStopped();
		const unique = new Map(keys.map((key) => [canonicalLeaseKey(key), key]));
		const round = this.runRound([...unique.values()]);
		track(this.rounds, settled(round));
		return await round;
	}

	private async runFullSync(): Promise<void> {
		let cursor: string | undefined;
		const seenCursors = new Set<string>();
		do {
			if (cursor !== undefined) {
				// A repeated cursor would page forever.
				if (seenCursors.has(cursor)) {
					throw new UnexpectedError(
						`Full lease sync of kind "${this.deps.kind}" stopped because the source cursor did not advance`,
					);
				}
				seenCursors.add(cursor);
				await this.pauseBetweenRounds();
			}
			// Each page is its own lock round and removes nothing.
			cursor = await this.lockedRound(async (roundId) => {
				const page = await this.unlessStopped(
					async () => await this.deps.source.pageDesired(cursor, FULL_SYNC_PAGE_SIZE),
				);
				const desired = this.toDesired(page.specs);
				await this.write(
					roundId,
					desired.map((lease) => lease.key),
					desired,
				);
				return page.nextCursor;
			});
		} while (cursor !== undefined);

		// Stored keys are paged separately; the scoped round removes the ones the source lacks.
		let afterId: number | undefined;
		while (true) {
			await this.pauseBetweenRounds();
			const stored = await this.deps.leases.fetchRefsAfterId(
				this.deps.kind,
				afterId,
				FULL_SYNC_PAGE_SIZE,
				{},
			);
			if (stored.length > 0) {
				this.addNewRetryKeys(await this.runRound(stored.map((lease) => lease.key)));
			}
			if (stored.length < FULL_SYNC_PAGE_SIZE) return;
			afterId = stored[stored.length - 1].id;
		}
	}

	/** Waits a short random time so a scoped sync from another caller can take the lock between rounds. */
	private async pauseBetweenRounds(): Promise<void> {
		const ms =
			FULL_SYNC_MIN_PAUSE_MS + Math.random() * (FULL_SYNC_MAX_PAUSE_MS - FULL_SYNC_MIN_PAUSE_MS);
		await sleep(ms, this.abort.signal).catch(() => {});
		this.assertNotStopped();
	}

	private async runRound(keys: StoredLeaseKey[]): Promise<StoredLeaseKey[]> {
		return await this.lockedRound(async (roundId) => {
			// The source is read after the lock is taken so an older read cannot overwrite a newer one.
			const desired = await this.listDesired(keys);
			return await this.write(roundId, keys, desired);
		});
	}

	private async lockedRound<T>(work: (roundId: string) => Promise<T>): Promise<T> {
		const { kind, metrics } = this.deps;
		let roundId: string;
		try {
			roundId = await this.lock.take(this.abort.signal);
		} catch (error) {
			if (this.abort.signal.aborted) throw error;
			metrics.recordSyncRound(
				kind,
				error instanceof LeaseSyncLockBusyError ? 'lock-busy' : 'failed',
			);
			throw error;
		}
		try {
			const result = await work(roundId);
			metrics.recordSyncRound(kind, 'ok');
			return result;
		} catch (error) {
			if (!(error instanceof LeaseSyncStoppedError)) metrics.recordSyncRound(kind, 'failed');
			await this.lock.release(roundId).catch((releaseError: unknown) => {
				this.deps.logger.warn('Failed to release lease sync lock', {
					kind: this.deps.kind,
					error: releaseError,
				});
			});
			throw error;
		}
	}

	private async listDesired(keys: StoredLeaseKey[]): Promise<DesiredLease[]> {
		const scope = new Set(keys.map(canonicalLeaseKey));
		const specs = await this.unlessStopped(async () => await this.deps.source.listDesired(keys));
		return this.toDesired(
			specs.filter((spec) => scope.has(canonicalLeaseKey(toStoredLeaseKey(spec.key)))),
		);
	}

	private toDesired(specs: readonly KindLeaseSpec[]): DesiredLease[] {
		const desired = new Map<string, DesiredLease>();
		for (const spec of specs) {
			const key = toStoredLeaseKey(spec.key);
			// The table rejects an empty key field, and one such row would fail the whole round.
			if (Object.values(key).some((value) => value === '')) {
				this.deps.logger.warn('Lease sync skipped a desired lease with an empty key field', {
					kind: this.deps.kind,
					key,
				});
				continue;
			}
			desired.set(canonicalLeaseKey(key), {
				key,
				data: spec.data,
				dataHash: hashLeaseData(spec.data),
			});
		}
		return [...desired.values()];
	}

	private addNewRetryKeys(keys: readonly StoredLeaseKey[]): void {
		const added = new Map<string, StoredLeaseKey>();
		for (const key of keys) {
			const canonicalKey = canonicalLeaseKey(key);
			if (!this.retryKeys.has(canonicalKey)) added.set(canonicalKey, key);
		}
		for (const [canonicalKey, key] of added) this.retryKeys.set(canonicalKey, key);
		if (added.size === 0) return;
		this.retryDelayMs = RETRY_MIN_DELAY_MS;
		if (this.retrying) this.newKeysDuringRetry = true;
		if (this.retryTimer && this.retryDueMs > this.deps.clock.monotonicMs() + RETRY_MIN_DELAY_MS) {
			clearTimeout(this.retryTimer);
			this.retryTimer = undefined;
		}
		this.armRetry();
	}

	private armRetry(delayMs = this.retryDelayMs): void {
		if (this.stopped || this.retrying || this.retryTimer || this.retryKeys.size === 0) return;
		this.retryDueMs = this.deps.clock.monotonicMs() + delayMs;
		this.retryTimer = setTimeout(() => {
			this.retryTimer = undefined;
			this.retryRun = this.retry();
		}, delayMs);
	}

	private async retry(): Promise<void> {
		const snapshot = [...this.retryKeys.values()];
		this.retryKeys.clear();
		this.retrying = true;
		try {
			const retry = await this.syncRound(snapshot);
			for (const key of retry) this.retryKeys.set(canonicalLeaseKey(key), key);
			// The delay resets while the run's kept keys shrink and doubles only when they do not.
			this.retryDelayMs =
				retry.length < snapshot.length ? RETRY_MIN_DELAY_MS : this.nextRetryDelay();
		} catch (error) {
			if (this.stopped) return;
			for (const key of snapshot) this.retryKeys.set(canonicalLeaseKey(key), key);
			this.retryDelayMs = this.nextRetryDelay();
			this.deps.logger.warn('Lease sync retry failed', { kind: this.deps.kind, error });
		} finally {
			this.retrying = false;
			const sawNewKeys = this.newKeysDuringRetry;
			this.newKeysDuringRetry = false;
			this.armRetry(sawNewKeys ? RETRY_MIN_DELAY_MS : this.retryDelayMs);
		}
	}

	/** Doubles the retry delay up to the cap. */
	private nextRetryDelay(): number {
		return Math.min(this.retryDelayMs * 2, RETRY_MAX_DELAY_MS);
	}

	private async write(
		roundId: string,
		keys: StoredLeaseKey[],
		desired: DesiredLease[],
	): Promise<StoredLeaseKey[]> {
		const { kind, config, kinds, leases, txRunner, metrics } = this.deps;
		const { retry, rows } = await txRunner.run({}, async (ctx) => {
			// First statement of the transaction: its kind-row lock serialises the write with claims.
			if (!(await kinds.confirmAndExtendSyncLock(kind, roundId, config.syncLockSeconds, ctx))) {
				throw new OperationalError(`Lease sync lock of kind "${kind}" was lost`);
			}
			const stored = new Map<string, StoredLeaseDigest>(
				(await leases.fetchStoredDigests(kind, keys, ctx)).map((digest) => [
					canonicalLeaseKey(digest.key),
					digest,
				]),
			);
			const missing: DesiredLease[] = [];
			const changed: DesiredLease[] = [];
			for (const lease of desired) {
				const digest = stored.get(canonicalLeaseKey(lease.key));
				if (digest === undefined) missing.push(lease);
				else if (digest.removed || digest.dataHash !== lease.dataHash) changed.push(lease);
			}
			let inserted = missing.length;
			const written: StoredLeaseKey[] = [];
			if (missing.length > 0) await leases.insertMissing(kind, missing, ctx);
			if (changed.length > 0) {
				// A release can delete a removed-marked row after the digest read.
				const updated = await leases.replaceDataAndRevokeHeld(kind, changed, ctx);
				const updatedKeys = new Set(updated.map(canonicalLeaseKey));
				const deleted = changed.filter((lease) => !updatedKeys.has(canonicalLeaseKey(lease.key)));
				if (deleted.length > 0) await leases.insertMissing(kind, deleted, ctx);
				inserted += deleted.length;
				written.push(...updated);
			}
			const desiredKeys = new Set(desired.map((lease) => canonicalLeaseKey(lease.key)));
			const gone = [...stored.entries()]
				.filter(([canonicalKey]) => !desiredKeys.has(canonicalKey))
				.map(([, digest]) => digest.key);
			const retry: StoredLeaseKey[] = [];
			let removed = 0;
			if (gone.length > 0) {
				const { deleted, marked, skipped } = await leases.removeOrMarkRemoved(kind, gone, ctx);
				retry.push(...marked, ...skipped);
				written.push(...marked);
				removed = deleted.length;
			}
			let revoked = 0;
			if (metrics.recording) {
				// A release can commit between the digest read and the writes, and the written rows stay locked until commit.
				const afterWrite = await leases.fetchStoredDigests(kind, written, ctx);
				revoked = afterWrite.filter(
					(digest) =>
						digest.held && digest.revoked && !stored.get(canonicalLeaseKey(digest.key))?.revoked,
				).length;
			}
			await kinds.releaseSyncLock(kind, roundId, ctx);
			return { retry, rows: { inserted, revoked, removed } };
		});
		metrics.recordSyncRows(kind, rows);
		return retry;
	}
}
