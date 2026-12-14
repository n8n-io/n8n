import { isRecord } from '@n8n/utils/is-record';
import type { ModelMessage, Tool, ToolSet } from 'ai';

import type { ModelConfig, NativeToolDeferralConfig } from '../../types/sdk/agent';
import { loadAi } from './lazy-ai';
import { hasAnthropicCacheControl, mergeProviderOptions } from './prompt-cache';
import { tokenize } from '../tools/tool-search';

type NativeToolDeferralProvider = 'openai' | 'anthropic';

export interface NativeToolCatalog {
	tools: ToolSet;
	searchToolName?: string;
}

export interface NativeToolDeferral {
	supports: (model: string, config: ModelConfig) => boolean;
	prepareTools: (tools: ToolSet, config: NativeToolDeferralConfig) => Promise<NativeToolCatalog>;
	prepareMessages?: (
		messages: ModelMessage[],
		tools: ToolSet,
		searchToolName?: string,
	) => ModelMessage[];
}

export function getEffectiveBaseUrl(config: ModelConfig, fallbackUrl: string): unknown {
	const credentials: Record<string, unknown> = isRecord(config) ? config : {};
	return credentials.baseURL ?? (credentials.url || fallbackUrl);
}

export function supportsEndpoint(
	effectiveUrl: unknown,
	origin: string,
	allowedPaths: readonly string[],
): boolean {
	if (typeof effectiveUrl !== 'string') return false;
	try {
		const url = new URL(effectiveUrl);
		return (
			url.origin === origin &&
			allowedPaths.includes(url.pathname.replace(/\/$/, '')) &&
			!url.username &&
			!url.password &&
			!url.search &&
			!url.hash
		);
	} catch {
		return false;
	}
}

/** Change model visibility. The local execution registry remains complete. */
export async function applyNativeToolDeferral(
	tools: ToolSet,
	implementation: NativeToolDeferral | undefined,
	config: NativeToolDeferralConfig,
): Promise<NativeToolCatalog> {
	if (!implementation) return { tools: eagerTools(tools) };
	return await implementation.prepareTools(tools, config);
}

export function eagerTools(tools: ToolSet): ToolSet {
	return Object.fromEntries(
		Object.entries(tools).map(([name, tool]) => {
			if (tool.type === 'provider') return [name, tool];
			let providerOptions = tool.providerOptions;
			for (const provider of ['openai', 'anthropic']) {
				if (providerOptions?.[provider]?.deferLoading !== true) continue;
				providerOptions = mergeProviderOptions(providerOptions, {
					[provider]: { deferLoading: false },
				});
			}
			return [name, { ...tool, providerOptions }];
		}),
	);
}

/**
 * Provider tool search reads a name such as `my-workflow-3` as one word, so a
 * search for "My workflow 3" does not find it. Add the words of the name to
 * the description, which the search splits into words.
 */
function searchableDescription(name: string, description: string | undefined) {
	const tokens = tokenize(name);
	if (tokens.length < 2) return description;
	const words = tokens.join(' ');
	return description ? `${description} (${words})` : `(${words})`;
}

export function deferLocalTools(
	tools: ToolSet,
	provider: NativeToolDeferralProvider,
	config: NativeToolDeferralConfig,
) {
	const eagerNames = new Set(config.eagerToolNames);
	let hasDeferredTools = false;
	const nativeTools: ToolSet = {};
	for (const [name, tool] of Object.entries(tools)) {
		if (tool.type === 'provider') {
			nativeTools[name] = tool;
			continue;
		}
		const deferLoading =
			!eagerNames.has(name) &&
			!hasAnthropicCacheControl(tool.providerOptions) &&
			tool.providerOptions?.[provider]?.deferLoading !== false;
		hasDeferredTools ||= deferLoading;
		nativeTools[name] = {
			...tool,
			...(deferLoading && typeof tool.description !== 'function'
				? { description: searchableDescription(name, tool.description) }
				: {}),
			providerOptions: mergeProviderOptions(tool.providerOptions, {
				[provider]: { deferLoading },
			}),
		};
	}
	return { tools: nativeTools, hasDeferredTools };
}

export type ProviderTool = Extract<Tool, { type: 'provider' }>;

export function findProviderTool(tools: ToolSet, ids: readonly string[]) {
	return Object.entries(tools).find(
		(entry): entry is [string, ProviderTool] =>
			entry[1].type === 'provider' && ids.includes(entry[1].id),
	);
}

type NativeSearchTool =
	| ReturnType<typeof import('@ai-sdk/openai')['openai']['tools']['toolSearch']>
	| ReturnType<typeof import('@ai-sdk/anthropic')['anthropic']['tools']['toolSearchBm25_20251119']>
	| ReturnType<
			typeof import('@ai-sdk/anthropic')['anthropic']['tools']['toolSearchRegex_20251119']
	  >;

function adaptSearchTool(nativeTool: NativeSearchTool, configuredTool?: ProviderTool): Tool {
	const { inputSchema, outputSchema } = nativeTool;
	if (typeof inputSchema !== 'function' || typeof outputSchema !== 'function') {
		throw new Error('Native tool search requires lazy provider schemas.');
	}
	const input = inputSchema();
	const output = outputSchema();
	const { jsonSchema } = loadAi();
	// Adapters use separate provider-utils versions. Keep their schemas and validators.
	return {
		type: 'provider',
		id: nativeTool.id,
		args: nativeTool.args,
		...('supportsDeferredResults' in nativeTool
			? { supportsDeferredResults: nativeTool.supportsDeferredResults }
			: {}),
		...configuredTool,
		inputSchema: jsonSchema<unknown>(input.jsonSchema, { validate: input.validate }),
		outputSchema: jsonSchema<unknown>(output.jsonSchema, { validate: output.validate }),
		isProviderExecuted: true,
	};
}

export function addNativeSearchTool(
	tools: ToolSet,
	provider: NativeToolDeferralProvider,
	nativeTool: NativeSearchTool,
	configuredSearch?: [string, ProviderTool],
): NativeToolCatalog {
	const searchTool = adaptSearchTool(nativeTool, configuredSearch?.[1]);
	if (configuredSearch) {
		tools[configuredSearch[0]] = searchTool;
		return { tools, searchToolName: configuredSearch[0] };
	}

	const baseName = `${provider}.tool_search`;
	let name = baseName;
	let suffix = 2;
	while (name in tools) name = `${baseName}_${suffix++}`;
	tools[name] = searchTool;
	return { tools, searchToolName: name };
}

const NATIVE_TOOL_SEARCH_NAME_PATTERN =
	/^(?:(?:anthropic|openai)\.tool_search(?:_[a-z0-9_]+)?|tool_search(?:_tool_(?:bm25|regex))?)$/;

function isNativeToolSearchName(toolName: string): boolean {
	return NATIVE_TOOL_SEARCH_NAME_PATTERN.test(toolName);
}

/**
 * Strip provider-executed native tool-search calls and results from history when
 * that search tool is no longer active (for example after switching from native
 * deferral to tool-catalog mode, disabling deferral, or switching providers).
 * Stored history is not mutated; only the outbound prompt messages are filtered.
 */
export function stripInactiveNativeToolSearches(
	messages: ModelMessage[],
	activeSearchToolName?: string,
): ModelMessage[] {
	return messages.flatMap<ModelMessage>((message) => {
		if (message.role !== 'assistant' || typeof message.content === 'string') return [message];

		const strippedCallIds = new Set<string>();
		for (const part of message.content) {
			if (
				part.type === 'tool-call' &&
				part.providerExecuted === true &&
				isNativeToolSearchName(part.toolName) &&
				part.toolName !== activeSearchToolName
			) {
				strippedCallIds.add(part.toolCallId);
			}
		}

		const content = message.content.filter((part) => {
			if (part.type === 'tool-call') return !strippedCallIds.has(part.toolCallId);
			if (part.type === 'tool-result') {
				if (strippedCallIds.has(part.toolCallId)) return false;
				return !(isNativeToolSearchName(part.toolName) && part.toolName !== activeSearchToolName);
			}
			return true;
		});

		if (content.length === message.content.length) return [message];
		return content.length > 0 ? [{ ...message, content }] : [];
	});
}
