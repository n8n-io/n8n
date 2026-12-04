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
 * The own files of one agent, in one table. Resolve it once per request with
 * `KnowledgeOwnFileSourceService.forAgent`, so a read and the delete that
 * follows it hit the same table even if the collections flag flips in between.
 */
export interface AgentOwnFileReader {
	/** In upload order. */
	list(ctx?: OperationContext): Promise<AgentOwnFile[]>;
	hasFiles(ctx?: OperationContext): Promise<boolean>;
	findById(fileId: string, ctx?: OperationContext): Promise<AgentOwnFile | null>;
	/** Deletes the row only. The caller deletes the stored content. */
	deleteById(fileId: string, ctx?: OperationContext): Promise<void>;
	/** Zeros for an agent without files. */
	getTotals(ctx?: OperationContext): Promise<KnowledgeFileTotals>;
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

	/** Reads the flag once; every call on the reader uses the same table. */
	async forAgent(agentId: string): Promise<AgentOwnFileReader> {
		if (await this.readsPrivateCollection()) {
			return new PrivateCollectionFileReader(agentId, this.collectionFileRepository);
		}

		return new AgentFileReader(agentId, this.agentFileRepository);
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

const NO_FILES: KnowledgeFileTotals = { fileCount: 0, totalBytes: 0 };

class AgentFileReader implements AgentOwnFileReader {
	constructor(
		private readonly agentId: string,
		private readonly repository: KnowledgeFileRepository,
	) {}

	async list(ctx: OperationContext = {}): Promise<AgentOwnFile[]> {
		return await this.repository.findByAgentId(this.agentId, ctx);
	}

	async hasFiles(ctx: OperationContext = {}): Promise<boolean> {
		return await this.repository.hasFilesForAgent(this.agentId, ctx);
	}

	async findById(fileId: string, ctx: OperationContext = {}): Promise<AgentOwnFile | null> {
		return await this.repository.findByIdAndAgentId(fileId, this.agentId, ctx);
	}

	async deleteById(fileId: string, ctx: OperationContext = {}): Promise<void> {
		await this.repository.deleteByIdAndAgentId(fileId, this.agentId, ctx);
	}

	async getTotals(ctx: OperationContext = {}): Promise<KnowledgeFileTotals> {
		const totals = await this.repository.getKnowledgeTotalsByAgentIds([this.agentId], ctx);
		return totals.get(this.agentId) ?? NO_FILES;
	}
}

class PrivateCollectionFileReader implements AgentOwnFileReader {
	constructor(
		private readonly agentId: string,
		private readonly repository: KnowledgeCollectionFileRepository,
	) {}

	async list(ctx: OperationContext = {}): Promise<AgentOwnFile[]> {
		const files = await this.repository.findByAgentId(this.agentId, ctx);
		return files.map((file) => this.toAgentOwnFile(file));
	}

	async hasFiles(ctx: OperationContext = {}): Promise<boolean> {
		return await this.repository.hasFilesByAgentId(this.agentId, ctx);
	}

	async findById(fileId: string, ctx: OperationContext = {}): Promise<AgentOwnFile | null> {
		const file = await this.repository.findByIdAndAgentId({ fileId, agentId: this.agentId }, ctx);
		return file ? this.toAgentOwnFile(file) : null;
	}

	async deleteById(fileId: string, ctx: OperationContext = {}): Promise<void> {
		await this.repository.deleteByIdAndAgentId({ fileId, agentId: this.agentId }, ctx);
	}

	async getTotals(ctx: OperationContext = {}): Promise<KnowledgeFileTotals> {
		const totals = await this.repository.getTotalsByAgentIds([this.agentId], ctx);
		return totals.get(this.agentId) ?? NO_FILES;
	}

	private toAgentOwnFile(file: KnowledgeFile): AgentOwnFile {
		return {
			id: file.id,
			agentId: this.agentId,
			fileName: file.name,
			mimeType: file.mimeType,
			fileSizeBytes: file.fileSizeBytes,
			storedAt: file.storedAt,
			storageKey: file.storageKey,
			createdAt: file.createdAt,
		};
	}
}
