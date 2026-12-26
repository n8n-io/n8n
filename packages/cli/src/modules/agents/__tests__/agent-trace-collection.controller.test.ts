import { UpdateAgentTraceCollectionDto } from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import type { Response } from 'express';
import { mock } from 'vitest-mock-extended';

import { AgentTraceCollectionController } from '../agent-trace-collection.controller';
import type { AgentTraceCollectionService } from '../agent-trace-collection.service';
import {
	expectProjectScopedAgentRoutes,
	getRoutesByHandlerName,
} from './test-utils/controller-route-metadata';

describe('AgentTraceCollectionController', () => {
	expectProjectScopedAgentRoutes(AgentTraceCollectionController);

	it('requires agent:update to change trace collection', () => {
		const routes = getRoutesByHandlerName(AgentTraceCollectionController);

		expect(routes.get('setTraceCollection')?.accessScope?.scope).toBe('agent:update');
	});

	it('stores the choice for the agent in the project', async () => {
		const traceCollection = mock<AgentTraceCollectionService>();
		const controller = new AgentTraceCollectionController(traceCollection);
		const req = mock<AuthenticatedRequest<{ projectId: string; agentId: string }>>({
			params: { projectId: 'project-1', agentId: 'agent-1' },
		});

		const result = await controller.setTraceCollection(
			req,
			mock<Response>(),
			new UpdateAgentTraceCollectionDto({ collectTraces: true }),
		);

		expect(traceCollection.setCollecting).toHaveBeenCalledWith({
			projectId: 'project-1',
			agentId: 'agent-1',
			enabled: true,
		});
		expect(result).toEqual({ collectTraces: true });
	});
});
