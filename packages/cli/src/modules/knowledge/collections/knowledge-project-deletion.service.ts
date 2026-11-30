import { TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';

import { KnowledgeFileCleanupService } from '../files/knowledge-file-cleanup.service';
import {
	separateDatabaseContent,
	type KnowledgeFileStorageReference,
} from '../files/knowledge-file-store';
import { KnowledgeCollectionFileRepository } from '../repositories/knowledge-collection-file.repository';
import { KnowledgeProjectDeletionRepository } from '../repositories/knowledge-project-deletion.repository';

/**
 * Deletes the stored content of the collection files of a project that is being
 * deleted. The project delete in core calls it, and so does the user deletion
 * handler of the module for the personal project of a user.
 */
@Service()
export class KnowledgeProjectDeletionService {
	constructor(
		private readonly projectDeletionRepository: KnowledgeProjectDeletionRepository,
		private readonly fileRepository: KnowledgeCollectionFileRepository,
		private readonly fileCleanupService: KnowledgeFileCleanupService,
		private readonly transactions: TransactionRunner,
	) {}

	/** From now on, uploads to the collections of the project are refused. */
	async beginProjectDeletion(projectId: string): Promise<void> {
		await this.projectDeletionRepository.beginDeletion(projectId);
	}

	/**
	 * Deletes the file content that the database stores and the marker. Returns where
	 * the rest of the content is stored, so that the caller deletes it after the commit.
	 */
	async completeProjectDeletion(
		projectId: string,
		ctx: OperationContext,
	): Promise<KnowledgeFileStorageReference[]> {
		const files = await this.fileRepository.findStorageReferencesByProjectId(projectId, ctx);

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
	 * Deletes the collection files of the personal project of a user, before the
	 * transaction that deletes the account: no hook runs after that commit. The
	 * collections stay, with no files, and the marker refuses uploads to them
	 * until that transaction deletes them with the project.
	 */
	async deleteFilesBeforeUserDeletion(personalProjectId: string): Promise<void> {
		await this.projectDeletionRepository.beginDeletion(personalProjectId);

		const filesStoredOutsideDatabase = await this.transactions.run({}, async (ctx) => {
			const files = await this.fileRepository.findStorageReferencesByProjectId(
				personalProjectId,
				ctx,
			);
			const { databaseKeys, filesStoredOutsideDatabase } = separateDatabaseContent(files);
			await this.fileRepository.deleteDatabaseContent(databaseKeys, ctx);
			await this.fileRepository.deleteByProjectId(personalProjectId, ctx);

			return filesStoredOutsideDatabase;
		});

		await this.deleteStoredFiles(personalProjectId, filesStoredOutsideDatabase);
	}

	/** Runs in the transaction that deletes the account and its personal project. */
	async completeUserDeletion(personalProjectId: string, ctx: OperationContext): Promise<void> {
		await this.projectDeletionRepository.completeDeletion(personalProjectId, ctx);
	}
}
