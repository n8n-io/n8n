import type { AgentProviderModelsQueryDto } from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import type { Response } from 'express';
import { mock } from 'vitest-mock-extended';

import { BadRequestError, ServiceUnavailableError } from '@n8n/errors';

import type { AgentIntegrationPersistenceService } from '../agent-integration-persistence.service';
import type { AgentModelCatalogService } from '../agent-model-catalog.service';
import { AgentsCatalogController } from '../agents-catalog.controller';
import {
	expectProjectScopedAgentRoutes,
	getRoutesByHandlerName,
} from './test-utils/controller-route-metadata';

describe('AgentsCatalogController route access scopes', () => {
	expectProjectScopedAgentRoutes(AgentsCatalogController);

	const routes = getRoutesByHandlerName(AgentsCatalogController);

	it.each([
		['getModelCatalog', 'agent:read'],
		['getProviderModels', 'agent:read'],
		['listChatModelNodes', 'agent:read'],
		['listIntegrations', 'agent:read'],
	])('%s uses %s', (handlerName, scope) => {
		expect(routes.get(handlerName)?.accessScope?.scope).toBe(scope);
	});
});

function makeController() {
	const modelCatalogService = mock<AgentModelCatalogService>();
	const controller = new AgentsCatalogController(
		mock<AgentIntegrationPersistenceService>(),
		modelCatalogService,
	);
	return { controller, modelCatalogService };
}

describe('AgentsCatalogController — getModelCatalog', () => {
	it('returns the catalog', () => {
		const { controller, modelCatalogService } = makeController();
		const catalog = { openai: { id: 'openai', name: 'OpenAI', models: {} } };
		modelCatalogService.getCatalog.mockReturnValue(catalog);

		expect(controller.getModelCatalog()).toBe(catalog);
	});

	it('responds with 503 while the catalog is not loaded', () => {
		const { controller, modelCatalogService } = makeController();
		modelCatalogService.getCatalog.mockReturnValue(undefined);

		expect(() => controller.getModelCatalog()).toThrow(ServiceUnavailableError);
	});
});

describe('AgentsCatalogController — getProviderModels', () => {
	const req = mock<AuthenticatedRequest<{ projectId: string }>>({
		user: { id: 'user-1' },
		params: { projectId: 'project-1' },
	});

	it('delegates to the model catalog service with the user, project, and credential', async () => {
		const { controller, modelCatalogService } = makeController();
		const response = { provider: 'anthropic', verified: true, models: [] };
		modelCatalogService.getProviderModels.mockResolvedValue(response);

		const result = await controller.getProviderModels(req, mock<Response>(), 'anthropic', {
			credentialId: 'cred-1',
		} as AgentProviderModelsQueryDto);

		expect(result).toBe(response);
		expect(modelCatalogService.getProviderModels).toHaveBeenCalledWith(
			req.user,
			'project-1',
			'anthropic',
			'cred-1',
		);
	});

	it('accepts the provider of installed chat model nodes', async () => {
		const { controller, modelCatalogService } = makeController();

		await controller.getProviderModels(req, mock<Response>(), 'community', {
			credentialId: 'cred-1',
		} as AgentProviderModelsQueryDto);

		expect(modelCatalogService.getProviderModels).toHaveBeenCalledWith(
			req.user,
			'project-1',
			'community',
			'cred-1',
		);
	});

	it('rejects unknown providers', async () => {
		const { controller } = makeController();

		await expect(
			controller.getProviderModels(
				req,
				mock<Response>(),
				'not-a-provider',
				{} as AgentProviderModelsQueryDto,
			),
		).rejects.toThrow(BadRequestError);
	});
});
