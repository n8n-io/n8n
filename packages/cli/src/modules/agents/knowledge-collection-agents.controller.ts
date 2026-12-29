import type { KnowledgeCollectionAgentUsageDto } from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import { Get, Param, ProjectScope, RestController } from '@n8n/decorators';
import type { Response } from 'express';

import { KnowledgeCollectionCatalogService } from '@/modules/knowledge/collections/knowledge-collection-catalog.service';

/**
 * The agents of a knowledge collection. The route is in this module because
 * the knowledge module does not read agents. It gets them through the
 * `KnowledgeCollectionUsage` that this module registers.
 *
 * Collections have no scopes of their own yet, so the agent scopes of the
 * project in the URL decide. To be changed when collections have their own scopes.
 */
@RestController('/projects/:projectId/knowledge/collections')
export class KnowledgeCollectionAgentsController {
	constructor(private readonly catalogService: KnowledgeCollectionCatalogService) {}

	@Get('/:collectionId/agents')
	@ProjectScope('agent:read')
	async listAgents(
		req: AuthenticatedRequest<{ projectId: string }>,
		_res: Response,
		@Param('projectId') projectId: string,
		@Param('collectionId') collectionId: string,
	): Promise<KnowledgeCollectionAgentUsageDto[]> {
		return await this.catalogService.listAgentsWithUsage(req.user, { projectId, collectionId });
	}
}
