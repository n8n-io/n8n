import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';

import { KnowledgeCollectionCatalogService } from '@/modules/knowledge/collections/knowledge-collection-catalog.service';
import { KnowledgeAvailabilityService } from '@/modules/knowledge/knowledge-availability.service';

/** Counts the knowledge collections of an agent for its run telemetry. */
@Service()
export class AgentCollectionTelemetryService {
	constructor(
		private readonly logger: Logger,
		private readonly knowledgeAvailabilityService: KnowledgeAvailabilityService,
		private readonly knowledgeCollectionCatalogService: KnowledgeCollectionCatalogService,
	) {}

	/** Undefined when collections are off, or when the count fails: telemetry must not fail a run. */
	async countCollections(agentId: string, projectId: string): Promise<number | undefined> {
		try {
			if (!(await this.knowledgeAvailabilityService.isCollectionsEnabled())) return undefined;
			return await this.knowledgeCollectionCatalogService.countAgentCollections(agentId, projectId);
		} catch (error) {
			this.logger.warn('Could not count the knowledge collections of an agent for telemetry', {
				agentId,
				projectId,
				error: getErrorMessage(error),
			});
			return undefined;
		}
	}
}
