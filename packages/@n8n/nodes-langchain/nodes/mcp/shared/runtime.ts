import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { logWrapper } from '@n8n/ai-utilities';
import { Container } from '@n8n/di';
import { OperationalError } from '@n8n/errors';
import type { JSONSchema7 } from 'json-schema';
import pick from 'lodash/pick';
import { createHash } from 'node:crypto';
import { StructuredToolkit } from 'n8n-core';
import {
	type IDataObject,
	type IExecuteFunctions,
	type ILoadOptionsFunctions,
	type INode,
	type INodeExecutionData,
	type INodePropertyOptions,
	type McpRegistryCredentialType,
	type McpRegistryConnection,
	NodeConnectionTypes,
	NodeOperationError,
	type PrepareMcpRegistryConnectionInput,
	type PrepareMcpRegistryConnectionResult,
	type ISupplyDataFunctions,
	type SupplyData,
} from 'n8n-workflow';

import { McpClientsManager, type McpCacheLifecycle } from './McpClientsManager';
import { McpToolListCache } from './McpToolListCache';
import type { McpAuthenticationOption, McpServerTransport, McpTool } from './types';
import {
	connectMcpClientForCredential,
	getAllTools,
	isStructuredContent,
	mapToNodeOperationError,
} from './utils';
import { INTERNAL_TOOL_ARG_STASH_KEY } from '../../../utils/agent-execution';
import type { McpToolIncludeMode } from '../McpClientTool/types';
import {
	buildMcpToolName,
	createCallTool,
	getErrorDescriptionFromToolCall,
	getSelectedTools,
	mcpToolToDynamicTool,
} from '../McpClientTool/utils';

/**
 * Connection config used to open an MCP client. Shared across `supplyData`,
 * `execute`, and `loadOptions` paths so all three connect the same way.
 */
export type McpConnectionConfig = {
	authentication: McpAuthenticationOption;
	transport: McpServerTransport;
	endpointUrl: string;
	registryCredential?: {
		connection: McpRegistryConnection;
		credentialType: McpRegistryCredentialType;
		prepareConnection(input: PrepareMcpRegistryConnectionInput): PrepareMcpRegistryConnectionResult;
	};
	timeout: number;
};

/**
 * Connection config plus the tool-filter to apply at agent-toolkit build time.
 * Produced by both the parameter-driven {@link McpClientTool} and the
 * registry-driven `McpRegistryClientTool`; the runtime functions below are
 * unaware of where the values came from.
 */
export type ResolvedMcpConfig = McpConnectionConfig & {
	toolFilter: {
		mode: McpToolIncludeMode;
		includeTools: string[];
		excludeTools: string[];
	};
};

type McpRuntimeContext = ISupplyDataFunctions | IExecuteFunctions;

/** Options shared by {@link buildMcpToolkit} and {@link executeMcpTool}. */
export type McpRuntimeOptions = {
	/**
	 * Keep one MCP client per execution in {@link McpClientsManager} and reuse it
	 * for every tool call. Required for stateful MCP servers. Off for older node
	 * versions, which keep one session for each agent run.
	 */
	enableSessionCache?: boolean;
};

/**
 * Build the cache key for one MCP server within one execution. The key holds a
 * hash of the connection settings, so items or loop runs that resolve to a
 * different server or credential do not share an entry. Returns `undefined`
 * without an execution id, because the key would then collide across executions.
 */
function getCacheKey(ctx: McpRuntimeContext, config: McpConnectionConfig): string | undefined {
	const executionId = ctx.getExecutionId();
	if (!executionId) return undefined;

	const node = ctx.getNode();
	const credentialIds = Object.entries(node.credentials ?? {})
		.map(([type, credential]) => `${type}=${credential?.id ?? ''}`)
		.sort();
	const settings = JSON.stringify([
		config.endpointUrl,
		config.transport,
		config.authentication,
		credentialIds,
	]);
	// Hash so that the endpoint URL (which can hold a token) never shows in logs.
	const settingsHash = createHash('sha256').update(settings).digest('hex').slice(0, 16);
	return `${executionId}:${node.name}:${settingsHash}`;
}

function getLifecycle(ctx: McpRuntimeContext): McpCacheLifecycle {
	return {
		logger: ctx.logger,
		onExecutionCancellation: ctx.onExecutionCancellation?.bind(ctx),
		onExecutionFinish: ctx.onExecutionFinish?.bind(ctx),
		// One cancel signal for each run, so each entry registers cleanup once a run.
		run: ctx.getExecutionCancelSignal(),
	};
}

/**
 * Open an MCP client, or throw a `NodeOperationError` that explains why the
 * connection failed. Used by every path that connects for tools or tool calls.
 */
async function connectOrThrow(
	ctx: McpRuntimeContext,
	config: McpConnectionConfig,
	itemIndex: number,
): Promise<Client> {
	const client = await connectMcpClientForCredential(ctx, {
		authentication: config.authentication,
		serverTransport: config.transport,
		endpointUrl: config.endpointUrl,
		registryCredential: config.registryCredential,
		surface: 'MCP Client Tool',
		signal: ctx.getExecutionCancelSignal?.(),
	});

	if (!client.ok) {
		throw mapToNodeOperationError(ctx.getNode(), client.error, itemIndex);
	}
	return client.result;
}

/** Get the execution's shared client from {@link McpClientsManager}, connecting on a miss. */
async function getSessionClient(
	ctx: McpRuntimeContext,
	cacheKey: string,
	config: McpConnectionConfig,
	itemIndex: number,
): Promise<Client> {
	return await Container.get(McpClientsManager).getOrConnect(
		cacheKey,
		async () => await connectOrThrow(ctx, config, itemIndex),
		getLifecycle(ctx),
	);
}

/**
 * Return the unfiltered tool list of the server. With a cache key, the list
 * comes from {@link McpToolListCache} and `listTools` runs only on a miss.
 *
 * This applies to all node versions, also those without the session cache.
 * The list is read once for each execution, so a change to the server's tools
 * shows in the next execution.
 */
async function getToolList(
	ctx: McpRuntimeContext,
	cacheKey: string | undefined,
	listTools: () => Promise<McpTool[]>,
): Promise<McpTool[]> {
	if (!cacheKey) return await listTools();
	return await Container.get(McpToolListCache).getOrFetch(cacheKey, listTools, getLifecycle(ctx));
}

/**
 * Apply the tool filter of `config`. The filter runs after the cache lookup,
 * so items with different filters share one cached tool list.
 */
function selectTools(node: INode, allTools: McpTool[], config: ResolvedMcpConfig): McpTool[] {
	const mcpTools = getSelectedTools({
		tools: allTools,
		mode: config.toolFilter.mode,
		includeTools: config.toolFilter.includeTools,
		excludeTools: config.toolFilter.excludeTools,
	});
	for (const tool of mcpTools) {
		if (Object.hasOwn(tool.inputSchema.properties ?? {}, INTERNAL_TOOL_ARG_STASH_KEY)) {
			throw new NodeOperationError(node, `MCP tool "${tool.name}" uses a reserved input name.`);
		}
	}
	return mcpTools;
}

function noToolsError(node: INode, itemIndex: number): NodeOperationError {
	return new NodeOperationError(node, 'MCP Server returned no tools', {
		itemIndex,
		description:
			'Connected successfully to your MCP server but it returned an empty list of tools.',
	});
}

/**
 * Build a {@link StructuredToolkit} from an MCP server.
 *
 * Used by `supplyData` on every MCP-client-style node. Agent V3 calls it before
 * every model call, so the tool list is cached for the execution. The tools get
 * a function that returns a client, not a client object:
 * - With the session cache, the client comes from {@link McpClientsManager} on
 *   each call, so a client that the manager closed is opened again.
 * - Without it, the toolkit opens its own client on first use and
 *   `closeFunction` closes it, so a session lasts for one agent run.
 */
export async function buildMcpToolkit(
	ctx: ISupplyDataFunctions,
	itemIndex: number,
	config: ResolvedMcpConfig,
	options: McpRuntimeOptions = {},
): Promise<SupplyData> {
	const node = ctx.getNode();

	const setError = (error: NodeOperationError): SupplyData => {
		ctx.addOutputData(NodeConnectionTypes.AiTool, itemIndex, error);
		throw error;
	};

	const signal = ctx.getExecutionCancelSignal();
	if (signal?.aborted) {
		return setError(new NodeOperationError(node, 'Execution was cancelled', { itemIndex }));
	}

	const cacheKey = getCacheKey(ctx, config);
	const sessionCacheKey = options.enableSessionCache ? cacheKey : undefined;

	let ownClient: Promise<Client> | undefined;
	let ownClientClosed = false;
	const getOwnClient = async (): Promise<Client> => {
		// Do not open a client that no `closeFunction` call will close.
		if (ownClientClosed) {
			throw new OperationalError('The MCP toolkit is closed. Its tools cannot be called.');
		}
		ownClient ??= connectOrThrow(ctx, config, itemIndex).catch((error: unknown) => {
			// Let the next tool call try to connect again.
			ownClient = undefined;
			throw error;
		});
		return await ownClient;
	};
	const closeOwnClient = async (): Promise<void> => {
		ownClientClosed = true;
		const pending = ownClient;
		ownClient = undefined;
		const client = await pending?.catch(() => undefined);
		await client?.close();
	};
	const getClient = sessionCacheKey
		? async () => await getSessionClient(ctx, sessionCacheKey, config, itemIndex)
		: getOwnClient;

	let mcpTools: McpTool[];
	try {
		const allTools = await getToolList(
			ctx,
			cacheKey,
			async () => await getAllTools(await getClient()),
		);
		mcpTools = selectTools(node, allTools, config);
	} catch (error) {
		await closeOwnClient();
		if (error instanceof NodeOperationError && !ctx.getExecutionCancelSignal()?.aborted) {
			ctx.logger.error('MCP client: Failed to get tools from MCP Server', { error });
		}
		if (error instanceof NodeOperationError) return setError(error);
		throw error;
	}

	if (!mcpTools.length) {
		await closeOwnClient();
		return setError(noToolsError(node, itemIndex));
	}

	const attribution = config.registryCredential?.connection.attribution;

	const tools = mcpTools.map((tool) => {
		const prefixedName = buildMcpToolName(node.name, tool.name);
		return logWrapper(
			mcpToolToDynamicTool(
				{ ...tool, name: prefixedName },
				createCallTool(
					tool.name,
					getClient,
					config.timeout,
					(errorMessage) => {
						const callError = new NodeOperationError(node, errorMessage, { itemIndex });
						void ctx.addOutputData(NodeConnectionTypes.AiTool, itemIndex, callError);
						ctx.logger.error(`MCP client: Tool "${tool.name}" failed to execute`, {
							error: callError,
						});
					},
					() => ctx.getExecutionCancelSignal(),
				),
				attribution,
			),
			ctx,
		);
	});

	ctx.logger.debug(`MCP client: Toolkit ready with ${tools.length} tools`);

	return {
		response: new StructuredToolkit(tools),
		// The manager owns the session client and closes it when the execution ends.
		closeFunction: sessionCacheKey ? undefined : closeOwnClient,
	};
}

/**
 * Run the tool named in `item.json.tool` against the connected client and push
 * the result onto `returnData`. Shared by the cached and non-cached execute paths.
 */
async function runToolCall(opts: {
	ctx: IExecuteFunctions;
	node: INode;
	item: INodeExecutionData;
	mcpTools: McpTool[];
	client: Client;
	timeout: number;
	itemIndex: number;
	returnData: INodeExecutionData[];
}): Promise<void> {
	const { ctx, node, item, mcpTools, client, timeout, itemIndex, returnData } = opts;

	if (!item.json.tool || typeof item.json.tool !== 'string') {
		throw new NodeOperationError(node, 'Tool name not found in item.json.tool or item.tool', {
			itemIndex,
		});
	}

	const toolName = item.json.tool;
	for (const tool of mcpTools) {
		const prefixedName = buildMcpToolName(node.name, tool.name);
		if (toolName !== prefixedName) continue;

		const {
			tool: _routingKey,
			toolCallId: _toolCallId,
			[INTERNAL_TOOL_ARG_STASH_KEY]: stashedArguments,
			...toolArguments
		} = item.json;
		if (stashedArguments && typeof stashedArguments === 'object') {
			if ('tool' in stashedArguments) toolArguments.tool = stashedArguments.tool;
			if ('toolCallId' in stashedArguments) {
				toolArguments.toolCallId = stashedArguments.toolCallId;
			}
		}
		const schema: JSONSchema7 = tool.inputSchema;
		const sanitizedToolArguments: IDataObject =
			schema.additionalProperties !== true
				? pick(toolArguments, Object.keys(schema.properties ?? {}))
				: toolArguments;

		const result = await client.callTool(
			{ name: tool.name, arguments: sanitizedToolArguments },
			CallToolResultSchema,
			{
				timeout,
				signal: ctx.getExecutionCancelSignal(),
			},
		);

		if (node.typeVersion >= 1.3 && result.isError) {
			const errorMessage =
				getErrorDescriptionFromToolCall(result) ?? `Tool "${tool.name}" returned an error`;
			throw new NodeOperationError(node, errorMessage, { itemIndex });
		}

		returnData.push({
			json: {
				response: result.content as IDataObject,
				...(isStructuredContent(result.structuredContent) && {
					structuredContent: result.structuredContent,
				}),
			},
			pairedItem: { item: itemIndex },
		});
	}
}

/**
 * Execute a single MCP tool call from an agent toolkit invocation.
 *
 * The agent passes `item.json.tool` (the prefixed tool name) and the tool arguments
 * inline on `item.json`. We sanitize the arguments against the tool's input schema
 * and forward the call to the MCP server.
 *
 * When `enableSessionCache` is set, the connected client is kept alive in
 * {@link McpClientsManager} and reused across tool calls within the same execution,
 * so stateful MCP servers keep their session between Agent V3 tool calls. The tool
 * list comes from {@link McpToolListCache}, which `supplyData` usually filled
 * already. Otherwise a fresh connection is opened and closed per call (legacy
 * behaviour).
 */
export async function executeMcpTool(
	ctx: IExecuteFunctions,
	resolveConfig: (itemIndex: number) => ResolvedMcpConfig | Promise<ResolvedMcpConfig>,
	options: McpRuntimeOptions = {},
): Promise<INodeExecutionData[][]> {
	const node = ctx.getNode();
	const items = ctx.getInputData();
	const returnData: INodeExecutionData[] = [];

	const assertNotCancelled = (itemIndex: number): void => {
		if (ctx.getExecutionCancelSignal()?.aborted) {
			throw new NodeOperationError(node, 'Execution was cancelled', { itemIndex });
		}
	};

	if (options.enableSessionCache) {
		assertNotCancelled(0);
		// One cached client per execution and connection settings, connected with
		// the first item's config. Agent tool dispatch always sends a single item.
		const firstConfig = await resolveConfig(0);
		const cacheKey = getCacheKey(ctx, firstConfig);

		if (cacheKey) {
			const client = await getSessionClient(ctx, cacheKey, firstConfig, 0);
			const allTools = await getToolList(ctx, cacheKey, async () => await getAllTools(client));

			for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
				assertNotCancelled(itemIndex);
				const config = await resolveConfig(itemIndex);
				const mcpTools = selectTools(node, allTools, config);
				if (!mcpTools.length) throw noToolsError(node, itemIndex);
				await runToolCall({
					ctx,
					node,
					item: items[itemIndex],
					mcpTools,
					client,
					timeout: config.timeout,
					itemIndex,
					returnData,
				});
			}

			// Bump the entry's idle timer at the end so the session survives the gap
			// until the next tool call (e.g. agent/LLM latency) without being evicted.
			Container.get(McpClientsManager).refresh(cacheKey);
			return [returnData];
		}
	}

	for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
		assertNotCancelled(itemIndex);

		const config = await resolveConfig(itemIndex);
		const client = await connectOrThrow(ctx, config, itemIndex);

		try {
			// Each call keeps its own session, but the tool list comes from the cache.
			const allTools = await getToolList(
				ctx,
				getCacheKey(ctx, config),
				async () => await getAllTools(client),
			);
			const mcpTools = selectTools(node, allTools, config);
			if (!mcpTools.length) throw noToolsError(node, itemIndex);
			await runToolCall({
				ctx,
				node,
				item: items[itemIndex],
				mcpTools,
				client,
				timeout: config.timeout,
				itemIndex,
				returnData,
			});
		} finally {
			await client.close();
		}
	}

	return [returnData];
}

/**
 * Connect to an MCP server and return its tool list as `INodePropertyOptions[]`
 * for use in a `loadOptionsMethod` dropdown. Both the parameter-driven and
 * registry-driven nodes call this — they only differ in how `config` is built.
 */
export async function loadMcpToolOptions(
	ctx: ILoadOptionsFunctions,
	config: McpConnectionConfig,
): Promise<INodePropertyOptions[]> {
	const node = ctx.getNode();
	const client = await connectMcpClientForCredential(ctx, {
		authentication: config.authentication,
		serverTransport: config.transport,
		endpointUrl: config.endpointUrl,
		registryCredential: config.registryCredential,
		surface: 'MCP Client Tool',
	});

	if (!client.ok) {
		throw mapToNodeOperationError(node, client.error);
	}

	try {
		const tools = await getAllTools(client.result);
		return tools.map((tool) => ({
			name: tool.name,
			value: tool.name,
			description: tool.description,
			inputSchema: tool.inputSchema,
		}));
	} finally {
		await client.result.close();
	}
}
