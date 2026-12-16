import type { ExecutionAgentRun } from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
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
		private readonly moduleRegistry: ModuleRegistry,
	) {}

	/**
	 * Finds the agent through the service account that the run stamped. Runs from
	 * before that stamp, and inline agents, have only the agent ID.
	 * Returns `undefined` when the agents module is not active: its tables are not loaded then.
	 */
	async resolve(
		user: User,
		parentAgentRun: Pick<RelatedAgentRun, 'agentId' | 'agentServiceAccountId'>,
	): Promise<ExecutionAgentRun | undefined> {
		if (!this.moduleRegistry.isActive('agents')) return undefined;

		const { agentId, agentServiceAccountId } = parentAgentRun;
		const agent = agentServiceAccountId
			? await this.agentRepository.findNameAndProjectByIdentityId(agentServiceAccountId)
			: await this.agentRepository.findNameAndProjectById(agentId);
		if (!agent) return { status: 'deleted' };

		return {
			status: 'found',
			agentId: agent.id,
			projectId: agent.projectId,
			name: agent.name,
			// An instance agent has no project, so no page to open.
			canOpen:
				agent.projectId !== null &&
				(await this.projectScopeService.hasScopes(user, agent.projectId, ['agent:read'])),
		};
	}
}
