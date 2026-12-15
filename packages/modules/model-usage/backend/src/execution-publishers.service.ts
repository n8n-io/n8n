import { Logger } from '@n8n/backend-common';
import { Time } from '@n8n/constants';
import { ExecutionRepository, WorkflowPublishHistoryRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import { In } from '@n8n/typeorm';

/** How long a loaded answer is used before it is loaded again. */
const CACHE_TTL_MS = 10 * Time.minutes.toMilliseconds;

type Cached<T> = { value: T; expiresAt: number };

type WorkflowVersion = { workflowId: string; versionId: string };

function dropExpired(cache: Map<string, Cached<unknown>>, now: number) {
	for (const [key, entry] of cache) {
		if (entry.expiresAt <= now) cache.delete(key);
	}
}

function keyOf({ workflowId, versionId }: WorkflowVersion) {
	return `${workflowId}:${versionId}`;
}

/**
 * Who published the workflow version that each execution runs, for model calls without a user,
 * such as the calls of a production execution on a worker. It never guesses: an execution
 * without a stored version, or a version without an activation, has no publisher.
 */
@Service()
export class ExecutionPublishers {
	/** The version that each execution runs, `undefined` when the execution has none. */
	private readonly versions = new Map<string, Cached<WorkflowVersion | undefined>>();

	/** The publisher of each version, keyed by `workflowId:versionId`. */
	private readonly publishers = new Map<string, Cached<string | undefined>>();

	constructor(
		private readonly executionRepository: ExecutionRepository,
		private readonly publishHistoryRepository: WorkflowPublishHistoryRepository,
		private readonly logger: Logger,
	) {
		this.logger = this.logger.scoped('model-usage');
	}

	/**
	 * The publisher of each execution that has one. Never throws: after a failed lookup, the
	 * executions that are not known yet are left out, and the next call loads them again.
	 */
	async publishersOf(executionIds: Set<string>) {
		const now = Date.now();
		dropExpired(this.versions, now);
		dropExpired(this.publishers, now);

		try {
			await this.loadVersions(executionIds, now);
			await this.loadPublishers(executionIds, now);
		} catch (error) {
			this.logger.warn('Could not load the publishers of executions with model calls', { error });
		}

		const publishers = new Map<string, string>();
		for (const executionId of executionIds) {
			const version = this.versions.get(executionId)?.value;
			const publisher = version && this.publishers.get(keyOf(version))?.value;
			if (publisher) publishers.set(executionId, publisher);
		}
		return publishers;
	}

	private async loadVersions(executionIds: Set<string>, now: number) {
		const missing = [...executionIds].filter((id) => !this.versions.has(id));
		if (missing.length === 0) return;

		// Execution IDs are numbers in the database: another value would fail the whole query.
		const numericIds = missing.filter((id) => /^\d+$/.test(id));
		const executions =
			numericIds.length > 0
				? await this.executionRepository.find({
						select: ['id', 'workflowId', 'workflowVersionId'],
						where: { id: In(numericIds) },
					})
				: [];
		const found = new Map(executions.map((execution) => [execution.id, execution]));

		for (const executionId of missing) {
			const execution = found.get(executionId);
			const version = execution?.workflowVersionId
				? { workflowId: execution.workflowId, versionId: execution.workflowVersionId }
				: undefined;
			this.versions.set(executionId, { value: version, expiresAt: now + CACHE_TTL_MS });
		}
	}

	private async loadPublishers(executionIds: Set<string>, now: number) {
		for (const executionId of executionIds) {
			const version = this.versions.get(executionId)?.value;
			if (!version || this.publishers.has(keyOf(version))) continue;

			// The activation of this exact version. Another version's publisher would be a guess.
			const activation = await this.publishHistoryRepository.findLatestEvent(
				version.workflowId,
				version.versionId,
				'activated',
			);
			this.publishers.set(keyOf(version), {
				value: activation?.userId ?? undefined,
				expiresAt: now + CACHE_TTL_MS,
			});
		}
	}
}
