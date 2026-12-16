import { Logger } from '@n8n/backend-common';
import { Time } from '@n8n/constants';
import { Service } from '@n8n/di';

import {
	ModelUsageRepository,
	versionKey,
	type WorkflowVersion,
} from './database/repositories/model-usage.repository';

/** How long a found publisher is used before it is loaded again. */
const CACHE_TTL_MS = 10 * Time.minutes.toMilliseconds;

type CachedPublisher = { userId: string; expiresAt: number };

/**
 * Who published the workflow version that each execution runs, for model calls without a user,
 * such as the calls of a production execution on a worker. It never guesses: an execution
 * without a stored version, or a version without an activation, has no publisher.
 */
@Service()
export class ExecutionPublishers {
	/**
	 * The publisher of each version, by its version key. A version without an activation is not
	 * kept: its activation can be written after its first runs start.
	 */
	private readonly publishers = new Map<string, CachedPublisher>();

	constructor(
		private readonly repository: ModelUsageRepository,
		private readonly logger: Logger,
	) {
		this.logger = this.logger.scoped('model-usage');
	}

	/**
	 * The publisher of each execution that has one, in two queries at most. Never throws: after
	 * a failed lookup, the executions without a known publisher are left out.
	 */
	async publishersOf(executionIds: Set<string>) {
		let versions = new Map<string, WorkflowVersion>();
		try {
			versions = await this.repository.findWorkflowVersions([...executionIds], {});
			await this.loadPublishers(versions.values());
		} catch (error) {
			this.logger.warn('Could not load the publishers of executions with model calls', { error });
		}

		const publishers = new Map<string, string>();
		for (const [executionId, version] of versions) {
			const publisher = this.publishers.get(versionKey(version));
			if (publisher) publishers.set(executionId, publisher.userId);
		}
		return publishers;
	}

	private async loadPublishers(versions: Iterable<WorkflowVersion>) {
		const now = Date.now();
		for (const [key, cached] of this.publishers) {
			if (cached.expiresAt <= now) this.publishers.delete(key);
		}

		const missing = new Map<string, WorkflowVersion>();
		for (const version of versions) {
			const key = versionKey(version);
			if (!this.publishers.has(key)) missing.set(key, version);
		}
		if (missing.size === 0) return;

		// The activation of each exact version. Another version's publisher would be a guess.
		const found = await this.repository.findPublishers([...missing.values()], {});
		for (const [key, userId] of found) {
			this.publishers.set(key, { userId, expiresAt: now + CACHE_TTL_MS });
		}
	}
}
