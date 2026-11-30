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
	async take(signal?: AbortSignal): Promise<string> {
		const { kind, lockSeconds, kinds, clock } = this.deps;
		const roundId = randomUUID();
		const deadline = clock.monotonicMs() + lockSeconds * 1000;
		while (true) {
			this.throwIfAborted(signal);
			if (await kinds.takeSyncLock(kind, roundId, lockSeconds, {})) return roundId;
			if (clock.monotonicMs() >= deadline) {
				throw new OperationalError(`Lease sync lock of kind "${kind}" is busy`);
			}
			await this.sleep(100 + Math.random() * 200, signal);
		}
	}

	private throwIfAborted(signal: AbortSignal | undefined) {
		if (signal?.aborted) {
			throw new OperationalError(
				`Lease sync lock of kind "${this.deps.kind}" was not taken: the sync stopped`,
			);
		}
	}

	/** Sleeps for the given time, or until the signal aborts and then throws. */
	private async sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
		this.throwIfAborted(signal);
		await new Promise<void>((resolve) => {
			const done = () => {
				clearTimeout(timer);
				signal?.removeEventListener('abort', done);
				resolve();
			};
			const timer = setTimeout(done, ms);
			signal?.addEventListener('abort', done, { once: true });
		});
		this.throwIfAborted(signal);
	}

	async release(roundId: string): Promise<void> {
		await this.deps.kinds.releaseSyncLock(this.deps.kind, roundId, {});
	}
}
