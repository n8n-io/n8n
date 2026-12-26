import type { ExecutionAgentRun } from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
import { ProjectScopeService } from '@n8n/backend-services';
import { accountFullName, isPerson, type User, UserRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import type { RelatedAgentRun } from 'n8n-workflow';

import { AgentRepository } from './repositories/agent.repository';

type FoundAgentRun = Extract<ExecutionAgentRun, { status: 'found' }>;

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
			this.agentRepository.findNameAndProject(
				agentServiceAccountId ? { identityId: agentServiceAccountId } : { id: agentId },
			),
			requesterId ? this.requesterOf(requesterId) : undefined,
		]);
		if (!agent) return { status: 'deleted', ...(requestedBy && { requestedBy }) };

		return {
			...(requestedBy && { requestedBy }),
			status: 'found',
			agentId: agent.id,
			projectId: agent.projectId,
			name: agent.name,
			personalisation: agent.personalisation,
			// An instance agent has no project, so no page to open.
			canOpen:
				agent.projectId !== null &&
				(await this.projectScopeService.hasScopes(user, agent.projectId, ['agent:read'])),
		};
	}

	/**
	 * The agent of each service account in `accountIds`, for a page of executions.
	 * An account that belongs to no agent is not in the result. Reads the projects the
	 * viewer can open agents in with one query.
	 * Returns an empty map when the agents module is not active.
	 */
	async resolveAccounts(user: User, accountIds: string[]): Promise<Map<string, FoundAgentRun>> {
		if (accountIds.length === 0 || !this.moduleRegistry.isActive('agents')) return new Map();

		const agents = await this.agentRepository.findNamesAndProjectsByIdentityIds(accountIds);

		// One query for all projects: the executions page reloads this list every few seconds.
		// `null` means a global scope, so the viewer can open every project agent.
		const hasProjectAgent = agents.some(({ projectId }) => projectId !== null);
		const openable = hasProjectAgent
			? await this.projectScopeService.getProjectIds(user, ['agent:read'])
			: [];
		const openableProjects = openable === null ? null : new Set(openable);

		return new Map(
			agents.map((agent) => [
				agent.identityId,
				{
					status: 'found',
					agentId: agent.id,
					projectId: agent.projectId,
					name: agent.name,
					personalisation: agent.personalisation,
					canOpen:
						agent.projectId !== null &&
						(openableProjects === null || openableProjects.has(agent.projectId)),
				},
			]),
		);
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
