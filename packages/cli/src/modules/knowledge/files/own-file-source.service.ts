import type { ExecutionDataStorageLocation, OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';

import type { KnowledgeFile } from '../entities';
import { KnowledgeAvailabilityService } from '../knowledge-availability.service';
import { KnowledgeCollectionFileRepository } from '../repositories/knowledge-collection-file.repository';
import {
	KnowledgeFileRepository,
	type KnowledgeFileTotals,
} from '../repositories/knowledge-file.repository';

/** A file of an agent's own knowledge, whether its row is in `agent_files` or in `knowledge_file`. */
export interface AgentOwnFile {
	id: string;
	agentId: string;
	fileName: string;
	mimeType: string;
	fileSizeBytes: number;
	storedAt: ExecutionDataStorageLocation;
	storageKey: string;
	createdAt: Date;
}

/**
 * The one place that reads an agent's own files: the rows of `agent_files` with
 * collections off, the files of the private collection of the agent with
 * collections on. The flag selects one source and the two are never combined,
 * so a file uploaded under one flag state is not visible under the other until
 * the Phase 4 migration copies the `agent_files` rows.
 */
@Service()
export class KnowledgeOwnFileSourceService {
	constructor(
		private readonly availabilityService: KnowledgeAvailabilityService,
		private readonly agentFileRepository: KnowledgeFileRepository,
		private readonly collectionFileRepository: KnowledgeCollectionFileRepository,
	) {}

	/** In upload order. */
	async list(agentId: string, ctx: OperationContext = {}): Promise<AgentOwnFile[]> {
		if (await this.readsPrivateCollection()) {
			const files = await this.collectionFileRepository.findByAgentId(agentId, ctx);
			return files.map((file) => toAgentOwnFile(file, agentId));
		}

		return await this.agentFileRepository.findByAgentId(agentId, ctx);
	}

	async hasFiles(agentId: string, ctx: OperationContext = {}): Promise<boolean> {
		if (await this.readsPrivateCollection()) {
			return await this.collectionFileRepository.hasFilesByAgentId(agentId, ctx);
		}

		return await this.agentFileRepository.hasFilesForAgent(agentId, ctx);
	}

	async findById(
		agentId: string,
		fileId: string,
		ctx: OperationContext = {},
	): Promise<AgentOwnFile | null> {
		if (await this.readsPrivateCollection()) {
			const file = await this.collectionFileRepository.findByIdAndAgentId({ fileId, agentId }, ctx);
			return file ? toAgentOwnFile(file, agentId) : null;
		}

		return await this.agentFileRepository.findByIdAndAgentId(fileId, agentId, ctx);
	}

	/** Deletes the row only. The caller deletes the stored content. */
	async deleteById(agentId: string, fileId: string, ctx: OperationContext = {}): Promise<void> {
		if (await this.readsPrivateCollection()) {
			await this.collectionFileRepository.deleteByIdAndAgentId({ fileId, agentId }, ctx);
			return;
		}

		await this.agentFileRepository.deleteByIdAndAgentId(fileId, agentId, ctx);
	}

	/** Zeros for an agent without files. */
	async getTotals(agentId: string, ctx: OperationContext = {}): Promise<KnowledgeFileTotals> {
		const totalsByAgentId = await this.getTotalsByAgentIds([agentId], ctx);
		return totalsByAgentId.get(agentId) ?? { fileCount: 0, totalBytes: 0 };
	}

	/** Agents without files are not in the map. */
	async getTotalsByAgentIds(
		agentIds: string[],
		ctx: OperationContext = {},
	): Promise<Map<string, KnowledgeFileTotals>> {
		if (await this.readsPrivateCollection()) {
			return await this.collectionFileRepository.getTotalsByAgentIds(agentIds, ctx);
		}

		return await this.agentFileRepository.getKnowledgeTotalsByAgentIds(agentIds, ctx);
	}

	private async readsPrivateCollection(): Promise<boolean> {
		return await this.availabilityService.isCollectionsEnabled();
	}
}

function toAgentOwnFile(file: KnowledgeFile, agentId: string): AgentOwnFile {
	return {
		id: file.id,
		agentId,
		fileName: file.name,
		mimeType: file.mimeType,
		fileSizeBytes: file.fileSizeBytes,
		storedAt: file.storedAt,
		storageKey: file.storageKey,
		createdAt: file.createdAt,
	};
}
