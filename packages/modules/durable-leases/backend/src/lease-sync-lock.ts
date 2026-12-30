import type { LeaseKindRepository } from '@n8n/db';
import { OperationalError } from '@n8n/errors';
import { sleep } from '@n8n/utils/sleep';
import { randomUUID } from 'node:crypto';

import type { SessionClock } from './lease-session-manager';

export class LeaseSyncLockBusyError extends OperationalError {}

export interface LeaseSyncLockDeps {
	kind: string;
	lockSeconds: number;
	kinds: LeaseKindRepository;
	clock: SessionClock;
}

/** The lock is a column value, so a round waiting for it holds no database connection. */
export class LeaseSyncLock {
	constructor(private readonly deps: LeaseSyncLockDeps) {}

	/** Retries with jitter until an attempt that starts a lock length after the first failed attempt also fails, then throws; returns the round id. */
	async take(signal?: AbortSignal): Promise<string> {
		const { kind, lockSeconds, kinds, clock } = this.deps;
		const roundId = randomUUID();
		let deadline: number | undefined;
		while (true) {
			this.throwIfAborted(signal);
			const startedAt = clock.monotonicMs();
			if (await kinds.takeSyncLock(kind, roundId, lockSeconds, {})) return roundId;
			// A lock that another round took before the first attempt returned expires by this deadline.
			deadline ??= clock.monotonicMs() + lockSeconds * 1000;
			if (startedAt >= deadline) {
				throw new LeaseSyncLockBusyError(`Lease sync lock of kind "${kind}" is busy`);
			}
			await sleep(100 + Math.random() * 200, signal).catch(() => {});
		}
	}

	private throwIfAborted(signal: AbortSignal | undefined) {
		if (signal?.aborted) {
			throw new OperationalError(
				`Lease sync lock of kind "${this.deps.kind}" was not taken: the sync stopped`,
			);
		}
	}

	async release(roundId: string): Promise<void> {
		await this.deps.kinds.releaseSyncLock(this.deps.kind, roundId, {});
	}
}
