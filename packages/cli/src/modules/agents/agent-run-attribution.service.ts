import type { ExecutionAgentRun } from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
import { ProjectScopeService } from '@n8n/backend-services';
import { accountFullName, isPerson, type User, UserRepository } from '@n8n/db';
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
		private readonly userRepository: UserRepository,
	) {}

	/**
	 * Finds the agent through the service account that the run stamped. Runs from
	 * before that stamp, and inline agents, have only the agent ID.
	 * Returns `undefined` when the agents module is not active: its tables are not loaded then.
	 */
	async resolve(
		user: User,
		parentAgentRun: Pick<RelatedAgentRun, 'agentId' | 'agentServiceAccountId' | 'requesterId'>,
	): Promise<ExecutionAgentRun | undefined> {
		if (!this.moduleRegistry.isActive('agents')) return undefined;

		const { agentId, agentServiceAccountId, requesterId } = parentAgentRun;
		const [agent, requestedBy] = await Promise.all([
			agentServiceAccountId
				? this.agentRepository.findNameAndProjectByIdentityId(agentServiceAccountId)
				: this.agentRepository.findNameAndProjectById(agentId),
			requesterId ? this.requesterOf(requesterId) : undefined,
		]);
		if (!agent) return { status: 'deleted', ...(requestedBy && { requestedBy }) };

		return {
			...(requestedBy && { requestedBy }),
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

	/** The name of the person who asked the agent. None when the account is gone or has no name. */
	private async requesterOf(requesterId: string): Promise<{ name: string } | undefined> {
		const requester = await this.userRepository.findOneBy({ id: requesterId });
		if (!requester) return undefined;
		// A person who has not accepted an invite has no name yet.
		const name = isPerson(requester)
			? [requester.firstName, requester.lastName].filter(Boolean).join(' ')
			: accountFullName(requester);
		return name ? { name } : undefined;
	}
}
