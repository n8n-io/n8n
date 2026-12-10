import type { ServiceAccountOverviewItem, ServiceAccountOverviewResponse } from '@n8n/api-types';
import { ProjectRelationRepository, ProjectRepository, ServiceAccountRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import { GLOBAL_AGENT_ROLE_SLUG } from '@n8n/permissions';

import { AgentRepository } from './repositories/agent.repository';

/**
 * The service accounts list of the users settings: every account, the
 * accounts of agents included, with its agent and its team projects. The
 * accounts of instance agents, such as the Assistant, stay out: n8n creates
 * them, no builder configures them, and nobody can manage their access.
 */
@Service()
export class ServiceAccountOverviewService {
	constructor(
		private readonly serviceAccountRepository: ServiceAccountRepository,
		private readonly agentRepository: AgentRepository,
		private readonly projectRelationRepository: ProjectRelationRepository,
		private readonly projectRepository: ProjectRepository,
	) {}

	async list({
		skip,
		take,
		search,
	}: {
		skip: number;
		take: number;
		search?: string;
	}): Promise<ServiceAccountOverviewResponse> {
		const [accounts, count] = await this.serviceAccountRepository.findAccountsAndCount({
			skip,
			take,
			search,
			excludeIds: await this.agentRepository.findInstanceAgentIdentityIds(),
		});
		const accountIds = accounts.map(({ id }) => id);
		const agents = await this.agentRepository.findByIdentityIds(accountIds);
		const projectIdsByAccount =
			await this.projectRelationRepository.findProjectIdsByUserIds(accountIds);
		const teamProjects = new Map(
			(
				await this.projectRepository.findTeamProjectInfoByIds([
					...new Set([...projectIdsByAccount.values()].flat()),
				])
			).map(({ id, name }) => [id, { id, name }]),
		);

		const items = accounts.map((account): ServiceAccountOverviewItem => {
			const agent = agents.get(account.id) ?? null;
			const projects = (projectIdsByAccount.get(account.id) ?? []).flatMap((projectId) => {
				const project = teamProjects.get(projectId);
				return project ? [project] : [];
			});
			return {
				accountId: account.id,
				name: account.details.name,
				description: account.details.description,
				kind: account.role.slug === GLOBAL_AGENT_ROLE_SLUG ? 'agent' : 'service',
				role: account.role.slug,
				disabled: account.disabled,
				createdAt: account.createdAt.toISOString(),
				agent,
				projects,
			};
		});
		return { items, count };
	}
}
