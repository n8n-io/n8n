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

	/** Like {@link resolve}, for a page of executions. Checks each project once. */
	async resolveMany(user: User, agentIds: string[]): Promise<Map<string, ExecutionAgentRun>> {
		const agents = await this.agentRepository.findNamesAndProjectsByIds([...new Set(agentIds)]);

		const projectIds = [...new Set(agents.map((agent) => agent.projectId))];
		const canOpenProject = new Map(
			await Promise.all(
				projectIds.map(
					async (projectId) =>
						[
							projectId,
							await this.projectScopeService.hasScopes(user, projectId, ['agent:read']),
						] as const,
				),
			),
		);

		const found = new Map(agents.map((agent) => [agent.id, agent]));
		return new Map(
			agentIds.map((agentId): [string, ExecutionAgentRun] => {
				const agent = found.get(agentId);
				if (!agent) return [agentId, { status: 'deleted' }];
				return [
					agentId,
					{
						status: 'found',
						agentId: agent.id,
						projectId: agent.projectId,
						name: agent.name,
						canOpen: canOpenProject.get(agent.projectId) ?? false,
					},
				];
			}),
		);
	}
}
