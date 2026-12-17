import { binaryToBuffer } from '@n8n/backend-network';
import {
	ByteStoreRegistry,
	SkippedEntryDeletionError,
	type ByteStore,
	type PreWriteBlobMetadata,
	type StorageLocation,
} from '@n8n/blob-storage';
import { BinaryDataRepository, type ExecutionDataStorageLocation } from '@n8n/db';
import { Service } from '@n8n/di';
import { ErrorReporter, FsByteStoreService, StorageConfig } from 'n8n-core';
import type { Readable } from 'node:stream';
import { v4 as uuid } from 'uuid';

/** Where a knowledge file's bytes live, as recorded on its `agent_files` or `knowledge_file` row. */
export type KnowledgeFileStorageReference = {
	storedAt: ExecutionDataStorageLocation;
	storageKey: string;
};

export type SeparatedDatabaseContent = {
	/** Keys of the `binary_data` rows that hold content in the database. */
	databaseKeys: string[];
	/** Files whose content is in a byte store: `fs`, `s3` or `az`. */
	filesStoredOutsideDatabase: KnowledgeFileStorageReference[];
};

/**
 * Separates the content that the database stores, which a transaction can delete
 * with the file rows, from the content in a byte store, which goes after the commit.
 */
export function separateDatabaseContent(
	files: KnowledgeFileStorageReference[],
): SeparatedDatabaseContent {
	return {
		databaseKeys: files.filter((file) => file.storedAt === 'db').map((file) => file.storageKey),
		filesStoredOutsideDatabase: files
			.filter((file) => file.storedAt !== 'db')
			.map(({ storedAt, storageKey }) => ({ storedAt, storageKey })),
	};
}

/** A new knowledge file and its owner: an agent, a collection or a custom MCP server, never two. */
type KnowledgeFileOwnerReference = { fileId: string } & (
	| { agentId: string; collectionId?: never; mcpServerId?: never }
	| { collectionId: string; agentId?: never; mcpServerId?: never }
	| { mcpServerId: string; agentId?: never; collectionId?: never }
);

/**
 * Marks a key written by the former BinaryDataService layout. On `fs` those
 * carry a companion `<key>.metadata` entry, which has to go with the content.
 */
const LEGACY_KEY_SEGMENT = '/binary_data/';

/**
 * Stores knowledge file bytes wherever the execution data storage mode
 * points: in `db` mode the bytes go into the `binary_data` table keyed by a
 * uuid, otherwise into a byte store keyed by a path. The `fs` byte store is
 * always available; `s3` and `az` require registration through `registerByteStore`.
 *
 * Keys are generated on write and persisted, so files written by the former
 * BinaryDataService layout keep resolving under their original key.
 */
@Service()
export class KnowledgeFileStore {
	private readonly byteStoreRegistry: ByteStoreRegistry;

	constructor(
		fsByteStore: FsByteStoreService,
		private readonly storageConfig: StorageConfig,
		private readonly binaryDataRepository: BinaryDataRepository,
		private readonly errorReporter: ErrorReporter,
	) {
		this.byteStoreRegistry = new ByteStoreRegistry({ fs: fsByteStore });
	}

	registerByteStore(loc: StorageLocation, store: ByteStore) {
		this.byteStoreRegistry.register(loc, store);
	}

	async write(
		ref: KnowledgeFileOwnerReference,
		body: Buffer | Readable,
		metadata: PreWriteBlobMetadata,
	): Promise<KnowledgeFileStorageReference> {
		const storedAt = this.storageConfig.modeTag;

		if (storedAt === 'db') {
			const buffer = await binaryToBuffer(body);
			const storageKey = uuid();
			await this.binaryDataRepository.insert({
				fileId: storageKey,
				sourceType: 'agent_file',
				sourceId: ref.fileId,
				data: buffer,
				mimeType: metadata.mimeType ?? null,
				fileName: metadata.fileName ?? null,
				fileSize: buffer.length,
			});
			return { storedAt, storageKey };
		}

		const storageKey = this.newKeyFor(ref);
		await this.byteStoreRegistry.get(storedAt).write(storageKey, body, metadata);
		return { storedAt, storageKey };
	}

	async readAsBuffer(file: KnowledgeFileStorageReference): Promise<Buffer | null> {
		if (file.storedAt === 'db') {
			return await this.binaryDataRepository.findContentByFileId(file.storageKey);
		}

		return await this.byteStoreRegistry.get(file.storedAt).read(file.storageKey);
	}

	/** Reads at most `maxBytes` from the start, so a large file never loads whole into memory. */
	async readHead(file: KnowledgeFileStorageReference, maxBytes: number): Promise<Buffer | null> {
		if (file.storedAt === 'db') {
			return await this.binaryDataRepository.findContentHeadByFileId(file.storageKey, maxBytes);
		}

		const stream = await this.byteStoreRegistry.get(file.storedAt).readStream(file.storageKey);
		if (!stream) return null;

		const chunks: Buffer[] = [];
		let length = 0;
		for await (const chunk of stream) {
			const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
			chunks.push(bytes);
			length += bytes.byteLength;
			// The break destroys the stream, which closes the file or aborts the S3 or Azure download.
			if (length >= maxBytes) break;
		}

		return Buffer.concat(chunks, length).subarray(0, maxBytes);
	}

	async delete(files: KnowledgeFileStorageReference[]): Promise<void> {
		if (files.length === 0) {
			return;
		}

		const groups = new Map<ExecutionDataStorageLocation, KnowledgeFileStorageReference[]>();
		for (const file of files) {
			const group = groups.get(file.storedAt) ?? [];
			group.push(file);
			groups.set(file.storedAt, group);
		}

		await Promise.all(
			[...groups].map(async ([loc, group]) => {
				if (loc === 'db') {
					await this.binaryDataRepository.deleteByFileIds(group.map((file) => file.storageKey));
					return;
				}

				const store = this.byteStoreRegistry.find(loc);
				if (!store) {
					this.errorReporter.error(new SkippedEntryDeletionError(loc, group.length));
					return;
				}

				await store.delete(this.keysToDelete(loc, group));
			}),
		);
	}

	private keysToDelete(loc: StorageLocation, files: KnowledgeFileStorageReference[]): string[] {
		// s3 and az keep metadata on the object itself, so only fs has a companion.
		if (loc !== 'fs') return files.map((file) => file.storageKey);

		return files.flatMap((file) =>
			file.storageKey.includes(LEGACY_KEY_SEGMENT)
				? [file.storageKey, `${file.storageKey}.metadata`]
				: [file.storageKey],
		);
	}

	private newKeyFor(ref: KnowledgeFileOwnerReference) {
		const ownerSegments =
			ref.agentId !== undefined
				? ['agents', encodeURIComponent(ref.agentId), 'knowledge-files']
				: ref.collectionId !== undefined
					? ['knowledge-collections', encodeURIComponent(ref.collectionId), 'files']
					: ['mcp-servers', encodeURIComponent(ref.mcpServerId), 'files'];

		return [...ownerSegments, encodeURIComponent(ref.fileId), 'content'].join('/');
	}
}
