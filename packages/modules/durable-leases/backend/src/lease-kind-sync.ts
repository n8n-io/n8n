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

import { leaseDataHash } from './lease-data-hash';
import type { SessionClock } from './lease-session-manager';
import { LeaseSyncLock } from './lease-sync-lock';
import { settled, track } from './promises';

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
		this.abort.abort();
		await Promise.allSettled([...this.rounds]);
	}

	private async runRound(keys: string[]): Promise<void> {
		const roundId = await this.lock.take(this.abort.signal);
		try {
			// The source is read after the lock is taken so an older read cannot overwrite a newer one.
			const desired = await this.listDesired(keys);
			await this.write(roundId, keys, desired);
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
			if (scope.has(key)) desired.set(key, { key, data, dataHash: leaseDataHash(data) });
		}
		return [...desired.values()];
	}

	private async write(roundId: string, keys: string[], desired: DesiredLease[]): Promise<void> {
		const { kind, config, kinds, leases, txRunner } = this.deps;
		await txRunner.run({}, async (ctx) => {
			// First statement of the transaction: its kind-row lock serialises the write with claims.
			if (!(await kinds.confirmAndExtendSyncLock(kind, roundId, config.syncLockSeconds, ctx))) {
				throw new OperationalError(`Lease sync lock of kind "${kind}" was lost`);
			}
			const stored = new Map(
				(await leases.fetchStoredDigests(kind, keys, ctx)).map((digest) => [
					digest.key,
					digest.dataHash,
				]),
			);
			const missing: DesiredLease[] = [];
			const changed: DesiredLease[] = [];
			for (const lease of desired) {
				const storedHash = stored.get(lease.key);
				if (storedHash === undefined) missing.push(lease);
				else if (storedHash !== lease.dataHash) changed.push(lease);
			}
			if (missing.length > 0) await leases.insertMissing(kind, missing, ctx);
			if (changed.length > 0) await leases.replaceDataAndRevokeHeld(kind, changed, ctx);
			await kinds.releaseSyncLock(kind, roundId, ctx);
		});
	}
}
