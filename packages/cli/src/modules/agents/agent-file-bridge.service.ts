import {
	MAX_AGENT_CHAT_ATTACHMENT_FILENAME_LENGTH,
	type AgentToolOutputFile,
	type AgentToolSkippedFile,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import { generateNanoId } from '@n8n/utils/generate-nano-id';
import { isRecord } from '@n8n/utils/is-record';
import { extension } from 'mime-types';
import { BinaryDataService } from 'n8n-core';
import { deepCopy } from 'n8n-workflow';
import { UserError } from '@n8n/errors';
import type { IBinaryData, IBinaryKeyData, IDataObject, INodeExecutionData } from 'n8n-workflow';
import { posix } from 'node:path';
import { z } from 'zod/v3';

import { BinaryDataAccessService } from '@/binary-data/binary-data-access.service';

import {
	AgentChatAttachmentService,
	AgentFileLimitError,
	hashFileContent,
} from './agent-chat-attachment.service';
import { AgentSandboxFilesService } from './agent-sandbox-files.service';
import type { AgentChatAttachment } from './entities/agent-chat-attachment.entity';
import { resolveInboundMimeType } from './utils/inbound-attachments';

/** Optional tool input. The model passes file IDs from the chat or from other tool results. */
export const FILES_INPUT_SCHEMA = z
	.record(z.string(), z.string())
	.optional()
	.describe(
		'Files to pass to the tool. Key = binary property name (usually "data"), value = fileId.',
	);

export interface AgentFileScope {
	/** Keep the memory scope when the session is removed during a tool call. */
	resourceId: string;
	/** Null for inline agents, which have no `agents` row. */
	agentId: string | null;
	projectId: string;
	/** Thread of the run that called the tool. The root thread of its tree owns the file. */
	threadId: string;
	/** Workflow that produced the file, when the tool runs a persisted workflow. */
	workflowId?: string;
	/** Binary IDs that the tool execution received or created. */
	binaryDataAccess?: string[];
}

/** A tool output item with each binary entry replaced by its file ID. */
export interface AdoptedItem {
	json: IDataObject;
	binary?: IDataObject;
}

/**
 * Converts workflow binary data to agent file references. A tool file is an
 * `agent_chat_attachments` row with source 'tool', so the model, the chat UI
 * and later tools use the same file ID as for user uploads.
 */
@Service()
export class AgentFileBridge {
	constructor(
		private readonly logger: Logger,
		private readonly binaryDataService: BinaryDataService,
		private readonly binaryDataAccessService: BinaryDataAccessService,
		private readonly attachmentService: AgentChatAttachmentService,
		private readonly sandboxFiles: AgentSandboxFilesService,
	) {}

	/**
	 * Resolve the `files` tool input to binary entries for an input item. Each
	 * entry points to the stored bytes, so nothing is copied. Only files that
	 * the thread can read resolve. Pass `stored` to {@link adoptFromItems}, so
	 * an input file that the tool returns unchanged keeps its file ID.
	 */
	async toBinary(
		input: unknown,
		scope: { projectId: string; threadId?: string },
	): Promise<{ binary: IBinaryKeyData; stored: Map<string, AgentToolOutputFile> } | undefined> {
		const files = FILES_INPUT_SCHEMA.parse(input);
		if (!files || Object.keys(files).length === 0) return undefined;
		const { threadId } = scope;
		if (!threadId) throw new UserError('Files can only be passed to tools in a conversation');

		const binary: IBinaryKeyData = {};
		const stored = new Map<string, AgentToolOutputFile>();
		const keys = Object.keys(files);
		const fileIds = await this.sandboxFiles.resolveFileRefs(Object.values(files), {
			projectId: scope.projectId,
			threadId,
		});
		for (const [index, key] of keys.entries()) {
			const fileId = fileIds[index];
			const attachment = await this.attachmentService.getReadable(fileId, {
				projectId: scope.projectId,
				threadId,
			});
			if (!attachment) throw new UserError(`File "${fileId}" not found in this conversation`);
			binary[key] = attachmentToBinaryData(attachment);
			stored.set(attachment.binaryDataId, {
				fileId,
				fileName: attachment.fileName,
				mimeType: attachment.mimeType,
				sizeBytes: attachment.fileSizeBytes,
			});
		}
		return { binary, stored };
	}

	/**
	 * Copy each `item.binary` entry into agent storage. The copy keeps the file
	 * available after the tool's execution is pruned. `files` lists the metadata
	 * of each new file, and `skippedFiles` the files that are too large to store.
	 * Pass the same `stored` map and `skipped` set to calls for one tool result,
	 * so a binary that many nodes pass on is stored or skipped one time.
	 */
	async adoptFromItems(
		items: INodeExecutionData[],
		scope: AgentFileScope,
		stored = new Map<string, AgentToolOutputFile>(),
		skipped = new Set<string>(),
	): Promise<{
		items: AdoptedItem[];
		files: AgentToolOutputFile[];
		skippedFiles: AgentToolSkippedFile[];
	}> {
		const adopted: AdoptedItem[] = [];
		const files: AgentToolOutputFile[] = [];
		const skippedFiles: AgentToolSkippedFile[] = [];

		for (const item of items) {
			if (!item.binary) {
				adopted.push({ json: item.json });
				continue;
			}

			const fileIds: IDataObject = {};
			const fileIdsByBinaryId = new Map<string, string>();
			for (const [key, binary] of Object.entries(item.binary)) {
				let file = binary.id ? stored.get(binary.id) : undefined;
				if (!file) {
					if (binary.id && skipped.has(binary.id)) continue;
					if (binary.id) {
						try {
							await this.binaryDataAccessService.assertIsAllowed(
								binary.id,
								scope.workflowId,
								scope.binaryDataAccess,
							);
						} catch (error) {
							this.logger.warn('Skipped an inaccessible agent tool output file', {
								fileName: binary.fileName ?? key,
								error,
							});
							continue;
						}
					}
					const result = await this.adoptBinary(binary, scope, key);
					if (!result) continue;
					if ('reason' in result) {
						if (binary.id) skipped.add(binary.id);
						skippedFiles.push(result);
						continue;
					}
					file = result;
					if (binary.id) stored.set(binary.id, file);
					files.push(file);
				}
				fileIds[key] = file.fileId;
				if (binary.id) fileIdsByBinaryId.set(binary.id, file.fileId);
			}
			// Some nodes copy the binary metadata into `json`. Replace the internal storage ID there too, so it does not go to the model.
			const json = fileIdsByBinaryId.size ? deepCopy(item.json) : item.json;
			replaceBinaryIds(json, fileIdsByBinaryId);
			adopted.push({ json, binary: fileIds });
		}

		return { items: adopted, files, skippedFiles };
	}

	/**
	 * Store one workflow binary as an agent file. Gives a skipped file for a file
	 * over a cap, and `undefined` when storage fails. A skipped file without a
	 * name gets `fallbackName`. With `reuseSameFile`, a file of the thread with
	 * the same bytes, name and type is given in place of a new copy.
	 */
	async adoptBinary(
		binary: IBinaryData,
		scope: AgentFileScope,
		fallbackName = 'file',
		options: { reuseSameFile?: boolean } = {},
	): Promise<AgentToolOutputFile | AgentToolSkippedFile | undefined> {
		if (await this.isTooLarge(binary)) {
			return {
				fileName: binary.fileName ?? fallbackName,
				reason: `larger than ${this.attachmentService.maxGeneratedFileBytes / 1024 / 1024} MB`,
			};
		}
		return await this.store(binary, scope, options.reuseSameFile ?? false);
	}

	/** Delete stored files that nothing refers to. */
	async deleteFiles(fileIds: string[]): Promise<void> {
		await this.attachmentService.deleteByIds(fileIds);
	}

	/** Read the size from the metadata, so the bytes are not loaded. An unknown size is not too large. */
	private async isTooLarge(binary: IBinaryData): Promise<boolean> {
		let size: number | undefined;
		if (binary.id) {
			// The item sets `bytes`, so it can be wrong. Storage knows the real size.
			try {
				size = (await this.binaryDataService.getMetadata(binary.id)).fileSize;
			} catch {
				// Fall back to the item's size below.
			}
			size ??= binary.bytes;
		} else {
			// Without an ID the bytes are already in memory as base64.
			size = Buffer.byteLength(binary.data, 'base64');
		}
		const tooLarge = size !== undefined && size > this.attachmentService.maxGeneratedFileBytes;
		if (tooLarge) {
			this.logger.warn('Skipped an agent tool output file that is too large', {
				fileName: binary.fileName,
				size,
			});
		}
		return tooLarge;
	}

	/**
	 * The tool already ran when this is called. A storage error must not fail
	 * the tool call, because the model can then run the tool again. Log the
	 * error and leave out the file. A file over a cap is a skipped file.
	 */
	private async store(
		binary: IBinaryData,
		scope: AgentFileScope,
		reuseSameFile: boolean,
	): Promise<AgentToolOutputFile | AgentToolSkippedFile | undefined> {
		const id = generateNanoId();
		let fileName = binary.fileName ?? id;
		try {
			// ponytail: loads the whole file (up to the generated file size cap) into memory, the same as storeInbound. Copy by ID if that is too much.
			const data = await this.binaryDataService.getAsBuffer(binary);
			const mimeType = await resolveInboundMimeType(binary.mimeType, data);
			const nameIsGenerated =
				!hasExtension(fileName) || fileName.length > MAX_AGENT_CHAT_ATTACHMENT_FILENAME_LENGTH;
			if (nameIsGenerated) {
				// Some nodes set no file name, a fixed one such as "data", or one too long for the column. Use the file ID, so each file has a unique, usable name.
				const ext = binary.fileExtension ?? (extension(mimeType) || undefined);
				fileName = ext ? `${id}.${ext}` : id;
			}
			const contentHash = hashFileContent(data);
			if (reuseSameFile) {
				// A generated name is new on each call, so only the bytes and the type can match.
				const same = await this.findSameFile(scope, contentHash, mimeType, {
					fileName: nameIsGenerated ? undefined : fileName,
				});
				if (same) return same;
			}
			const attachment = await this.attachmentService.storeInbound({
				...scope,
				id,
				source: 'tool',
				fileName,
				mimeType,
				data,
				contentHash,
			});
			return { fileId: attachment.id, fileName, mimeType, sizeBytes: attachment.fileSizeBytes };
		} catch (error) {
			if (error instanceof AgentFileLimitError) {
				this.logger.warn('Skipped an agent tool output file over a storage cap', { fileName });
				return { fileName, reason: error.message };
			}
			this.logger.warn('Failed to store agent tool output file', { fileName, error });
			return undefined;
		}
	}

	/**
	 * The newest file of the thread, for the same memory resource and agent, with
	 * these bytes and type and, when given, this name. A file whose bytes are gone
	 * does not count.
	 */
	private async findSameFile(
		scope: AgentFileScope,
		contentHash: string,
		mimeType: string,
		name: { fileName?: string },
	): Promise<AgentToolOutputFile | undefined> {
		const readable = await this.attachmentService.findReadableByHashes([contentHash], scope);
		for (const file of readable.get(contentHash) ?? []) {
			if (file.resourceId !== scope.resourceId || file.agentId !== scope.agentId) continue;
			if (file.mimeType !== mimeType) continue;
			if (name.fileName !== undefined && file.fileName !== name.fileName) continue;
			if (!(await this.attachmentService.hasStoredData(file))) continue;
			return {
				fileId: file.id,
				fileName: file.fileName,
				mimeType: file.mimeType,
				sizeBytes: file.fileSizeBytes,
			};
		}
		return undefined;
	}
}

/**
 * The binary data entry of a stored agent file. It points to the stored bytes,
 * so nothing is copied.
 */
export function attachmentToBinaryData(
	attachment: Pick<AgentChatAttachment, 'binaryDataId' | 'fileName' | 'mimeType' | 'fileSizeBytes'>,
): IBinaryData {
	// A sandbox file name is a path in outputs/. A node that writes the file must not create directories.
	const fileName = posix.basename(attachment.fileName);
	const fileExtension = hasExtension(fileName)
		? fileName.slice(fileName.lastIndexOf('.') + 1)
		: undefined;
	return {
		id: attachment.binaryDataId,
		// A stored binary keeps its storage mode in `data`, as BinaryDataService.store does.
		data: attachment.binaryDataId.split(':')[0],
		mimeType: attachment.mimeType,
		fileName,
		...(fileExtension && { fileExtension }),
		bytes: attachment.fileSizeBytes,
	};
}

/** Replace in place each string that is equal to a binary ID with the file ID of that binary. */
function replaceBinaryIds(target: unknown, fileIdsByBinaryId: ReadonlyMap<string, string>): void {
	if (!fileIdsByBinaryId.size || (!isRecord(target) && !Array.isArray(target))) return;
	for (const [key, value] of Object.entries(target)) {
		const fileId = typeof value === 'string' ? fileIdsByBinaryId.get(value) : undefined;
		if (fileId) Reflect.set(target, key, fileId);
		else replaceBinaryIds(value, fileIdsByBinaryId);
	}
}

/** True when the name has a non-empty part after its last dot. A leading dot only (".env") is not an extension. */
function hasExtension(fileName: string): boolean {
	const dot = fileName.lastIndexOf('.');
	return dot > 0 && dot < fileName.length - 1;
}
