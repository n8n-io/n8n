import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';

import type { KnowledgeConsumerScope } from '../knowledge-consumer-scope';
import { KnowledgeCollectionFileRepository } from '../repositories/knowledge-collection-file.repository';
import { KnowledgeCollectionRepository } from '../repositories/knowledge-collection.repository';
import { KnowledgeFileRepository } from '../repositories/knowledge-file.repository';
import type { KnowledgeFileReference } from '../retrieval/retrieval-schemas';
import { tryKnowledgeContentFileName } from './storage-naming';

/**
 * Reads the own files of an agent for retrieval. They are in the private
 * collection of the agent and, until a migration moves them, in `agent_files`.
 * It does not read the collections flag, which selects only where a new file goes.
 * It uses only repositories, so the sandbox mirror can inject it:
 * `KnowledgeOwnFilesService` refreshes the mirror after a write.
 */
@Service()
export class KnowledgeOwnFileReaderService {
	private readonly logger: Logger;

	constructor(
		private readonly collectionRepository: KnowledgeCollectionRepository,
		private readonly collectionFileRepository: KnowledgeCollectionFileRepository,
		private readonly fileRepository: KnowledgeFileRepository,
		logger: Logger,
	) {
		this.logger = logger.scoped('knowledge');
	}

	async has({ agentId }: KnowledgeConsumerScope): Promise<boolean> {
		if (await this.fileRepository.hasFilesForAgent(agentId, {})) {
			return true;
		}

		const collection = await this.collectionRepository.findPrivateByAgentId(agentId, {});
		if (!collection) {
			return false;
		}

		return await this.collectionFileRepository.existsByCollectionId(collection.id, {});
	}

	/**
	 * The files as the sandbox mirror reads them, all at the root of the mirror. The uploads
	 * refuse a name that the agent already has, but two uploads during a change of the
	 * collections flag can store the same name in both places. The mirror needs unique paths,
	 * so it then gets only the file of the private collection.
	 */
	async references({ agentId }: KnowledgeConsumerScope): Promise<KnowledgeFileReference[]> {
		const agentFiles = await this.fileRepository.findByAgentId(agentId, {});
		const references = this.toReferences(
			agentId,
			agentFiles.map((file) => ({ ...file, name: file.fileName })),
		);

		const collection = await this.collectionRepository.findPrivateByAgentId(agentId, {});
		if (!collection) {
			return references;
		}

		const files = await this.collectionFileRepository.findByCollectionId(collection.id, {});
		const collectionReferences = this.toReferences(agentId, files);
		const collectionPaths = new Set(collectionReferences.map(({ file }) => file));
		const uniqueReferences = references.filter(({ file, fileId }) => {
			if (!collectionPaths.has(file)) {
				return true;
			}

			this.logger.warn(
				'Skipped an agent knowledge file whose name is also in the private collection',
				{ agentId, fileId },
			);
			return false;
		});
		return [...uniqueReferences, ...collectionReferences];
	}

	/** Skips a file whose name cannot be a file name, with a warning. */
	private toReferences(
		agentId: string,
		files: (Pick<
			KnowledgeFileReference,
			'storedAt' | 'storageKey' | 'mimeType' | 'fileSizeBytes'
		> & {
			id: string;
			name: string;
			createdAt: Date;
		})[],
	): KnowledgeFileReference[] {
		return files.flatMap((file) => {
			const name = tryKnowledgeContentFileName(file.name);
			if (name === undefined) {
				this.logger.warn('Skipped an agent knowledge file whose name cannot be a file name', {
					agentId,
					fileId: file.id,
				});
				return [];
			}

			return [
				{
					file: name,
					fileId: file.id,
					storedAt: file.storedAt,
					storageKey: file.storageKey,
					displayName: file.name,
					mimeType: file.mimeType,
					fileSizeBytes: file.fileSizeBytes,
					createdAt: file.createdAt.toISOString(),
				},
			];
		});
	}
}
