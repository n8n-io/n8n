import type { LeaseKindRepository } from '@n8n/db';
import { OperationalError } from '@n8n/errors';
import { randomUUID } from 'node:crypto';

import type { SessionClock } from './lease-session-manager';

export interface LeaseSyncLockDeps {
	kind: string;
	lockSeconds: number;
	kinds: LeaseKindRepository;
	clock: SessionClock;
}

/** The lock is a column value, so a round waiting for it holds no database connection. */
export class LeaseSyncLock {
	constructor(private readonly deps: LeaseSyncLockDeps) {}

	/** Retries with jitter for up to the lock length, then throws; returns the round id. */
	async take(): Promise<string> {
		const { kind, lockSeconds, kinds, clock } = this.deps;
		const roundId = randomUUID();
		const deadline = clock.monotonicMs() + lockSeconds * 1000;
		while (true) {
			if (await kinds.takeSyncLock(kind, roundId, lockSeconds, {})) return roundId;
			if (clock.monotonicMs() >= deadline) {
				throw new OperationalError(`Lease sync lock of kind "${kind}" is busy`);
			}
			await new Promise((resolve) => setTimeout(resolve, 100 + Math.random() * 200));
		}
	}

	async release(roundId: string): Promise<void> {
		await this.deps.kinds.releaseSyncLock(this.deps.kind, roundId, {});
	}
}
