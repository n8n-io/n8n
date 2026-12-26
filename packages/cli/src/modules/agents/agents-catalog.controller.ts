import {
	AgentProviderModelsQueryDto,
	isAgentModelProvider,
	type AgentChatModelNode,
	type AgentProviderModelsResponse,
	type ChatIntegrationDescriptor,
} from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import { Get, Param, ProjectScope, Query, RestController } from '@n8n/decorators';
import type { Response } from 'express';

import { BadRequestError, ServiceUnavailableError } from '@n8n/errors';

import { AgentIntegrationPersistenceService } from './agent-integration-persistence.service';
import { AgentModelCatalogService } from './agent-model-catalog.service';
import { CHAT_MODEL_NODE_PROVIDER, listChatModelNodes } from './json-config/chat-model-node';
import type { AgentProviderInfo } from './model-catalog';

@RestController('/projects/:projectId/agents/v2')
export class AgentsCatalogController {
	constructor(
		private readonly agentIntegrationPersistenceService: AgentIntegrationPersistenceService,
		private readonly agentModelCatalogService: AgentModelCatalogService,
	) {}

	@Get('/catalog/models')
	@ProjectScope('agent:read')
	getModelCatalog(): Record<string, AgentProviderInfo> {
		const catalog = this.agentModelCatalogService.getCatalog();
		// An error, not an empty catalog: the editor keeps a good response and asks again after an error.
		if (!catalog) throw new ServiceUnavailableError('The model catalog is not loaded yet');
		return catalog;
	}

	@Get('/catalog/models/:provider')
	@ProjectScope('agent:read')
	async getProviderModels(
		req: AuthenticatedRequest<{ projectId: string }>,
		_res: Response,
		@Param('provider') provider: string,
		@Query query: AgentProviderModelsQueryDto,
	): Promise<AgentProviderModelsResponse> {
		if (!isAgentModelProvider(provider) && provider !== CHAT_MODEL_NODE_PROVIDER) {
			throw new BadRequestError(`Unknown model provider "${provider}"`);
		}
		return await this.agentModelCatalogService.getProviderModels(
			req.user,
			req.params.projectId,
			provider,
			query.credentialId,
		);
	}

	@Get('/catalog/chat-model-nodes')
	@ProjectScope('agent:read')
	listChatModelNodes(): AgentChatModelNode[] {
		return listChatModelNodes();
	}

	@Get('/catalog/integrations')
	@ProjectScope('agent:read')
	listIntegrations(): ChatIntegrationDescriptor[] {
		return this.agentIntegrationPersistenceService.listChatIntegrations();
	}
}
