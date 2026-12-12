import { UpdateAgentTraceCollectionDto } from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import { Body, Patch, ProjectScope, RestController } from '@n8n/decorators';
import type { Response } from 'express';

import { AgentTraceCollectionService } from './agent-trace-collection.service';

@RestController('/projects/:projectId/agents/v2')
export class AgentTraceCollectionController {
	constructor(private readonly traceCollection: AgentTraceCollectionService) {}

	@Patch('/:agentId/trace-collection')
	@ProjectScope('agent:update')
	async setTraceCollection(
		req: AuthenticatedRequest<{ projectId: string; agentId: string }>,
		_res: Response,
		@Body payload: UpdateAgentTraceCollectionDto,
	) {
		await this.traceCollection.setCollecting({
			projectId: req.params.projectId,
			agentId: req.params.agentId,
			enabled: payload.collectTraces,
		});
		return { collectTraces: payload.collectTraces };
	}
}
