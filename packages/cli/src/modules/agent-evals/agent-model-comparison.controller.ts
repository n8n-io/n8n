import { GoldCaseStateDto, type GoldCaseRecord, type GoldCaseState } from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import { Body, Get, Put, ProjectScope, RestController } from '@n8n/decorators';

import { AgentEvalsFlagGate } from './agent-evals-flag-gate';
import { GoldCaseService } from './gold-case/gold-case.service';

type AgentParam = { projectId: string; agentId: string };
type ThreadParam = AgentParam & { threadId: string };

/**
 * REST surface for gold cases and model comparisons. Nested under the agent so `@ProjectScope`
 * rejects before the handler runs. It follows the rules of `AgentEvalsController`: every handler
 * checks the `101_agent_evals` flag, and the scopes are `agent:read` for reads, `agent:execute` for
 * starting a comparison, and `agent:update` for the other writes.
 */
@RestController('/projects/:projectId/agents/v2')
export class AgentModelComparisonController {
	constructor(
		private readonly goldCases: GoldCaseService,
		private readonly flagGate: AgentEvalsFlagGate,
	) {}

	// ---- gold cases ----

	@Put('/:agentId/threads/:threadId/gold-case')
	@ProjectScope('agent:update')
	async setGoldCaseState(
		req: AuthenticatedRequest<ThreadParam>,
		_res: unknown,
		@Body payload: GoldCaseStateDto,
	): Promise<{ state: GoldCaseState | 'empty' }> {
		await this.flagGate.assertEnabled(req.user);
		const { projectId, agentId, threadId } = req.params;
		return await this.goldCases.setState(req.user, projectId, agentId, threadId, payload.state);
	}

	@Get('/:agentId/gold-cases')
	@ProjectScope('agent:read')
	async listGoldCases(req: AuthenticatedRequest<AgentParam>): Promise<GoldCaseRecord[]> {
		await this.flagGate.assertEnabled(req.user);
		return await this.goldCases.list(req.params.agentId);
	}
}
