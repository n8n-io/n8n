import type {
	AgentFileDto,
	AgentKnowledgeCollectionDto,
	KnowledgeFileContentDto,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { ensureError } from '@n8n/utils/errors/ensure-error';

import {
	KnowledgeCollectionCatalogService,
	type KnowledgeCollectionLinkChange,
} from '@/modules/knowledge/collections/knowledge-collection-catalog.service';
import { KnowledgeFileCleanupService } from '@/modules/knowledge/files/knowledge-file-cleanup.service';
import {
	KnowledgeFileService,
	type KnowledgeWriteRunner,
	type KnowledgeFileUploadResult,
	type KnowledgeTextFile,
} from '@/modules/knowledge/files/knowledge-file.service';
import {
	KnowledgeOwnFilesService,
	type KnowledgeOwnFiles,
} from '@/modules/knowledge/files/knowledge-own-files.service';
import { cleanupUploadedTempFiles } from '@/modules/knowledge/files/knowledge-upload.middleware';
import { KnowledgeAvailabilityService } from '@/modules/knowledge/knowledge-availability.service';
import type { KnowledgeConsumerScope } from '@/modules/knowledge/knowledge-consumer-scope';
import { KnowledgeRetrievalService } from '@/modules/knowledge/retrieval/knowledge-retrieval.service';

import type { ProjectAgent } from './entities/agent.entity';
import { AgentProjectDeletionRepository } from './repositories/agent-project-deletion.repository';
import { AgentRepository } from './repositories/agent.repository';
import { assertAgentNotArchived } from './utils/agent-draft.utils';
import { getAgentOrThrow } from './utils/get-agent-or-throw';

export interface AgentKnowledgeCollectionLinkResult extends KnowledgeCollectionLinkChange {
	agentPublished: boolean;
}

/**
 * The agent-facing entry point for uploaded-file knowledge. It checks that the
 * knowledge module is active and that the agent belongs to the project, then
 * delegates to the knowledge module with an agent scope and the
 * project-deletion fence.
 */
@Service()
export class AgentKnowledgeService {
	constructor(
		private readonly agentRepository: AgentRepository,
		private readonly knowledgeFileService: KnowledgeFileService,
		private readonly knowledgeRetrievalService: KnowledgeRetrievalService,
		private readonly knowledgeAvailabilityService: KnowledgeAvailabilityService,
		private readonly projectDeletion: AgentProjectDeletionRepository,
		private readonly knowledgeFileCleanupService: KnowledgeFileCleanupService,
		private readonly collectionCatalogService: KnowledgeCollectionCatalogService,
		private readonly ownFilesService: KnowledgeOwnFilesService,
		private readonly logger: Logger,
	) {
		this.logger = this.logger.scoped('agents');
	}

	async uploadFiles(
		user: User,
		agentId: string,
		projectId: string,
		files: Express.Multer.File[],
	): Promise<KnowledgeFileUploadResult[]> {
		let ownFiles: KnowledgeOwnFiles;
		let agent: ProjectAgent;
		try {
			const checked = await this.scopeWithAgentFor(agentId, projectId, { forWrite: true });
			agent = checked.agent;
			ownFiles = await this.ownFilesService.ownFiles(checked.scope);
		} catch (error) {
			// The knowledge module removes the temp files it receives; these never reach it.
			await cleanupUploadedTempFiles(files);
			throw error;
		}

		return await ownFiles.upload(
			files,
			{ identityId: agent.identityId, agentName: agent.name, createdById: user.id },
			this.writeFence(projectId),
		);
	}

	/** Attaches text documents without a multer request, through the checks of an upload. */
	async uploadTextFiles(
		agentId: string,
		projectId: string,
		files: KnowledgeTextFile[],
	): Promise<KnowledgeFileUploadResult[]> {
		const scope = await this.scopeFor(agentId, projectId, { forWrite: true });
		return await this.knowledgeFileService.uploadTextFiles(
			scope,
			files,
			this.writeFence(projectId),
		);
	}

	async listFiles(agentId: string, projectId: string): Promise<AgentFileDto[]> {
		const scope = await this.scopeFor(agentId, projectId);
		const files = await this.ownFilesService.ownFiles(scope);
		return await files.list();
	}

	/** An archived agent's files stay readable, like its file list. */
	async readFileContent(
		agentId: string,
		projectId: string,
		fileId: string,
	): Promise<KnowledgeFileContentDto> {
		const scope = await this.scopeFor(agentId, projectId);
		const files = await this.ownFilesService.ownFiles(scope);
		return await files.readContent(fileId);
	}

	async warmKnowledgeSandbox(agentId: string, projectId: string): Promise<void> {
		const scope = await this.scopeFor(agentId, projectId);
		await this.knowledgeRetrievalService.warmSandbox(scope);
	}

	/** Returns false when the agent has no file with this id, so nothing was deleted. */
	async deleteFile(agentId: string, projectId: string, fileId: string): Promise<boolean> {
		const scope = await this.scopeFor(agentId, projectId, { forWrite: true });
		const ownFiles = await this.ownFilesService.ownFiles(scope);
		return await ownFiles.delete(fileId, this.writeFence(projectId));
	}

	async listCollections(
		user: User,
		agentId: string,
		projectId: string,
	): Promise<AgentKnowledgeCollectionDto[]> {
		await this.scopeFor(agentId, projectId);
		return await this.collectionCatalogService.listForAgent(user, projectId, agentId);
	}

	async addCollection(
		user: User,
		agentId: string,
		projectId: string,
		collectionId: string,
	): Promise<AgentKnowledgeCollectionLinkResult> {
		const { agentPublished } = await this.scopeWithAgentFor(agentId, projectId, {
			forWrite: true,
		});
		const change = await this.collectionCatalogService.addAgent(
			user,
			{ projectId, collectionId },
			agentId,
			this.writeFence(projectId),
		);
		return { ...change, agentPublished };
	}

	async removeCollection(
		user: User,
		agentId: string,
		projectId: string,
		collectionId: string,
	): Promise<AgentKnowledgeCollectionLinkResult> {
		const { scope, agentPublished } = await this.scopeWithAgentFor(agentId, projectId, {
			forWrite: true,
		});
		const change = await this.collectionCatalogService.removeAgent(
			user,
			{ projectId, collectionId },
			agentId,
			this.writeFence(projectId),
		);
		// The link is gone and the caller still clears the runtime, so a failed check must not fail the remove.
		try {
			await this.knowledgeRetrievalService.destroySandboxWithoutFiles(scope);
		} catch (error) {
			this.logger.warn('Failed to check the knowledge sandbox after a collection remove', {
				agentId,
				projectId,
				error: ensureError(error).message,
			});
		}

		return { ...change, agentPublished };
	}

	/** Cleans up files before the agent or project deletion cascades remove their references. */
	async deleteAllFilesForAgent(projectId: string, agentId: string): Promise<void> {
		const scope: KnowledgeConsumerScope = { kind: 'agent', projectId, agentId };
		if (!this.knowledgeAvailabilityService.isModuleActive()) {
			await this.knowledgeFileCleanupService.deleteStoredBytes(scope);
			return;
		}

		await this.knowledgeFileService.deleteAll(scope);
	}

	/** Best-effort passthrough for agent/project deletion; never throws. */
	async destroyKnowledgeSandbox(projectId: string, agentId: string): Promise<void> {
		await this.knowledgeRetrievalService.destroySandbox({ kind: 'agent', projectId, agentId });
	}

	/** Each write waits for, and blocks, the deletion of the project. */
	private writeFence(projectId: string): KnowledgeWriteRunner {
		return async (write) => await this.projectDeletion.withWritableProject(projectId, write);
	}

	/** The scope of a feature call: the module must be active and the agent must be in the project. */
	private async scopeFor(
		agentId: string,
		projectId: string,
		options: { forWrite?: boolean } = {},
	): Promise<KnowledgeConsumerScope> {
		return (await this.scopeWithAgentFor(agentId, projectId, options)).scope;
	}

	/** Same checks as `scopeFor`. Set `forWrite` for a call that changes the knowledge: it refuses an archived agent. */
	private async scopeWithAgentFor(
		agentId: string,
		projectId: string,
		{ forWrite = false }: { forWrite?: boolean } = {},
	): Promise<{ scope: KnowledgeConsumerScope; agentPublished: boolean; agent: ProjectAgent }> {
		this.knowledgeAvailabilityService.assertModuleActive();
		const agent = await getAgentOrThrow(this.agentRepository, agentId, projectId);
		if (forWrite) assertAgentNotArchived(agent);
		return {
			scope: { kind: 'agent', projectId, agentId },
			agentPublished: agent.activeVersionId !== null,
			agent,
		};
	}
}
