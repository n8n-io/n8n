import type { ExecutionAgentRun } from '@n8n/api-types';
import { ProjectScopeService } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import type { RelatedAgentRun } from 'n8n-workflow';

import { AgentRepository } from './repositories/agent.repository';

/** Names the agent that started an execution, for the execution page. */
@Service()
export class AgentRunAttributionService {
	constructor(
		private readonly agentRepository: AgentRepository,
		private readonly projectScopeService: ProjectScopeService,
	) {}

	async resolve(
		user: User,
		parentAgentRun: Pick<RelatedAgentRun, 'agentId'>,
	): Promise<ExecutionAgentRun> {
		const agent = await this.agentRepository.findNameAndProjectById(parentAgentRun.agentId);
		if (!agent) return { status: 'deleted' };

		return {
			status: 'found',
			agentId: agent.id,
			projectId: agent.projectId,
			name: agent.name,
			canOpen: await this.projectScopeService.hasScopes(user, agent.projectId, ['agent:read']),
		};
	}
}
