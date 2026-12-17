import type {
	AgentAccessOverview,
	AgentCredentialAccessItem,
	AgentCredentialAccessSource,
} from '@n8n/api-types';
import {
	CredentialsRepository,
	ProjectRepository,
	type CredentialsEntity,
	type CredentialUsedByWorkflow,
	type User,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { NotFoundError } from '@n8n/errors';

import { CredentialsService } from '@/credentials/credentials.service';
import { canAccountUse } from '@/permissions.ee/check-access';
import { OwnershipService } from '@/services/ownership.service';

import { AgentRepository } from './repositories/agent.repository';

/**
 * Lists the credentials a published run of an agent can use, and why. The run
 * acts as the agent account, so this follows the same two routes as the access check:
 * the home project of the agent, or a share with the personal project of its
 * account.
 */
@Service()
export class AgentAccessService {
	constructor(
		private readonly agentRepository: AgentRepository,
		private readonly projectRepository: ProjectRepository,
		private readonly credentialsRepository: CredentialsRepository,
		private readonly credentialsService: CredentialsService,
		private readonly ownershipService: OwnershipService,
	) {}

	/**
	 * The credentials shared with the agent account, each with its owner and
	 * whether this person can use it. Same shape and rule as the credentials a
	 * workflow uses: a picker shows one the person cannot use as blocked, with
	 * its owner to ask.
	 */
	async listCredentialsSharedWithAgent(
		user: User,
		agentId: string,
		projectId: string,
	): Promise<CredentialUsedByWorkflow[]> {
		const agent = await this.agentRepository.findByIdAndProjectId(agentId, projectId);
		if (!agent) throw new NotFoundError(`Agent "${agentId}" not found`);
		const personalProject = await this.projectRepository.getPersonalProjectForUser(
			agent.identityId,
		);
		if (!personalProject) return [];

		const ids = (await this.credentialsRepository.findAllCredentialsForProject(personalProject.id))
			.filter((c) => !c.isResolvable)
			.map((c) => c.id);
		if (ids.length === 0) return [];

		const credentials = await this.credentialsRepository.getManyByIds(ids, { withSharings: true });
		return await Promise.all(
			credentials.map(async (credential) => {
				const { homeProject, sharedWithProjects } =
					this.ownershipService.addOwnedByAndSharedWith(credential);
				return {
					id: credential.id,
					name: credential.name,
					type: credential.type,
					currentUserCanUse: await canAccountUse(user, { credentialId: credential.id }),
					homeProject,
					sharedWithProjects,
				};
			}),
		);
	}

	/**
	 * The credentials a person can pick for this agent: the ones they can use in
	 * the project, plus the ones shared with the agent account that they can use
	 * too. Same rule as a run that a person starts.
	 */
	async listUsableCredentials(user: User, agentId: string, projectId: string) {
		const agent = await this.agentRepository.findByIdAndProjectId(agentId, projectId);
		if (!agent) throw new NotFoundError(`Agent "${agentId}" not found`);

		const options = { excludePersonalRoute: true, excludeResolvable: true };
		const inProject = await this.credentialsService.getCredentialsAUserCanUseInAWorkflow(user, {
			projectId,
			...options,
		});
		const personalProject = await this.projectRepository.getPersonalProjectForUser(
			agent.identityId,
		);
		if (!personalProject) return inProject;

		// Only credentials this person can read come back, plus global ones.
		const sharedWithAgent = await this.credentialsService.getCredentialsAUserCanUseInAWorkflow(
			user,
			{ projectId: personalProject.id, ...options },
		);
		const ids = new Set(inProject.map((c) => c.id));
		return [...inProject, ...sharedWithAgent.filter((c) => !ids.has(c.id))];
	}

	async list(agentId: string, projectId: string): Promise<AgentAccessOverview> {
		const agent = await this.agentRepository.findByIdAndProjectId(agentId, projectId);
		if (!agent) throw new NotFoundError(`Agent "${agentId}" not found`);

		const personalProject = await this.projectRepository.getPersonalProjectForUser(
			agent.identityId,
		);
		const personalProjectId = personalProject?.id;

		return { credentials: await this.listCredentials(projectId, personalProjectId) };
	}

	private async listCredentials(
		projectId: string,
		personalProjectId: string | undefined,
	): Promise<AgentCredentialAccessItem[]> {
		const [inHomeProject, sharedWithAgent, global] = await Promise.all([
			this.credentialsRepository.findAllCredentialsForProject(projectId),
			personalProjectId
				? this.credentialsRepository.findAllCredentialsForProject(personalProjectId)
				: Promise.resolve([]),
			this.credentialsRepository.findAllGlobalCredentials(),
		]);

		const items = new Map<string, AgentCredentialAccessItem>();
		const add = (credentials: CredentialsEntity[], source: AgentCredentialAccessSource) => {
			for (const { id, name, type, isResolvable } of credentials) {
				// End-user credentials resolve for each caller, not for the agent.
				if (isResolvable) continue;
				const item = items.get(id) ?? { id, name, type, sources: [] };
				if (!item.sources.includes(source)) item.sources.push(source);
				items.set(id, item);
			}
		};
		add(inHomeProject, 'homeProject');
		add(sharedWithAgent, 'sharedWithAgent');
		add(global, 'global');

		return [...items.values()].sort((a, b) => a.name.localeCompare(b.name));
	}
}
