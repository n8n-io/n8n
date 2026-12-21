import type { AgentModelCredentialConfig } from '@n8n/api-types';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { ForbiddenError } from '@n8n/errors';
import type { Scope } from '@n8n/permissions';

import type { KnowledgeTextFile } from '@/modules/knowledge/files/knowledge-file.service';
import { userHasScopes } from '@/permissions.ee/check-access';

import { AgentDefaultModelResolverService } from './agent-default-model-resolver.service';
import type {
	AgentDraftReference,
	CreateAgentDraftOptions,
	PersistAgentDraftOptions,
	PersistedAgentDraft,
} from './agent-draft.contracts';
import { AgentKnowledgeService } from './agent-knowledge.service';
import { AgentResponseMapper } from './agent-response.mapper';
import { AgentRuntimeCacheService } from './agent-runtime-cache.service';
import { AgentsService, type AgentCreationResult } from './agents.service';
import { AgentsSettingsService } from './agents-settings.service';

@Service()
export class AgentDraftService {
	constructor(
		private readonly settings: AgentsSettingsService,
		private readonly agents: AgentsService,
		private readonly defaultModel: AgentDefaultModelResolverService,
		private readonly agentResponseMapper: AgentResponseMapper,
		private readonly knowledge: AgentKnowledgeService,
		private readonly runtimeCache: AgentRuntimeCacheService,
	) {}

	async createDraft(
		user: User,
		projectId: string,
		name: string,
		options: CreateAgentDraftOptions = {},
	): Promise<AgentDraftReference> {
		const scopes: Scope[] = options.adoptOnCollision
			? ['agent:create', 'agent:update']
			: ['agent:create'];
		await this.settings.assertEnabled();
		if (!(await userHasScopes(user, scopes, false, { projectId }))) {
			throw new ForbiddenError('You do not have permission to access agents in this project.');
		}
		const { agent, adopted } = await this.agents.createOrAdopt(projectId, name, {
			...options,
			actor: { kind: 'user', user },
			...(options.createdBy ? { user } : {}),
			...(options.skills ? { skillCreator: user } : {}),
		});
		return { agentId: agent.id, projectId, name: agent.name, adopted };
	}

	async persistDraft(
		user: User,
		projectId: string,
		options: PersistAgentDraftOptions,
	): Promise<PersistedAgentDraft | null> {
		await this.settings.assertEnabled();
		const existing = await this.agents.findById(options.id, projectId);
		if (existing && !options.adoptOnCollision) return null;
		const scopes: Scope[] =
			existing || options.adoptOnCollision ? ['agent:create', 'agent:update'] : ['agent:create'];
		if (!(await userHasScopes(user, scopes, false, { projectId }))) {
			throw new ForbiddenError('You do not have permission to create agents in this project.');
		}
		let creationResult: AgentCreationResult;
		if (existing) {
			creationResult = await this.agents.getCreationResult(existing, true);
		} else {
			creationResult = await this.createPendingDraft(user, projectId, options);
		}
		const { agent, adopted } = creationResult;

		if (
			adopted &&
			options.parentFolderId !== undefined &&
			agent.parentFolderId !== options.parentFolderId
		) {
			await this.agents.move(agent.id, projectId, options.parentFolderId);
			agent.parentFolderId = options.parentFolderId;
		}

		return {
			id: agent.id,
			name: agent.name,
			getState: async () => ({
				...(await this.agentResponseMapper.toAgentDto(agent, projectId, user)),
				adopted,
			}),
		};
	}

	private async createPendingDraft(
		user: User,
		projectId: string,
		options: PersistAgentDraftOptions,
	) {
		let defaultModel: AgentModelCredentialConfig | null = null;
		if (options.config?.model === undefined) {
			defaultModel = await this.defaultModel.resolve(user, projectId);
		}
		return await this.agents.createOrAdopt(projectId, options.name, {
			actor: { kind: 'user', user },
			user,
			createdBy: 'user',
			id: options.id,
			...(options.parentFolderId !== undefined ? { parentFolderId: options.parentFolderId } : {}),
			adoptOnCollision: options.adoptOnCollision,
			config: options.config,
			pushRef: options.pushRef,
			...(defaultModel ? { defaultModel } : {}),
		});
	}

	async deleteDraft(user: User, projectId: string, agentId: string): Promise<void> {
		if (!(await userHasScopes(user, ['agent:delete'], false, { projectId }))) {
			throw new ForbiddenError('You do not have permission to access agents in this project.');
		}
		await this.agents.delete(agentId, user, projectId);
	}

	/** Store text documents as the agent's knowledge files, with the checks of an
	 *  upload, and return how many were stored. */
	async attachKnowledgeFiles(
		user: User,
		projectId: string,
		agentId: string,
		files: KnowledgeTextFile[],
	): Promise<number> {
		if (!(await userHasScopes(user, ['agent:update'], false, { projectId }))) {
			throw new ForbiddenError('You do not have permission to update agents in this project.');
		}
		const stored = await this.knowledge.uploadTextFiles(agentId, projectId, files);
		// The runtime decides on the knowledge tools when it is built.
		this.runtimeCache.clearRuntimes(agentId);
		return stored.length;
	}

	/** Link a shared knowledge collection to the agent, with the checks of the
	 *  route that does it. */
	async addKnowledgeCollection(
		user: User,
		projectId: string,
		agentId: string,
		collectionId: string,
	): Promise<void> {
		if (!(await userHasScopes(user, ['agent:update'], false, { projectId }))) {
			throw new ForbiddenError('You do not have permission to update agents in this project.');
		}

		await this.knowledge.addCollection(user, agentId, projectId, collectionId);

		// The runtime decides on the collection tools when it is built.
		this.runtimeCache.clearRuntimes(agentId);
	}
}
