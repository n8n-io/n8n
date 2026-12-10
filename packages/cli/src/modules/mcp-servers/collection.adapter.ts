import {
	CollectionPort,
	type CollectionCheck,
	type CollectionFile,
	type CollectionListItem,
} from '@n8n/backend-module-mcp-servers';
import { ModuleRegistry } from '@n8n/backend-common';
import type { User } from '@n8n/db';
import { Container, Service } from '@n8n/di';
import { ForbiddenError, NotFoundError } from '@n8n/errors';

import type { KnowledgeCollectionReadableFile } from '@/modules/knowledge/collections/knowledge-collection-reader.service';

/**
 * The knowledge collections of custom MCP servers. A server serves the shared collections of its
 * project. Every person who connects reads them, because the server runs as the project.
 *
 * The knowledge module can be off (`N8N_DISABLED_MODULES=knowledge`). Then its entities are not
 * registered, so this adapter loads its services lazily and answers as if no collection exists.
 */
@Service()
export class CollectionAdapter extends CollectionPort {
	constructor(private readonly moduleRegistry: ModuleRegistry) {
		super();
	}

	private async reader() {
		if (!this.moduleRegistry.isActive('knowledge')) return null;
		const { KnowledgeCollectionReaderService } = await import(
			'@/modules/knowledge/collections/knowledge-collection-reader.service.js'
		);
		return Container.get(KnowledgeCollectionReaderService);
	}

	async isAvailable(): Promise<boolean> {
		return (await (await this.reader())?.isAvailable()) ?? false;
	}

	async check(projectId: string, collectionIds: string[]): Promise<Map<string, CollectionCheck>> {
		const reader = await this.reader();
		if (!reader) {
			return new Map(collectionIds.map((id) => [id, { available: false, reason: 'deleted' }]));
		}
		return await reader.check(projectId, collectionIds);
	}

	async search(user: User, projectId: string): Promise<CollectionListItem[]> {
		if (!(await this.isAvailable())) return [];
		const { KnowledgeCollectionCatalogService } = await import(
			'@/modules/knowledge/collections/knowledge-collection-catalog.service.js'
		);
		// `listForAgent` lists the shared collections of the project behind `agent:read`. No agent
		// uses a collection with an empty id, so `usedByAgent` is always false here.
		// A user without `agent:read` on the project sees no collection. Other errors reach the caller.
		const collections = await Container.get(KnowledgeCollectionCatalogService)
			.listForAgent(user, projectId, '')
			.catch((error: unknown) => {
				if (error instanceof ForbiddenError || error instanceof NotFoundError) return [];
				throw error;
			});
		return collections.map(({ id, name, description, fileCount }) => ({
			collectionId: id,
			name,
			description: description || null,
			fileCount,
		}));
	}

	async listFiles(projectId: string, collectionIds: string[]): Promise<CollectionFile[]> {
		const reader = await this.reader();
		if (!reader) return [];
		return (await reader.listFiles(projectId, collectionIds)).map(toCollectionFile);
	}

	async readFile(
		projectId: string,
		collectionIds: string[],
		ref: { collectionId: string; fileId: string },
	): Promise<(CollectionFile & { text: string }) | null> {
		const reader = await this.reader();
		if (!reader) return null;
		const file = await reader.readFile(projectId, collectionIds, ref);
		return file ? { ...toCollectionFile(file), text: file.text } : null;
	}
}

function toCollectionFile(file: KnowledgeCollectionReadableFile): CollectionFile {
	return {
		fileId: file.fileId,
		collectionId: file.collectionId,
		name: file.name,
		mimeType: file.contentMimeType,
		fileSizeBytes: file.fileSizeBytes,
	};
}
