import type { Logger } from '@n8n/backend-common';
import type { LeasesConfig } from '@n8n/config';
import type {
	DesiredLease,
	LeaseKindRepository,
	LeaseRepository,
	TransactionRunner,
} from '@n8n/db';
import { OperationalError } from '@n8n/errors';
import type { LeaseSource } from '@n8n/leases';

import { hashLeaseData } from './lease-data-hash';
import type { SessionClock } from './lease-session-manager';
import { LeaseSyncLock } from './lease-sync-lock';
import { settled, track } from './promises';

const RETRY_MIN_DELAY_MS = 1000;

const RETRY_MAX_DELAY_MS = 60_000;

export interface LeaseKindSyncDeps {
	kind: string;
	source: LeaseSource;
	config: Pick<LeasesConfig, 'syncLockSeconds'>;
	kinds: LeaseKindRepository;
	leases: LeaseRepository;
	txRunner: TransactionRunner;
	clock: SessionClock;
	logger: Logger;
}

export class LeaseKindSync {
	private readonly lock: LeaseSyncLock;

	private readonly abort = new AbortController();

	private readonly rounds = new Set<Promise<void>>();

	private stopped = false;

	private readonly retryKeys = new Set<string>();

	private retryTimer: NodeJS.Timeout | undefined;

	private retrying = false;

	private retryDelayMs = RETRY_MIN_DELAY_MS;

	constructor(private readonly deps: LeaseKindSyncDeps) {
		this.lock = new LeaseSyncLock({
			kind: deps.kind,
			lockSeconds: deps.config.syncLockSeconds,
			kinds: deps.kinds,
			clock: deps.clock,
		});
	}

	/** Writes the source's desired leases for the keys, one round at a time per kind. */
	async syncKeys(keys: readonly string[]): Promise<void> {
		if (this.stopped) {
			throw new OperationalError(`Lease sync of kind "${this.deps.kind}" has stopped`);
		}
		const round = this.runRound([...new Set(keys)]);
		track(this.rounds, settled(round));
		await round;
	}

	async stop(): Promise<void> {
		this.stopped = true;
		clearTimeout(this.retryTimer);
		this.retryTimer = undefined;
		this.abort.abort();
		await Promise.allSettled([...this.rounds]);
	}

	private async runRound(keys: string[]): Promise<void> {
		const roundId = await this.lock.take(this.abort.signal);
		try {
			// The source is read after the lock is taken so an older read cannot overwrite a newer one.
			const desired = await this.listDesired(keys);
			const retry = await this.write(roundId, keys, desired);
			this.addRetryKeys(retry);
		} catch (error) {
			await this.lock.release(roundId).catch((releaseError: unknown) => {
				this.deps.logger.warn('Failed to release lease sync lock', {
					kind: this.deps.kind,
					error: releaseError,
				});
			});
			throw error;
		}
	}

	private async listDesired(keys: string[]): Promise<DesiredLease[]> {
		const scope = new Set(keys);
		const specs = await this.deps.source.listDesired(keys);
		const desired = new Map<string, DesiredLease>();
		for (const { key, data } of specs) {
			if (scope.has(key)) desired.set(key, { key, data, dataHash: hashLeaseData(data) });
		}
		return [...desired.values()];
	}

	private addRetryKeys(keys: readonly string[]): void {
		for (const key of keys) this.retryKeys.add(key);
		this.armRetry();
	}

	private armRetry(): void {
		if (this.stopped || this.retrying || this.retryTimer || this.retryKeys.size === 0) return;
		this.retryTimer = setTimeout(() => {
			this.retryTimer = undefined;
			void this.retry();
		}, this.retryDelayMs);
	}

	private async retry(): Promise<void> {
		const snapshot = [...this.retryKeys];
		this.retryKeys.clear();
		this.retrying = true;
		try {
			await this.syncKeys(snapshot);
			const left = snapshot.filter((key) => this.retryKeys.has(key)).length;
			this.retryDelayMs = left < snapshot.length ? RETRY_MIN_DELAY_MS : this.nextRetryDelay();
		} catch (error) {
			for (const key of snapshot) this.retryKeys.add(key);
			this.retryDelayMs = this.nextRetryDelay();
			this.deps.logger.warn('Lease sync retry failed', { kind: this.deps.kind, error });
		} finally {
			this.retrying = false;
			this.armRetry();
		}
	}

	private nextRetryDelay(): number {
		return Math.min(this.retryDelayMs * 2, RETRY_MAX_DELAY_MS);
	}

	private async write(roundId: string, keys: string[], desired: DesiredLease[]): Promise<string[]> {
		const { kind, config, kinds, leases, txRunner } = this.deps;
		return await txRunner.run({}, async (ctx) => {
			// First statement of the transaction: its kind-row lock serialises the write with claims.
			if (!(await kinds.confirmAndExtendSyncLock(kind, roundId, config.syncLockSeconds, ctx))) {
				throw new OperationalError(`Lease sync lock of kind "${kind}" was lost`);
			}
			const stored = new Map(
				(await leases.fetchStoredDigests(kind, keys, ctx)).map((digest) => [digest.key, digest]),
			);
			const missing: DesiredLease[] = [];
			const changed: DesiredLease[] = [];
			for (const lease of desired) {
				const digest = stored.get(lease.key);
				if (digest === undefined) missing.push(lease);
				else if (digest.removed || digest.dataHash !== lease.dataHash) changed.push(lease);
			}
			if (missing.length > 0) await leases.insertMissing(kind, missing, ctx);
			if (changed.length > 0) {
				const updated = new Set(await leases.replaceDataAndRevokeHeld(kind, changed, ctx));
				const deleted = changed.filter((lease) => !updated.has(lease.key));
				if (deleted.length > 0) await leases.insertMissing(kind, deleted, ctx);
			}
			const desiredKeys = new Set(desired.map((lease) => lease.key));
			const gone = [...stored.keys()].filter((key) => !desiredKeys.has(key));
			const retry: string[] = [];
			if (gone.length > 0) {
				const { marked, skipped } = await leases.removeOrMarkRemoved(kind, gone, ctx);
				retry.push(...marked, ...skipped);
			}
			await kinds.releaseSyncLock(kind, roundId, ctx);
			return retry;
		});
	}
}
