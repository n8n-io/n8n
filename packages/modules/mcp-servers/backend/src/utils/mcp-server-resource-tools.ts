import { MCP_SERVER_RESOURCE_TOOL_NAMES } from '@n8n/api-types';
import { z } from 'zod/v3';

import type { CollectionFile } from '../ports/collection.port';
import { collectionFileUri } from './mcp-server-collection-item';

export const readResourceArguments = z.object({ uri: z.string().min(1) });

// As in the runtime service: the type resolves the CommonJS declarations of the SDK.
type Tool = import('@modelcontextprotocol/server').ListToolsResult['tools'][number];
type Resource = import('@modelcontextprotocol/server').ListResourcesResult['resources'][number];

/**
 * The tools that read the files of the collections of a server. Most clients show resources to the
 * person only, so the model cannot read them by itself. These tools give the model the same files.
 */
export const RESOURCE_TOOLS: Tool[] = [
	{
		name: MCP_SERVER_RESOURCE_TOOL_NAMES.list,
		description:
			'List the reference files of this server, with their collection, name, and URI. Read a file with read_resource.',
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
				uri: { type: 'string', description: 'The collection:// URI of the file' },
			},
			required: ['uri'],
		},
		annotations: { readOnlyHint: true, openWorldHint: false },
	},
];

/** One `resources/list` entry for a file of a collection. */
export function toFileResource(
	file: CollectionFile,
	collectionName: string,
	collectionDescription: string | null,
): Resource {
	return {
		uri: collectionFileUri(file.collectionId, file.fileId),
		name: file.name,
		title: `${collectionName} / ${file.name}`,
		...(collectionDescription && { description: collectionDescription }),
		mimeType: file.mimeType,
		size: file.fileSizeBytes,
	};
}
