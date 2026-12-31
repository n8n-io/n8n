import type { OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';

import { KnowledgeFileCleanupService } from '../files/knowledge-file-cleanup.service';
import {
	separateDatabaseContent,
	type KnowledgeFileStorageReference,
} from '../files/knowledge-file-store';
import { KnowledgeCollectionFileRepository } from '../repositories/knowledge-collection-file.repository';
import { KnowledgeMcpServerFileRepository } from '../repositories/knowledge-mcp-server-file.repository';
import { KnowledgeProjectDeletionRepository } from '../repositories/knowledge-project-deletion.repository';

/**
 * Deletes the stored content of the collection files and the custom MCP server files
 * of a project that is being deleted. The project delete in core calls it, and so does the user deletion
 * handler of the module for the personal project of a user.
 */
@Service()
export class KnowledgeProjectDeletionService {
	constructor(
		private readonly projectDeletionRepository: KnowledgeProjectDeletionRepository,
		private readonly fileRepository: KnowledgeCollectionFileRepository,
		private readonly mcpServerFileRepository: KnowledgeMcpServerFileRepository,
		private readonly fileCleanupService: KnowledgeFileCleanupService,
	) {}

	/** The collection files and the server files of the project. */
	private async findStorageReferences(
		projectId: string,
		ctx: OperationContext,
	): Promise<KnowledgeFileStorageReference[]> {
		return [
			...(await this.fileRepository.findStorageReferencesByProjectId(projectId, ctx)),
			...(await this.mcpServerFileRepository.findStorageReferencesByProjectId(projectId, ctx)),
		];
	}

	/** From now on, uploads to the collections of the project and new collections are refused. */
	async beginProjectDeletion(projectId: string, ctx: OperationContext = {}): Promise<void> {
		await this.projectDeletionRepository.beginDeletion(projectId, ctx);
	}

	/** Accepts uploads and new collections again, when the delete stops before anything moved. */
	async cancelProjectDeletion(projectId: string): Promise<void> {
		await this.projectDeletionRepository.completeDeletion(projectId, {});
	}

	/**
	 * Deletes the file content that the database stores and the marker. Returns where
	 * the rest of the content is stored, so that the caller deletes it after the commit.
	 */
	async completeProjectDeletion(
		projectId: string,
		ctx: OperationContext,
	): Promise<KnowledgeFileStorageReference[]> {
		const files = await this.findStorageReferences(projectId, ctx);

		const { databaseKeys, filesStoredOutsideDatabase } = separateDatabaseContent(files);

		await this.fileRepository.deleteDatabaseContent(databaseKeys, ctx);

		await this.projectDeletionRepository.completeDeletion(projectId, ctx);

		return filesStoredOutsideDatabase;
	}

	/** Runs after the commit. A failure only leaves unused content, so it never throws. */
	async deleteStoredFiles(
		projectId: string,
		files: KnowledgeFileStorageReference[],
	): Promise<void> {
		await this.fileCleanupService.deleteStoredFiles(files, { projectId });
	}

	/**
	 * Runs in the transaction that deletes the account and its personal project. Deletes the
	 * file content that the database stores. The cascade deletes the file rows with the
	 * project. The returned callback deletes the rest of the content after the commit.
	 */
	async deleteFilesInUserDeletion(
		personalProjectId: string,
		ctx: OperationContext,
	): Promise<() => Promise<void>> {
		// An upload that starts now waits, and then finds no project.
		await this.projectDeletionRepository.lockProject(personalProjectId, ctx);

		const files = await this.findStorageReferences(personalProjectId, ctx);
		const { databaseKeys, filesStoredOutsideDatabase } = separateDatabaseContent(files);
		await this.fileRepository.deleteDatabaseContent(databaseKeys, ctx);

		return async () => await this.deleteStoredFiles(personalProjectId, filesStoredOutsideDatabase);
	}
}
