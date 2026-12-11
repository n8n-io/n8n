import { MCP_SERVER_RESOURCE_TOOL_NAMES, type McpServerFileDto } from '@n8n/api-types';
import { z } from 'zod';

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
			'List the reference files of this server, with their name and URI. Read a file with read_resource.',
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
				uri: { type: 'string', description: `The ${FILE_URI_PREFIX} URI of the file` },
			},
			required: ['uri'],
		},
		annotations: { readOnlyHint: true, openWorldHint: false },
	},
];

/**
 * One `resources/list` entry. A PDF is served as its extracted text, so its MIME type is
 * `text/plain`. The size is left out: the size of the upload is not the size of the text.
 */
export function toFileResource(file: McpServerFileDto): Resource {
	return {
		uri: fileUri(file.id),
		name: file.fileName,
		mimeType: servedMimeType(file.mimeType),
	};
}

/** The MIME type of the text that a read returns. */
export function servedMimeType(mimeType: string): string {
	return mimeType === 'application/pdf' ? 'text/plain' : mimeType;
}
