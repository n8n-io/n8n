import { Logger } from '@n8n/backend-common';
import { Time } from '@n8n/constants';
import { WorkflowPublishHistoryRepository } from '@n8n/db';
import { Service } from '@n8n/di';

/** How long a known publisher is used before it is loaded again. */
const CACHE_TTL_MS = 10 * Time.minutes.toMilliseconds;

/** Who published each workflow, cached for the flushes of the model usage collector. */
@Service()
export class WorkflowPublishers {
	/** `userId` is `undefined` for a workflow that has no publisher, so it is not loaded at each flush. */
	private readonly cache = new Map<string, { userId: string | undefined; expiresAt: number }>();

	constructor(
		private readonly publishHistoryRepository: WorkflowPublishHistoryRepository,
		private readonly logger: Logger,
	) {
		this.logger = this.logger.scoped('model-usage');
	}

	/**
	 * The publisher of each workflow that has one. Never throws: after a failed lookup, the
	 * workflows that are not known yet are left out, and the next call loads them again.
	 */
	async publishersOf(workflowIds: Iterable<string>) {
		const now = Date.now();
		for (const [workflowId, entry] of this.cache) {
			if (entry.expiresAt <= now) this.cache.delete(workflowId);
		}

		const publishers = new Map<string, string>();
		let canLoad = true;
		for (const workflowId of workflowIds) {
			let entry = this.cache.get(workflowId);
			if (!entry && canLoad) {
				try {
					const userId = await this.publishHistoryRepository.findPublisherUserId(workflowId);
					entry = { userId, expiresAt: now + CACHE_TTL_MS };
					this.cache.set(workflowId, entry);
				} catch (error) {
					// The database probably does not answer, so the other lookups would fail too.
					canLoad = false;
					this.logger.warn('Could not load the publishers of workflows with model calls', {
						error,
					});
				}
			}
			if (entry?.userId) publishers.set(workflowId, entry.userId);
		}
		return publishers;
	}
}
