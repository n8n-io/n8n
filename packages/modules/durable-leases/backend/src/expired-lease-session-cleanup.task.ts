import { Logger } from '@n8n/backend-common';
import { LeaseSessionRepository } from '@n8n/db';
import { clusterTarget, intervalFromSeconds, SystemTask } from '@n8n/decorators';
import type { SystemTaskSchedule } from '@n8n/decorators';

@SystemTask()
export class ExpiredLeaseSessionCleanupTask implements SystemTask {
	readonly name = 'durable-leases-expired-session-cleanup';

	readonly schedule: SystemTaskSchedule = intervalFromSeconds(10 * 60);

	/** A retry deletes only sessions past the grace cutoff, which the next scheduled run deletes anyway. */
	readonly target = clusterTarget({ scheduler: { retryOnFailure: true } });

	constructor(
		private readonly leaseSessions: LeaseSessionRepository,
		private readonly logger: Logger,
	) {}

	async run(signal: AbortSignal): Promise<void> {
		const deleted = await this.leaseSessions.deleteLongExpired(signal);
		if (deleted > 0) {
			this.logger.debug('Deleted long-expired lease sessions', { count: deleted });
		}
	}
}
