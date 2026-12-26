import { Logger } from '@n8n/backend-common';
import { ExecutionDataJsonStore } from '@n8n/backend-services';
import { Service } from '@n8n/di';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { retry } from '@n8n/utils/retry';
import { ErrorReporter } from 'n8n-core';

import type { KnowledgeConsumerScope } from '../knowledge-consumer-scope';
import { KnowledgeFileCleanupRepository } from '../repositories/knowledge-file-cleanup.repository';
import { KnowledgeFileStore, type KnowledgeFileStorageReference } from './knowledge-file-store';
import { registerKnowledgeByteStores } from './register-knowledge-byte-stores';

/** A short storage outage must not leave content behind, so a delete gets a few attempts. */
export const STORED_FILE_DELETE_ATTEMPTS = 3;
const STORED_FILE_DELETE_RETRY_INTERVAL_MS = 500;

/** Deletes stored knowledge bytes without requiring the entity metadata of the module. */
@Service()
export class KnowledgeFileCleanupService {
	private readonly logger: Logger;

	constructor(
		private readonly fileCleanupRepository: KnowledgeFileCleanupRepository,
		private readonly fileStore: KnowledgeFileStore,
		private readonly executionDataJsonStore: ExecutionDataJsonStore,
		private readonly errorReporter: ErrorReporter,
		logger: Logger,
	) {
		this.logger = logger.scoped('knowledge');
	}

	/**
	 * Deletes the stored bytes of the files of the agent in `agent_files` and in its
	 * private collection, without removing the file rows.
	 */
	async deleteStoredBytes(scope: KnowledgeConsumerScope): Promise<void> {
		const files = [
			...(await this.fileCleanupRepository.findStorageReferencesByAgentId(scope.agentId)),
			...(await this.fileCleanupRepository.findPrivateCollectionStorageReferencesByAgentId(
				scope.agentId,
			)),
		];
		if (files.length === 0) {
			return;
		}

		await this.deleteFromFileStore(files);
	}

	/**
	 * Deletes the stored content of files whose rows are already gone. A failure
	 * only leaves unused content in storage, so it is logged and reported, never thrown.
	 */
	async deleteStoredFiles(
		files: KnowledgeFileStorageReference[],
		logContext: Record<string, string>,
	): Promise<void> {
		if (files.length === 0) {
			return;
		}

		let lastError: unknown;
		const isDeleted = await retry(
			async () => {
				try {
					await this.deleteFromFileStore(files);

					return true;
				} catch (error) {
					lastError = error;
					return false;
				}
			},
			STORED_FILE_DELETE_RETRY_INTERVAL_MS,
			STORED_FILE_DELETE_ATTEMPTS,
		);

		if (isDeleted) {
			return;
		}

		this.logger.warn('Failed to delete the stored content of knowledge collection files', {
			...logContext,
			fileCount: files.length,
			storageKeys: files.map((file) => file.storageKey),
			error: getErrorMessage(lastError),
		});

		this.errorReporter.error(lastError, {
			shouldBeLogged: false,
			extra: { ...logContext, fileCount: files.length },
		});
	}

	/** Deletes the content of the files, wherever the file store keeps it. */
	private async deleteFromFileStore(files: KnowledgeFileStorageReference[]): Promise<void> {
		// Ensure the byte stores are accessible
		await this.registerByteStores();

		await this.fileStore.delete(files);
	}

	/**
	 * Lets the file store delete content in S3 or Azure, when n8n uses them.
	 * A second registration replaces the first, so each delete can call it.
	 */
	private async registerByteStores(): Promise<void> {
		await registerKnowledgeByteStores({
			executionDataJsonStore: this.executionDataJsonStore,
			knowledgeFileStore: this.fileStore,
		});
	}
}
