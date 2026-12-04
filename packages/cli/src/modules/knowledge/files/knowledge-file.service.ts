import type { AgentFileDto } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { GlobalConfig } from '@n8n/config';
import { isUniqueConstraintError, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError } from '@n8n/errors';
import { generateNanoId } from '@n8n/utils/generate-nano-id';
import { formatMbOrGb } from '@n8n/utils/number/bytes';
import { InstanceSettings } from 'n8n-core';
import { createReadStream } from 'node:fs';
import { unlink } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';

import { KnowledgeConfig } from '../knowledge.config';
import type { KnowledgeConsumerScope } from '../knowledge-consumer-scope';
import { KnowledgeSandboxProviderProxy } from '../knowledge-sandbox-provider-proxy';
import { createKnowledgeTelemetryHmac } from '../telemetry/helpers';
import { KnowledgeCollectionSourceService } from '../retrieval/collection-source.service';
import { KnowledgeMirrorService } from '../retrieval/mirror.service';
import {
	KnowledgeFileStore,
	type KnowledgeFileOwner,
	type KnowledgeFileStorageReference,
} from './knowledge-file-store';
import {
	KnowledgeUploadError,
	type KnowledgeUploadFailureReason,
	knowledgeFileTypeError,
} from './knowledge-upload.error';
import { hasAllowedKnowledgeFileExtension } from './knowledge-upload.middleware';
import {
	KnowledgeOwnFileSourceService,
	type AgentOwnFile,
	type AgentOwnFileSource,
	type PrivateCollectionHome,
} from './own-file-source.service';
import { extractPdfText } from './pdf-text';
import { toKnowledgeContentFileName, toAgentFileDto } from './storage-naming';

const MAX_FILE_METADATA_LENGTH = 255;

export interface KnowledgeFileUploadResult {
	file: AgentFileDto;
	contentHash?: string;
}

/** A text document a caller hands over directly, instead of a multer upload. */
export interface KnowledgeTextFile {
	fileName: string;
	content: string;
}

/** The name and type of a file to store, as the metadata checks read them. */
type KnowledgeUploadMetadata = Pick<Express.Multer.File, 'originalname' | 'mimetype'>;

/** A file to store, whether multer wrote it to disk or a caller passed its text. */
interface KnowledgeUpload extends KnowledgeUploadMetadata {
	size: number;
	/** The original bytes, read once for the telemetry hash. */
	readOriginal: () => AsyncIterable<Buffer> | Iterable<Buffer>;
	/** The bytes to store. */
	readContent: () => Promise<Buffer | Readable>;
}

const TEXT_MIME_TYPES: Record<string, string> = {
	'.md': 'text/markdown',
	'.markdown': 'text/markdown',
	'.csv': 'text/csv',
};

function toTextUpload({ fileName, content }: KnowledgeTextFile): KnowledgeUpload {
	const bytes = Buffer.from(content, 'utf-8');
	return {
		originalname: fileName,
		mimetype: TEXT_MIME_TYPES[path.extname(fileName).toLowerCase()] ?? 'text/plain',
		size: bytes.byteLength,
		readOriginal: () => [bytes],
		readContent: async () => bytes,
	};
}

/**
 * The fence that the consumer puts around its knowledge writes: the agents
 * module holds its project-deletion locks for the duration of the write. The
 * fence rejects when the consumer no longer accepts writes. The context it
 * hands over carries its transaction and reaches the repository.
 *
 * An upload creates the private collection of the agent, if needed, and
 * inserts each file row through the fence. An upload and a delete also run an
 * empty write through it before and after the background refresh of the
 * sandbox mirror.
 */
export type KnowledgeWriteRunner = <T>(write: (ctx: OperationContext) => Promise<T>) => Promise<T>;

/** What a write to the own files of an agent gets from the consumer. */
export interface KnowledgeOwnFileWrite {
	writeFence: KnowledgeWriteRunner;
	home: PrivateCollectionHome;
}

/**
 * Upload, listing and deletion of the knowledge files of one consumer scope.
 * An upload or a delete also refreshes the sandbox mirror of the scope, and
 * the delete of the last file removes the sandbox, unless the scope still has
 * a file to search in a collection. The caller owns the availability and
 * ownership checks.
 */
@Service()
export class KnowledgeFileService {
	private readonly logger: Logger;

	constructor(
		private readonly ownFileSource: KnowledgeOwnFileSourceService,
		private readonly fileStore: KnowledgeFileStore,
		private readonly mirrorService: KnowledgeMirrorService,
		private readonly sandboxProviderProxy: KnowledgeSandboxProviderProxy,
		private readonly collectionSourceService: KnowledgeCollectionSourceService,
		private readonly instanceSettings: InstanceSettings,
		private readonly globalConfig: GlobalConfig,
		private readonly config: KnowledgeConfig,
		logger: Logger,
	) {
		this.logger = logger.scoped('knowledge');
	}

	/** Removes the multer temp files it was given, also when the upload is rejected. */
	async uploadFiles(
		scope: KnowledgeConsumerScope,
		files: Express.Multer.File[],
		write: KnowledgeOwnFileWrite,
	): Promise<KnowledgeFileUploadResult[]> {
		try {
			const uploads = files.map((file) => this.toMulterUpload(file));
			return await this.storeUploads(scope, uploads, write);
		} finally {
			await this.cleanupUploadTempFiles(files);
		}
	}

	/**
	 * Stores text documents through the same checks, storage and mirror refresh
	 * as an upload. For callers without a multer request, such as the eval
	 * restore. Rejects a `.pdf` name: a PDF is a binary file, and these
	 * callers pass plain text only.
	 */
	async uploadTextFiles(
		scope: KnowledgeConsumerScope,
		files: KnowledgeTextFile[],
		write: KnowledgeOwnFileWrite,
	): Promise<KnowledgeFileUploadResult[]> {
		const uploads = files.map(toTextUpload);
		this.validateTextUploads(uploads);
		return await this.storeUploads(scope, uploads, write);
	}

	private async storeUploads(
		scope: KnowledgeConsumerScope,
		uploads: KnowledgeUpload[],
		{ writeFence, home }: KnowledgeOwnFileWrite,
	): Promise<KnowledgeFileUploadResult[]> {
		this.validateUploadMetadata(uploads);
		const own = await this.ownFileSource.forAgent(scope.agentId);
		await this.validateUploadBatch(own, uploads);

		// Before the bytes: their storage key names the owner. The fence does not
		// stay open for the byte writes, so a failed upload can leave an empty
		// private collection, which the next upload reuses.
		const owner = await writeFence(async (ctx) => await own.prepareUpload(home, ctx));

		const uploadedFiles: AgentOwnFile[] = [];
		const results: KnowledgeFileUploadResult[] = [];
		try {
			for (const upload of uploads) {
				const contentHash = await this.hashUploadForTelemetry(upload);
				const storedFile = await this.storeFile(own, owner, upload, writeFence);
				uploadedFiles.push(storedFile);
				results.push({ file: toAgentFileDto(storedFile), contentHash });
			}
		} catch (error) {
			await this.cleanupFailedUploadBatch(own, uploadedFiles);
			throw error;
		}

		this.scheduleMirrorSync(scope, writeFence);

		return results;
	}

	private toMulterUpload(file: Express.Multer.File): KnowledgeUpload {
		return {
			originalname: file.originalname,
			mimetype: file.mimetype,
			size: file.size,
			readOriginal: () => createReadStream(file.path),
			readContent: async () => await this.prepareUploadContent(file),
		};
	}

	/** Checks the size of text uploads here. Multer checks the size of file
	 *  uploads, but text uploads do not go through multer. */
	private validateTextUploads(uploads: KnowledgeUpload[]) {
		for (const upload of uploads) {
			if (path.extname(upload.originalname).toLowerCase() === '.pdf') {
				throw knowledgeFileTypeError();
			}
			if (upload.size > this.config.maxFileSizeBytes) {
				throw new KnowledgeUploadError(
					`"${upload.originalname}" is larger than ${this.config.maxFileSizeMb} MB`,
					'file_size',
				);
			}
		}
	}

	async listFiles(scope: KnowledgeConsumerScope): Promise<AgentFileDto[]> {
		const own = await this.ownFileSource.forAgent(scope.agentId);
		const files = await own.list();
		return files.map((file) => toAgentFileDto(file));
	}

	/**
	 * Returns false when the scope has no file with this id, so nothing was deleted.
	 * The fence guards only the mirror refresh that follows. The row delete does not run through it.
	 */
	async deleteFile(
		scope: KnowledgeConsumerScope,
		fileId: string,
		writeFence: KnowledgeWriteRunner,
	): Promise<boolean> {
		const own = await this.ownFileSource.forAgent(scope.agentId);
		const file = await own.findById(fileId);
		if (!file) {
			return false;
		}

		await own.deleteById(fileId);
		await this.fileStore
			.delete([{ storedAt: file.storedAt, storageKey: file.storageKey }])
			.catch((error) => {
				this.logger.warn('Failed to delete knowledge file blob', {
					agentId: scope.agentId,
					fileId: file.id,
					error: error instanceof Error ? error.message : error,
				});
			});

		// A collection without files keeps the tools, but no tool call needs a sandbox then.
		const hasFilesToMirror =
			(await own.hasFiles()) ||
			(await this.collectionSourceService.hasSearchableCollectionFile(scope));
		if (hasFilesToMirror) {
			this.scheduleMirrorSync(scope, writeFence);
		} else {
			await this.sandboxProviderProxy.destroy(scope);
		}

		return true;
	}

	/** Deletes every file of the scope and its stored bytes. */
	async deleteAll(scope: KnowledgeConsumerScope): Promise<void> {
		const own = await this.ownFileSource.forAgent(scope.agentId);
		const files = await own.deleteAll();
		if (files.length > 0) {
			await this.fileStore.delete(files).catch((error) => {
				this.logger.warn('Failed to delete knowledge file blobs', {
					agentId: scope.agentId,
					error: error instanceof Error ? error.message : error,
				});
			});
		}
	}

	private scheduleMirrorSync(
		scope: KnowledgeConsumerScope,
		writeFence: KnowledgeWriteRunner,
	): void {
		// An empty write through the fence rejects when the consumer no longer accepts writes.
		this.mirrorService.syncMirrorInBackground(scope, async () => await writeFence(async () => {}));
	}

	private async hashUploadForTelemetry(upload: KnowledgeUpload): Promise<string | undefined> {
		// The hash exists only for telemetry, so skip the extra read when telemetry is off.
		if (!this.globalConfig.diagnostics.enabled) {
			return undefined;
		}

		try {
			const hash = createKnowledgeTelemetryHmac(this.instanceSettings.hmacSignatureSecret);
			for await (const chunk of upload.readOriginal()) {
				hash.update(chunk);
			}

			return hash.digest('hex');
		} catch {
			// A telemetry read must not reject an otherwise valid upload.
			this.logger.warn('Could not hash an agent knowledge upload for telemetry');
			return undefined;
		}
	}

	/** Stores the file's bytes via KnowledgeFileStore, then reserves its DB row. */
	private async storeFile(
		own: AgentOwnFileSource,
		owner: KnowledgeFileOwner,
		file: KnowledgeUpload,
		writeFence: KnowledgeWriteRunner,
	): Promise<AgentOwnFile> {
		const fileId = generateNanoId();
		const contentFileName = toKnowledgeContentFileName(file.originalname);
		const content = await file.readContent();

		const storageReference = await this.fileStore.write({ ...owner, fileId }, content, {
			fileName: contentFileName,
			mimeType: file.mimetype,
		});

		try {
			return await writeFence(
				async (ctx) => await this.saveFileRow(own, fileId, file, storageReference, ctx),
			);
		} catch (error) {
			await this.fileStore.delete([storageReference]).catch(() => {});
			if (isUniqueConstraintError(error)) {
				throw this.duplicateFileNameError(file.originalname);
			}
			throw error;
		}
	}

	private async saveFileRow(
		own: AgentOwnFileSource,
		fileId: string,
		file: KnowledgeUpload,
		storageReference: KnowledgeFileStorageReference,
		ctx: OperationContext,
	): Promise<AgentOwnFile> {
		return await own.insertFile(
			{
				id: fileId,
				storedAt: storageReference.storedAt,
				storageKey: storageReference.storageKey,
				fileName: file.originalname,
				mimeType: file.mimetype,
				fileSizeBytes: file.size,
			},
			ctx,
		);
	}

	/** The bytes to store for an upload. A PDF is stored as its extracted text. */
	async prepareUploadContent(file: Express.Multer.File): Promise<Buffer | Readable> {
		if (!file.path) {
			throw new BadRequestError('Uploaded file path is missing');
		}

		const extension = path.extname(file.originalname).toLowerCase();
		if (extension === '.pdf') {
			const extractedText = Buffer.from(await extractPdfText(file.path), 'utf-8');
			// Extracted text can be larger than the compressed PDF, and the sandbox rejects files above the limit.
			if (extractedText.byteLength > this.config.maxFileSizeBytes) {
				throw new KnowledgeUploadError(
					`The text in "${file.originalname}" is larger than ${this.config.maxFileSizeMb} MB`,
					'file_size',
				);
			}
			return extractedText;
		}

		return createReadStream(file.path);
	}

	private async cleanupFailedUploadBatch(
		own: AgentOwnFileSource,
		files: AgentOwnFile[],
	): Promise<void> {
		for (const file of files) {
			await this.fileStore
				.delete([{ storedAt: file.storedAt, storageKey: file.storageKey }])
				.catch(() => {});
			await own.deleteById(file.id).catch(() => {});
		}
	}

	/**
	 * The middleware checks the extension too, but the mirror relies on it (a
	 * file name holds a `.`, a collection directory never does), so a caller
	 * that skips multer must not get past it either.
	 */
	validateUploadMetadata(files: KnowledgeUploadMetadata[]) {
		for (const file of files) {
			this.validateMetadataLength('File name', file.originalname, 'invalid_file_name');
			// No reason fits a MIME type that is too long, so the failure event reports `unknown`.
			this.validateMetadataLength('MIME type', file.mimetype);
			toKnowledgeContentFileName(file.originalname);
			if (!hasAllowedKnowledgeFileExtension(file)) {
				throw knowledgeFileTypeError();
			}
		}
	}

	private async validateUploadBatch(
		own: AgentOwnFileSource,
		files: Array<Pick<KnowledgeUpload, 'originalname' | 'size'>>,
	) {
		const existingFiles = await own.list();
		const existingTotalSizeBytes = existingFiles.reduce(
			(total, file) => total + file.fileSizeBytes,
			0,
		);
		const uploadTotalSizeBytes = files.reduce((total, file) => total + file.size, 0);
		if (existingTotalSizeBytes + uploadTotalSizeBytes > this.config.maxTotalSizeBytes) {
			throw new KnowledgeUploadError(
				`Knowledge base limit reached. The total size can't be larger than ${formatMbOrGb(this.config.maxTotalSizeBytes)}.`,
				'total_limit',
			);
		}

		const existingFileNames = new Set(existingFiles.map((file) => file.fileName));
		const existingContentFileNames = new Set(
			existingFiles.map((file) => toKnowledgeContentFileName(file.fileName)),
		);

		const batchFileNames = new Set<string>();
		const batchContentFileNames = new Set<string>();

		for (const file of files) {
			if (batchFileNames.has(file.originalname)) {
				throw this.duplicateFileNameError(file.originalname);
			}
			batchFileNames.add(file.originalname);

			if (existingFileNames.has(file.originalname)) {
				throw this.duplicateFileNameError(file.originalname);
			}

			const contentFileName = toKnowledgeContentFileName(file.originalname);
			if (batchContentFileNames.has(contentFileName)) {
				throw this.duplicateFileNameError(file.originalname);
			}
			batchContentFileNames.add(contentFileName);

			if (existingContentFileNames.has(contentFileName)) {
				throw this.duplicateFileNameError(file.originalname);
			}
		}
	}

	private duplicateFileNameError(fileName: string): KnowledgeUploadError {
		return new KnowledgeUploadError(
			`A knowledge file named "${fileName}" already exists for this agent`,
			'duplicate_name',
		);
	}

	private validateMetadataLength(
		label: string,
		value: string,
		reason?: KnowledgeUploadFailureReason,
	) {
		if (value.length > MAX_FILE_METADATA_LENGTH) {
			const message = `${label} must be ${MAX_FILE_METADATA_LENGTH} characters or less`;
			throw reason ? new KnowledgeUploadError(message, reason) : new BadRequestError(message);
		}
	}

	private async cleanupUploadTempFiles(files: Express.Multer.File[]) {
		await Promise.all(files.map(async (file) => await this.cleanupUploadTempFile(file)));
	}

	private async cleanupUploadTempFile(file: Express.Multer.File) {
		if (!file.path) return;

		await unlink(file.path).catch(() => {});
	}
}
