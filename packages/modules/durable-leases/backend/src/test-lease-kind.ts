import type { Logger } from '@n8n/backend-common';
import { LeaseEndedError } from '@n8n/leases';
import type { Lease, LeaseKind, LeaseSpec } from '@n8n/leases';

import type { LeaseTransaction } from './durable-lease.service';

const BEAT_MS = 250;

/** Test-only lease holder for the fault harness. The harness observes `gained`, `beat` and `lost`. */
export class TestLeaseHolder {
	constructor(private readonly logger: Logger) {}

	async hold(lease: Lease<LeaseTransaction>): Promise<void> {
		const { key, fencingToken } = lease;
		this.gained(key, fencingToken);
		try {
			await lease.ready();
			await new Promise<void>((resolve) => {
				const timer = setInterval(() => this.beat(key, fencingToken), BEAT_MS);
				const stop = () => {
					clearInterval(timer);
					resolve();
				};
				if (lease.signal.aborted) stop();
				else lease.signal.addEventListener('abort', stop, { once: true });
			});
		} finally {
			const reason: unknown = lease.signal.reason;
			this.lost(key, fencingToken, reason instanceof LeaseEndedError ? reason.reason : 'error');
		}
	}

	gained(key: string, token: number) {
		this.logger.info(`Test lease gained key=${key} token=${token}`);
	}

	beat(_key: string, _token: number) {}

	lost(key: string, token: number, reason: string) {
		this.logger.info(`Test lease lost key=${key} token=${token} reason=${reason}`);
	}
}

export function testLeaseKind(keys: string[], logger: Logger): LeaseKind<LeaseTransaction> {
	const specs: LeaseSpec[] = keys.map((key) => ({ key, data: {} }));
	return {
		name: 'test-kind',
		handler: new TestLeaseHolder(logger),
		source: {
			listDesired: async (wanted) => specs.filter((spec) => wanted.includes(spec.key)),
			pageDesired: async (cursor) => ({ specs: cursor ? [] : specs, nextCursor: undefined }),
		},
		options: { maxFailedStarts: null },
	};
}
