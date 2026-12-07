import { Service } from '@n8n/di';

import type { KnowledgeCollection, KnowledgeFile } from '../entities';
import { KnowledgeFileStore } from '../files/knowledge-file-store';
import { tryKnowledgeContentFileName } from '../files/storage-naming';
import { KnowledgeAvailabilityService } from '../knowledge-availability.service';
import { KnowledgeCollectionFileRepository } from '../repositories/knowledge-collection-file.repository';
import { KnowledgeCollectionRepository } from '../repositories/knowledge-collection.repository';

/**
 * Whether a consumer of a project can read a collection. `moved`: the collection exists, but it
 * is not a shared collection of this project. `deleted`: it does not exist, or collections are off.
 */
export type KnowledgeCollectionReadCheck =
	| { available: true; name: string; description: string | null }
	| { available: false; reason: 'deleted' | 'moved' };

/** One file of a collection, as a consumer outside the sandbox lists it. */
export interface KnowledgeCollectionReadableFile {
	fileId: string;
	collectionId: string;
	/** The name that the user uploaded, for example `guide.pdf`. */
	name: string;
	/** The MIME type of the upload. */
	mimeType: string;
	/** The MIME type of the stored content. A PDF is stored as its text. */
	contentMimeType: string;
	fileSizeBytes: number;
}

/** The content of one file. Every stored file is UTF-8 text. */
export interface KnowledgeCollectionFileContent extends KnowledgeCollectionReadableFile {
	text: string;
}

/**
 * Read access to shared collections for consumers outside the agent sandbox, such as custom MCP
 * servers. A consumer of a project reads only the shared collections that this project owns. The
 * service checks no user: the consumer decides who reads. Every call reads the database, so a
 * change to a collection reaches the next read.
 */
@Service()
export class KnowledgeCollectionReaderService {
	constructor(
		private readonly availabilityService: KnowledgeAvailabilityService,
		private readonly collectionRepository: KnowledgeCollectionRepository,
		private readonly fileRepository: KnowledgeCollectionFileRepository,
		private readonly fileStore: KnowledgeFileStore,
	) {}

	async isAvailable(): Promise<boolean> {
		return await this.availabilityService.isCollectionsEnabled();
	}

	/** One entry for each given id. With collections off, every collection is `deleted`. */
	async check(
		projectId: string,
		collectionIds: string[],
	): Promise<Map<string, KnowledgeCollectionReadCheck>> {
		const result = new Map<string, KnowledgeCollectionReadCheck>(
			collectionIds.map((id) => [id, { available: false, reason: 'deleted' }]),
		);
		if (collectionIds.length === 0 || !(await this.isAvailable())) return result;

		const found = await this.collectionRepository.findByIds(collectionIds, {});
		for (const collection of found) {
			result.set(
				collection.id,
				isReadableBy(collection, projectId)
					? { available: true, name: collection.name, description: collection.description }
					: { available: false, reason: 'moved' },
			);
		}
		return result;
	}

	/** The files of the readable collections, in the order of `collectionIds`, then upload order. */
	async listFiles(
		projectId: string,
		collectionIds: string[],
	): Promise<KnowledgeCollectionReadableFile[]> {
		const readable = await this.readableIds(projectId, collectionIds);
		if (readable.length === 0) return [];
		const files = await this.fileRepository.findByCollectionIds(readable, {});
		const order = new Map(readable.map((id, index) => [id, index]));
		return files
			.sort(
				(a, b) =>
					(order.get(a.knowledgeCollectionId) ?? 0) - (order.get(b.knowledgeCollectionId) ?? 0),
			)
			.map(toReadableFile);
	}

	/** `null` when the file is not in one of the readable collections, or its content is gone. */
	async readFile(
		projectId: string,
		collectionIds: string[],
		ref: { collectionId: string; fileId: string },
	): Promise<KnowledgeCollectionFileContent | null> {
		if (!collectionIds.includes(ref.collectionId)) return null;
		const readable = await this.readableIds(projectId, [ref.collectionId]);
		if (readable.length === 0) return null;

		const file = await this.fileRepository.findByIdAndCollectionId(ref, {});
		if (!file) return null;
		const content = await this.fileStore.readAsBuffer(file);
		if (!content) return null;
		return { ...toReadableFile(file), text: content.toString('utf-8') };
	}

	private async readableIds(projectId: string, collectionIds: string[]): Promise<string[]> {
		const checks = await this.check(projectId, collectionIds);
		return collectionIds.filter((id) => checks.get(id)?.available);
	}
}

/** The rule of agents: a shared collection that the project owns. Share rows come later. */
function isReadableBy(collection: KnowledgeCollection, projectId: string): boolean {
	return collection.kind === 'shared' && collection.projectId === projectId;
}

function toReadableFile(file: KnowledgeFile): KnowledgeCollectionReadableFile {
	const storedName = tryKnowledgeContentFileName(file.name) ?? file.name;
	return {
		fileId: file.id,
		collectionId: file.knowledgeCollectionId,
		name: file.name,
		mimeType: file.mimeType,
		contentMimeType: storedName === file.name ? file.mimeType : 'text/plain',
		fileSizeBytes: file.fileSizeBytes,
	};
}
