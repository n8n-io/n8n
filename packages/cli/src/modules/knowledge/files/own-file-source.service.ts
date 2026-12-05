import {
	TransactionRunner,
	type ExecutionDataStorageLocation,
	type OperationContext,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { ConflictError, UnexpectedError } from '@n8n/errors';

import { randomSlugSuffix, slugFromName, slugWithSuffix } from '../collections/collection-slug';
import type { KnowledgeFile } from '../entities';
import { KnowledgeAvailabilityService } from '../knowledge-availability.service';
import { KnowledgeCollectionRepository } from '../repositories/knowledge-collection.repository';
import { KnowledgeCollectionFileRepository } from '../repositories/knowledge-collection-file.repository';
import {
	KnowledgeFileRepository,
	type KnowledgeFileTotals,
} from '../repositories/knowledge-file.repository';
import {
	separateDatabaseContent,
	type KnowledgeFileOwner,
	type KnowledgeFileStorageReference,
} from './knowledge-file-store';

/** The private collection of an agent is named after its agent id, so a rename of the agent changes nothing. */
export function privateCollectionName(agentId: string): string {
	return `agent-${agentId}`;
}

/** The base slug and then suffixed slugs, one for each attempt. */
const MAX_SLUG_ATTEMPTS = 5;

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

/** The row of a stored upload. The bytes are already in the file store. */
export type NewAgentOwnFile = Pick<
	AgentOwnFile,
	'id' | 'fileName' | 'mimeType' | 'fileSizeBytes' | 'storedAt' | 'storageKey'
>;

/**
 * What the first upload needs to create the private collection of the agent:
 * its home project, the personal project of the service account of the agent,
 * and the agent name that its slug comes from.
 */
export interface PrivateCollectionHome {
	personalProjectId: string;
	agentName: string;
}

/**
 * The own files of one agent, in one table. Resolve it once per request with
 * `KnowledgeOwnFileSourceService.forAgent`, so a read and the write that
 * follows it hit the same table even if the collections flag flips in between.
 */
export interface AgentOwnFileSource {
	/** In upload order. */
	list(ctx?: OperationContext): Promise<AgentOwnFile[]>;
	hasFiles(ctx?: OperationContext): Promise<boolean>;
	findById(fileId: string, ctx?: OperationContext): Promise<AgentOwnFile | null>;
	/**
	 * Where the bytes of the next uploads go. With collections on, the first
	 * upload creates the private collection here, so run it inside the fence of
	 * the consumer, before the bytes are written.
	 */
	prepareUpload(home: PrivateCollectionHome, ctx: OperationContext): Promise<KnowledgeFileOwner>;
	/** The row of a stored upload. `prepareUpload` must have run in this request. */
	insertFile(file: NewAgentOwnFile, ctx: OperationContext): Promise<AgentOwnFile>;
	/** Deletes the row only. The caller deletes the stored content. */
	deleteById(fileId: string, ctx?: OperationContext): Promise<void>;
	/** Zeros for an agent without files. */
	getTotals(ctx?: OperationContext): Promise<KnowledgeFileTotals>;
}

/**
 * The one place that reads and writes an agent's own files: the rows of
 * `agent_files` with collections off, the files of the private collection of
 * the agent with collections on. The flag selects one source and the two are
 * never combined, so a file uploaded under one flag state is not visible under
 * the other until the Phase 4 migration copies the `agent_files` rows. Only
 * `deleteAll` covers both, so an agent delete leaves no content behind.
 */
@Service()
export class KnowledgeOwnFileSourceService {
	constructor(
		private readonly availabilityService: KnowledgeAvailabilityService,
		private readonly agentFileRepository: KnowledgeFileRepository,
		private readonly collectionFileRepository: KnowledgeCollectionFileRepository,
		private readonly collectionRepository: KnowledgeCollectionRepository,
		private readonly transactions: TransactionRunner,
	) {}

	/** Reads the flag once; every call on the source uses the same table. */
	async forAgent(agentId: string): Promise<AgentOwnFileSource> {
		if (await this.readsPrivateCollection()) {
			return new PrivateCollectionFileSource(
				agentId,
				this.collectionFileRepository,
				this.collectionRepository,
			);
		}

		return new AgentFileSource(agentId, this.agentFileRepository);
	}

	/**
	 * Deletes every own file of the agent in both tables, whatever the flag says,
	 * because a file uploaded under the other flag state still has content. One
	 * transaction holds both, so a failure keeps every row and its reference. The
	 * private collection goes in the shape of a collection delete: the lock, the
	 * read of the storage references and the delete of the `binary_data` content
	 * with the collection row, which the cascade follows. Returns the references
	 * of the content in a byte store, which the caller deletes after the commit.
	 */
	async deleteAll(agentId: string): Promise<KnowledgeFileStorageReference[]> {
		return await this.transactions.run({}, async (ctx) => {
			const agentFiles = await this.agentFileRepository.findByAgentId(agentId, ctx);
			await this.agentFileRepository.deleteByAgentId(agentId, ctx);
			const references = agentFiles.map(({ storedAt, storageKey }) => ({ storedAt, storageKey }));

			if (!(await this.collectionRepository.lockPrivateByAgentId(agentId, ctx))) {
				return references;
			}

			const files = await this.collectionFileRepository.findStorageReferencesByAgentId(
				agentId,
				ctx,
			);
			const { databaseKeys, filesStoredOutsideDatabase } = separateDatabaseContent(files);
			await this.collectionFileRepository.deleteDatabaseContent(databaseKeys, ctx);
			await this.collectionRepository.deletePrivateByAgentId(agentId, ctx);

			return [...references, ...filesStoredOutsideDatabase];
		});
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

class AgentFileSource implements AgentOwnFileSource {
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

	async prepareUpload(): Promise<KnowledgeFileOwner> {
		return { agentId: this.agentId };
	}

	async insertFile(file: NewAgentOwnFile, ctx: OperationContext): Promise<AgentOwnFile> {
		return await this.repository.saveUploadedFile({ ...file, agentId: this.agentId }, ctx);
	}

	async deleteById(fileId: string, ctx: OperationContext = {}): Promise<void> {
		await this.repository.deleteByIdAndAgentId(fileId, this.agentId, ctx);
	}

	async getTotals(ctx: OperationContext = {}): Promise<KnowledgeFileTotals> {
		const totals = await this.repository.getKnowledgeTotalsByAgentIds([this.agentId], ctx);
		return totals.get(this.agentId) ?? NO_FILES;
	}
}

class PrivateCollectionFileSource implements AgentOwnFileSource {
	private collectionId: string | null = null;

	constructor(
		private readonly agentId: string,
		private readonly repository: KnowledgeCollectionFileRepository,
		private readonly collectionRepository: KnowledgeCollectionRepository,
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

	async prepareUpload(
		home: PrivateCollectionHome,
		ctx: OperationContext,
	): Promise<KnowledgeFileOwner> {
		const existing = await this.collectionRepository.findPrivateByAgentId(this.agentId, ctx);
		this.collectionId = existing ? existing.id : await this.createCollection(home, ctx);
		return { collectionId: this.collectionId };
	}

	async insertFile(file: NewAgentOwnFile, ctx: OperationContext): Promise<AgentOwnFile> {
		if (!this.collectionId) {
			throw new UnexpectedError('The private knowledge collection was not prepared for the upload');
		}

		const saved = await this.repository.saveUploadedFile(
			{
				id: file.id,
				knowledgeCollectionId: this.collectionId,
				name: file.fileName,
				storedAt: file.storedAt,
				storageKey: file.storageKey,
				mimeType: file.mimeType,
				fileSizeBytes: file.fileSizeBytes,
				createdById: null,
			},
			ctx,
		);

		return this.toAgentOwnFile(saved);
	}

	async deleteById(fileId: string, ctx: OperationContext = {}): Promise<void> {
		await this.repository.deleteByIdAndAgentId({ fileId, agentId: this.agentId }, ctx);
	}

	async getTotals(ctx: OperationContext = {}): Promise<KnowledgeFileTotals> {
		const totals = await this.repository.getTotalsByAgentIds([this.agentId], ctx);
		return totals.get(this.agentId) ?? NO_FILES;
	}

	/**
	 * Two first uploads can race here: the insert ignores the conflict on the
	 * agent and returns the collection of the winner. Only a taken slug is
	 * retried. A taken name is a shared collection with the name of the private
	 * one in the same project, and a new slug does not free it.
	 */
	private async createCollection(home: PrivateCollectionHome, ctx: OperationContext) {
		const name = privateCollectionName(this.agentId);
		const baseSlug = slugFromName(home.agentName);

		for (let attempt = 0; attempt < MAX_SLUG_ATTEMPTS; attempt++) {
			const slug = attempt === 0 ? baseSlug : slugWithSuffix(baseSlug, randomSlugSuffix());
			const result = await this.collectionRepository.insertPrivateIfMissing(
				{ name, slug, agentId: this.agentId, projectId: home.personalProjectId },
				ctx,
			);

			if (result.status === 'ok') {
				return result.collection.id;
			}
			if (result.status === 'name_taken') {
				// Only a global scope can create a shared collection there. An admin fixes it, so name what to remove.
				throw new ConflictError(
					`The agent cannot store its files: a knowledge collection named "${name}" already exists in the personal project of its service account. Delete or rename that collection, then upload again.`,
				);
			}
		}

		throw new UnexpectedError('Could not find a free slug for the private knowledge collection');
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
