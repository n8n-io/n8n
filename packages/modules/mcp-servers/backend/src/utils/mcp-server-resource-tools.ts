import {
	MCP_SERVER_RESOURCE_TOOL_NAMES,
	type McpServerCollectionFile,
	type McpServerFileDto,
} from '@n8n/api-types';
import { z } from 'zod';

import { collectionFileUri } from './mcp-server-collection-item';

export const readResourceArguments = z.object({ uri: z.string().min(1) });

// As in the runtime service: the type resolves the CommonJS declarations of the SDK.
type Tool = import('@modelcontextprotocol/server').ListToolsResult['tools'][number];
type Resource = import('@modelcontextprotocol/server').ListResourcesResult['resources'][number];

const FILE_URI_PREFIX = 'n8n://files/';

/** The URI of a file of a server. The id keeps it stable, also for two files with similar names. */
export function fileUri(fileId: string): string {
	return `${FILE_URI_PREFIX}${fileId}`;
}

/** The file id of a URI from `fileUri`, or null for another URI. */
export function parseFileUri(uri: string): string | null {
	if (!uri.startsWith(FILE_URI_PREFIX)) return null;
	const fileId = uri.slice(FILE_URI_PREFIX.length);
	return /^[A-Za-z0-9_-]+$/.test(fileId) ? fileId : null;
}

/**
 * The tools that read the files of a server. Most clients show resources to the person only,
 * so the model cannot read them by itself. These tools give the model the same files.
 */
export const RESOURCE_TOOLS: Tool[] = [
	{
		name: MCP_SERVER_RESOURCE_TOOL_NAMES.list,
		description:
			'List the uploaded files and collection files of this server, with their names and URIs. Read a file with read_resource.',
		inputSchema: { type: 'object', properties: {} },
		annotations: { readOnlyHint: true, openWorldHint: false },
	},
	{
		name: MCP_SERVER_RESOURCE_TOOL_NAMES.read,
		description:
			'Read the text of one reference file of this server. Use a URI from list_resources.',
		inputSchema: {
			type: 'object',
			properties: {
				uri: { type: 'string', description: 'The URI of the file from list_resources' },
			},
			required: ['uri'],
		},
		annotations: { readOnlyHint: true, openWorldHint: false },
	},
];

/**
 * One `resources/list` entry. The size is left out: a PDF is served as its extracted text, so
 * the size of the upload is not the size of what a client reads.
 */
export function toFileResource(file: McpServerFileDto) {
	return {
		uri: fileUri(file.id),
		name: file.fileName,
		mimeType: servedMimeType(file.fileName),
	} satisfies Resource;
}

/** One resource for a file of a collection. */
export function toCollectionFileResource(
	file: Omit<McpServerCollectionFile, 'uri'> & { collectionId: string },
	collection: { name: string; description: string | null },
) {
	return {
		uri: collectionFileUri(file.collectionId, file.fileId),
		name: file.name,
		title: `${collection.name} / ${file.name}`,
		...(collection.description && { description: collection.description }),
		mimeType: file.mimeType,
		size: file.fileSizeBytes,
	} satisfies Resource;
}

/**
 * The MIME type of the text that a read returns, from the extension. The upload checks only the
 * extension, so the MIME type that the browser sent is not used. A PDF is served as its text.
 */
export function servedMimeType(fileName: string): string {
	const extension = fileName.slice(fileName.lastIndexOf('.') + 1).toLowerCase();
	if (extension === 'md' || extension === 'markdown') return 'text/markdown';
	if (extension === 'csv') return 'text/csv';
	return 'text/plain';
}

/** The text of a read. A cut text says so, so that the model does not take it as the whole file. */
export function servedText({
	content,
	truncated,
}: { content: string; truncated: boolean }): string {
	return truncated
		? `${content}\n\n[n8n: this file is longer. This text is only its first part.]`
		: content;
}

/** The offset of a `resources/list` page. A cursor that is not a whole number starts at 0. */
export function toListCursor(cursor: unknown): number {
	const value = typeof cursor === 'string' ? Number(cursor) : Number.NaN;
	return Number.isSafeInteger(value) && value > 0 ? value : 0;
}
