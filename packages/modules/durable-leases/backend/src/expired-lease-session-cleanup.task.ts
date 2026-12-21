import { Logger } from '@n8n/backend-common';
import { LeaseKindRepository, LeaseSessionRepository } from '@n8n/db';
import { clusterTarget, intervalFromSeconds, SystemTask } from '@n8n/decorators';
import type { SystemTaskSchedule } from '@n8n/decorators';

const BATCH_SIZE = 1000;

@SystemTask()
export class ExpiredLeaseSessionCleanupTask implements SystemTask {
	readonly name = 'durable-leases-expired-session-cleanup';

	readonly schedule: SystemTaskSchedule = intervalFromSeconds(600);

	/** A session is either past the cutoff or not, so a repeated run deletes nothing new. */
	readonly target = clusterTarget({ scheduler: { retryOnFailure: true } });

	constructor(
		private readonly leaseKinds: LeaseKindRepository,
		private readonly leaseSessions: LeaseSessionRepository,
		private readonly logger: Logger,
	) {}

	async run(signal: AbortSignal): Promise<void> {
		const kinds = await this.leaseKinds.fetchKinds({});
		let totalDeleted = 0;

		for (const kind of kinds) {
			let deleted = BATCH_SIZE;
			while (deleted >= BATCH_SIZE && !signal.aborted) {
				deleted = await this.leaseSessions.deleteLongExpiredBatch(kind, BATCH_SIZE, {});
				totalDeleted += deleted;
			}
		}

		if (totalDeleted > 0) {
			this.logger.debug('Deleted long-expired lease sessions', { count: totalDeleted });
		}
	}
}
