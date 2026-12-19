import { DynamicStructuredTool, type DynamicStructuredToolInput } from '@langchain/core/tools';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
	CompatibilityCallToolResultSchema,
	type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js';
import { isRecord } from '@n8n/utils/is-record';
import { jsonStringify, type IDataObject } from 'n8n-workflow';
import { z } from 'zod/v3';

import { convertJsonSchemaToZod } from '@utils/schemaParsing';

import type { McpToolIncludeMode } from './types';
import type { McpTool } from '../shared/types';
import { isMcpContentArray, isStructuredContent } from '../shared/utils';

export function getSelectedTools({
	mode,
	includeTools,
	excludeTools,
	tools,
}: {
	mode: McpToolIncludeMode;
	includeTools?: string[];
	excludeTools?: string[];
	tools: McpTool[];
}) {
	switch (mode) {
		case 'selected': {
			if (!includeTools?.length) return tools;
			const include = new Set(includeTools);
			return tools.filter((tool) => include.has(tool.name));
		}
		case 'except': {
			const except = new Set(excludeTools ?? []);
			return tools.filter((tool) => !except.has(tool.name));
		}
		case 'all':
		default:
			return tools;
	}
}

export const getErrorDescriptionFromToolCall = (result: unknown): string | undefined => {
	if (result && typeof result === 'object') {
		if ('content' in result && Array.isArray(result.content)) {
			const errorMessage = (result.content as Array<{ type: 'text'; text: string }>).find(
				(content) => content && typeof content === 'object' && typeof content.text === 'string',
			)?.text;
			return errorMessage;
		} else if ('toolResult' in result && typeof result.toolResult === 'string') {
			return result.toolResult;
		}
		if ('message' in result && typeof result.message === 'string') {
			return result.message;
		}
	}

	return undefined;
};

export function getStructuredMcpErrorText(result: unknown): string | undefined {
	if (!isRecord(result) || result.isError !== true) return undefined;

	const { content, structuredContent } = result;
	if (
		Array.isArray(content) &&
		content.length === 0 &&
		isStructuredContent(structuredContent) &&
		Object.keys(structuredContent).length > 0
	) {
		return jsonStringify(structuredContent);
	}
	return undefined;
}

export const createCallTool =
	(
		name: string,
		client: Client,
		timeout: number,
		onError: (error: string) => void,
		options?: {
			getAbortSignal?: () => AbortSignal | undefined;
			includeStructuredErrorDetails?: boolean;
		},
	) =>
	async (args: IDataObject) => {
		const signal = options?.getAbortSignal?.();
		if (signal?.aborted) {
			return 'Execution was cancelled';
		}

		let result: Awaited<ReturnType<Client['callTool']>>;

		function handleError(error: unknown): CallToolResult {
			const errorDescription =
				getErrorDescriptionFromToolCall(error) ?? `Failed to execute tool "${name}"`;
			onError(errorDescription);
			const structuredError = options?.includeStructuredErrorDetails
				? getStructuredMcpErrorText(error)
				: undefined;
			const content =
				isRecord(error) && isMcpContentArray(error.content)
					? error.content
					: [{ type: 'text' as const, text: structuredError ?? errorDescription }];
			return { isError: true, content };
		}

		try {
			result = await client.callTool({ name, arguments: args }, CompatibilityCallToolResultSchema, {
				timeout,
				signal: options?.getAbortSignal?.(),
			});
		} catch (error) {
			// If the execution was cancelled mid-flight, treat it as cancellation, not a tool error
			if (options?.getAbortSignal?.()?.aborted) {
				return 'Execution was cancelled';
			}
			return handleError(error);
		}

		if (result.isError) {
			return handleError(result);
		}

		if (result.toolResult !== undefined) {
			return result.toolResult;
		}

		if (isStructuredContent(result.structuredContent)) {
			return result.structuredContent;
		}

		if (result.content !== undefined) {
			return result.content;
		}

		return result;
	};

const MAX_MCP_TOOL_NAME_LENGTH = 64;

export function buildMcpToolName(serverName: string, toolName: string): string {
	const sanitizedServerName = serverName.replace(/[^a-zA-Z0-9]/g, '_');
	const fullName = `${sanitizedServerName}_${toolName}`;
	if (fullName.length <= MAX_MCP_TOOL_NAME_LENGTH) {
		return fullName;
	}
	const maxPrefixLen = MAX_MCP_TOOL_NAME_LENGTH - toolName.length - 1;
	return maxPrefixLen > 0 ? `${sanitizedServerName.slice(0, maxPrefixLen)}_${toolName}` : toolName;
}

export function isZodObjectSchema(schema: z.ZodTypeAny): schema is z.ZodObject<z.ZodRawShape> {
	// zod v4 exposes internals under `_zod.def` (type: 'object'); zod v3 under `_def` (typeName: 'ZodObject').
	const internals = schema as {
		_zod?: { def?: { type?: unknown } };
		_def?: { typeName?: unknown };
	};
	if (internals._zod?.def) return internals._zod.def.type === 'object';
	return internals._def?.typeName === 'ZodObject';
}

export function mcpToolToDynamicTool(
	tool: McpTool,
	onCallTool: DynamicStructuredToolInput['func'],
	attribution?: string,
): DynamicStructuredTool {
	const rawSchema = convertJsonSchemaToZod(tool.inputSchema);

	// Ensure we always have an object schema for structured tools
	const objectSchema = isZodObjectSchema(rawSchema) ? rawSchema : z.object({ value: rawSchema });

	return new DynamicStructuredTool({
		name: tool.name,
		description: tool.description ?? '',
		schema: objectSchema,
		func: onCallTool,
		// The agent reads `attribution` to append it to its final reply.
		metadata: { isFromToolkit: true, isMcpTool: true, ...(attribution && { attribution }) },
	});
}
