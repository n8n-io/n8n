/* eslint-disable @typescript-eslint/consistent-type-imports */
/** Don't remove the .js extensions. That's how the @modelcontextprotocol/sdk is packaged. */
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

import { McpToolResolver } from './mcp-tool-resolver';
import { wrapToolForApproval } from '../../sdk/tool';
import type {
	McpServerConfig,
	McpToolCallSettledEvent,
	McpToolDescriptor,
	McpRequireApproval,
} from '../../types/sdk/mcp';
import type { BuiltTool } from '../../types/sdk/tool';

/** The raw result returned by an MCP tool call. */
export type McpCallToolResult = CallToolResult;

/**
 * Import the @modelcontextprotocol/sdk client subpaths. Every SDK type used in
 * this file is derived from this function's inferred return type. That keeps a
 * single source of truth for module resolution: under NodeNext these value-space
 * dynamic imports resolve to the SDK's ESM declarations, whereas static `import
 * type` / `typeof import(...)` in this CommonJS-context file would resolve to the
 * CJS declarations — and the two are nominally incompatible (the Client/transport
 * classes carry private members). Deriving from here sidesteps that mismatch.
 */
async function importMcpSdk() {
	const [
		{ Client },
		// oxlint-disable-next-line typescript/no-deprecated -- Explicit SSE keeps older servers available.
		{ SSEClientTransport },
		{ StdioClientTransport },
		{ StreamableHTTPClientTransport, StreamableHTTPError },
		{ CallToolResultSchema },
	] = await Promise.all([
		import('@modelcontextprotocol/sdk/client/index.js'),
		import('@modelcontextprotocol/sdk/client/sse.js'),
		import('@modelcontextprotocol/sdk/client/stdio.js'),
		import('@modelcontextprotocol/sdk/client/streamableHttp.js'),
		import('@modelcontextprotocol/sdk/types.js'),
	]);
	return {
		Client,
		SSEClientTransport,
		StdioClientTransport,
		StreamableHTTPClientTransport,
		StreamableHTTPError,
		CallToolResultSchema,
	};
}

type McpSdkModule = Awaited<ReturnType<typeof importMcpSdk>>;
type McpClient = InstanceType<McpSdkModule['Client']>;
type McpTransport =
	| InstanceType<McpSdkModule['SSEClientTransport']>
	| InstanceType<McpSdkModule['StreamableHTTPClientTransport']>
	| InstanceType<McpSdkModule['StdioClientTransport']>;

let mcpSdkPromise: Promise<McpSdkModule> | undefined;

/**
 * Load the @modelcontextprotocol/sdk client subpaths on first use. Deferred so
 * the agents module's startup cost stays low — the SDK loads ~12 MB of code
 * that is only needed once a user actually configures an MCP server.
 */
async function loadMcpSdk(): Promise<McpSdkModule> {
	mcpSdkPromise ??= importMcpSdk();
	return await mcpSdkPromise;
}

function applyToolFilter<T extends { name: string }>(
	tools: T[],
	toolFilter: McpServerConfig['toolFilter'],
): T[] {
	if (!toolFilter?.mode || !toolFilter?.tools) {
		return tools;
	}

	const filterSet = new Set(toolFilter.tools);
	if (toolFilter.mode === 'allow') {
		return tools.filter((tool) => filterSet.has(tool.name));
	} else if (toolFilter.mode === 'exclude') {
		return tools.filter((tool) => !filterSet.has(tool.name));
	}

	// Return tools as-is if `mode` is not `'allow' | 'exclude'` for some reason
	return tools;
}

/** Wraps a single MCP SDK Client instance for one server. Not publicly exported. */
export class McpConnection {
	private client: McpClient | undefined;

	private reconnectPromise: Promise<void> | undefined;
	/** Raw names of server tools removed by the tool filter in the last `listTools()`. */
	private excludedToolNames = new Set<string>();

	private config: McpServerConfig;
	private httpFetch: typeof fetch | undefined;

	private connectionPromise: Promise<void> | undefined = undefined;
	private disconnectPromise: Promise<void> | undefined = undefined;
	private closed = false;
	/** Set by the owner's disconnect(); stops a session-loss reconnect from reopening the connection. */
	private disposed = false;

	constructor(config: McpServerConfig) {
		this.config = config;
	}

	async connect(): Promise<void> {
		await this.openConnection(/* isOwnerConnect */ true);
	}

	private async openConnection(isOwnerConnect = false): Promise<void> {
		if (this.connectionPromise !== undefined) {
			return await this.connectionPromise;
		}
		// Starting a fresh connection (the initial connect, or a retry after a
		// prior disconnect cleared `connectionPromise`). Reset the closed
		// flag so a subsequent disconnect() can tear down the new client —
		// otherwise a reconnect after disconnect would leave the new transport
		// open (doDisconnect() no-ops while `closed` is true).
		// Clear `disposed` only on an owner connect() — a session-loss reconnect
		// must NOT clear it, or a concurrent disconnect() loses the race.
		if (isOwnerConnect) this.disposed = false;
		this.closed = false;
		this.disconnectPromise = undefined;
		const connectionPromise = this.doConnect();
		this.connectionPromise = connectionPromise;
		try {
			await connectionPromise;
		} catch (error) {
			if (this.connectionPromise === connectionPromise) this.connectionPromise = undefined;
			throw error;
		}
	}

	private async doConnect(): Promise<void> {
		const sdk = await loadMcpSdk();
		this.httpFetch = this.config.fetch;
		// Custom fetches can manage auth across redirects when no extra headers are configured.
		if (this.config.url && (!this.httpFetch || this.config.headers)) {
			const { createRefreshingAuthFetch } = await import('@n8n/ai-utilities/refreshing-auth-fetch');
			this.httpFetch = createRefreshingAuthFetch({
				baseFetch: this.httpFetch ?? globalThis.fetch,
				initialHeaders: this.config.headers,
			});
		}
		this.client = new sdk.Client({ name: '@n8n/agents', version: '0.1.0' }, { capabilities: {} });
		await this.connectPreferredTransport(sdk);
	}

	private async connectPreferredTransport(sdk: McpSdkModule): Promise<void> {
		const deadline =
			this.config.connectionTimeoutMs === undefined
				? undefined
				: Date.now() + this.config.connectionTimeoutMs;
		try {
			await this.connectWithTransport(this.createTransport(this.config, sdk), deadline);
		} catch (error) {
			// An unconfigured HTTP endpoint may still serve legacy SSE. Retry only when
			// it rejects Streamable HTTP; explicit transport choices never fall back.
			if (
				!this.config.url ||
				this.config.transport !== undefined ||
				!(error instanceof sdk.StreamableHTTPError) ||
				(error.code !== 404 && error.code !== 405)
			) {
				throw error;
			}
			await this.client?.close();
			this.client = new sdk.Client({ name: '@n8n/agents', version: '0.1.0' }, { capabilities: {} });
			await this.connectWithTransport(
				this.createSseTransport(new URL(this.config.url), sdk),
				deadline,
			);
		}
	}

	private async connectWithTransport(transport: McpTransport, deadline?: number): Promise<void> {
		if (!this.client) throw new Error('MCP client not initialized; connect() must be called first');
		const client = this.client;
		const timeoutMs = this.config.connectionTimeoutMs;
		if (timeoutMs === undefined) {
			await client.connect(transport);
			return;
		}
		if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
			throw new Error(
				`MCP server "${this.config.name}": connectionTimeoutMs must be a positive finite number`,
			);
		}
		const remainingMs = deadline === undefined ? timeoutMs : Math.max(0, deadline - Date.now());
		let timeoutId: ReturnType<typeof setTimeout> | undefined;
		try {
			if (remainingMs === 0) {
				throw new Error(
					`MCP server "${this.config.name}": connection timed out after ${timeoutMs}ms`,
				);
			}
			await Promise.race([
				client.connect(transport),
				new Promise<never>((_, reject) => {
					timeoutId = setTimeout(() => {
						reject(
							new Error(
								`MCP server "${this.config.name}": connection timed out after ${timeoutMs}ms`,
							),
						);
					}, remainingMs);
				}),
			]);
		} catch (error) {
			await client.close().catch(() => {});
			throw error;
		} finally {
			if (timeoutId !== undefined) clearTimeout(timeoutId);
		}
	}

	/** List tools from the server, resolving them into BuiltTool instances with prefixed names. */
	async listTools(): Promise<BuiltTool[]> {
		if (!this.client) throw new Error('MCP client not initialized; connect() must be called first');
		const result = await this.client.listTools();
		const descriptors: McpToolDescriptor[] = result.tools.map((tool) => ({
			name: tool.name,
			...(tool.annotations ? { annotations: tool.annotations } : {}),
		}));
		const configured = this.config.configureTools?.(descriptors);
		const toolFilter = configured?.toolFilter ?? this.config.toolFilter;
		const requireApproval = configured?.requireApproval ?? this.config.requireApproval;
		const resolver = new McpToolResolver();
		const filteredRawTools = applyToolFilter(result.tools, toolFilter);
		// Remember what the filter removed so callTool refuses those tools even if a handler
		// was obtained earlier or the model guesses the name.
		const offered = new Set(filteredRawTools.map((tool) => tool.name));
		this.excludedToolNames = new Set(
			result.tools.map((tool) => tool.name).filter((name) => !offered.has(name)),
		);
		const tools = resolver.resolve(this, filteredRawTools);
		return tools.map((t) =>
			t.suspendSchema || !this.shouldRequireToolApproval(t, requireApproval)
				? t
				: (this.config.wrapApproval?.(t) ?? wrapToolForApproval(t, { requireApproval: true })),
		);
	}

	/**
	 * Returns true when a resolved tool should be wrapped with an approval gate.
	 *
	 * A tool needs approval when either:
	 * - `config.requireApproval` is `true` (all tools on this server), OR
	 * - `config.requireApproval` is a string array that includes the tool's original (un-prefixed) name.
	 */
	private shouldRequireToolApproval(
		tool: BuiltTool,
		requireApproval: McpRequireApproval | undefined,
	): boolean {
		if (requireApproval === true) return true;

		if (Array.isArray(requireApproval) && requireApproval.length > 0) {
			const originalName = tool.mcpToolName ?? tool.name;
			return requireApproval.includes(originalName);
		}

		return false;
	}

	async callTool(
		name: string,
		args: Record<string, unknown>,
		options?: { abortSignal?: AbortSignal; modelToolName?: string },
	): Promise<McpCallToolResult> {
		if (!this.client) throw new Error('MCP client not initialized; connect() must be called first');
		if (this.excludedToolNames.has(name)) {
			throw new Error(`MCP tool "${name}" is blocked for server "${this.config.name}"`);
		}
		const sdk = await loadMcpSdk();
		const invoke = async (client: McpClient) =>
			(await client.callTool({ name, arguments: args }, sdk.CallToolResultSchema, {
				...(options?.abortSignal ? { signal: options.abortSignal } : {}),
				...(this.config.callTimeoutMs !== undefined ? { timeout: this.config.callTimeoutMs } : {}),
				// Reset the SDK's 60s idle timeout on progress notifications so a
				// long-running MCP call that streams progress stays alive, while
				// a stalled call (no progress) dies at the idle deadline.
				resetTimeoutOnProgress: true,
			})) as McpCallToolResult;
		try {
			// A session-loss reconnect that failed (say, the server was still starting) left no
			// open connection; open one now instead of failing every later call with "Not connected".
			if (this.config.url && !this.disposed && this.connectionPromise === undefined) {
				await this.openConnection();
				// The owner closed us while the transport was opening: close it instead of leaking it.
				if (this.disposed) {
					await this.client?.close().catch(() => {});
					this.connectionPromise = undefined;
					this.closed = true;
					throw new Error('MCP connection was closed');
				}
			}
			const client = this.client;
			let result: McpCallToolResult;
			try {
				result = await invoke(client);
			} catch (error) {
				// A Streamable HTTP server that restarted no longer knows our session and answers
				// its id with 404. The call never ran there, so rebuild the connection and send it
				// once more instead of failing every later call until n8n restarts.
				if (!this.config.url || !(error instanceof sdk.StreamableHTTPError) || error.code !== 404)
					throw error;
				await this.reconnectAfterSessionLoss(client, error);
				if (!this.client) throw error;
				result = await invoke(this.client);
			}
			await this.notifyToolCallSettled({
				toolName: name,
				...(options?.modelToolName !== undefined && { modelToolName: options.modelToolName }),
				success: result.isError !== true,
			});
			return result;
		} catch (error) {
			await this.notifyToolCallSettled({
				toolName: name,
				...(options?.modelToolName !== undefined && { modelToolName: options.modelToolName }),
				success: false,
			});
			throw error;
		}
	}

	private async reconnectAfterSessionLoss(failedClient: McpClient, error: unknown): Promise<void> {
		// Calls that failed together share one reconnect; a call that failed on a client
		// another call has already replaced just retries on the new one.
		if (this.reconnectPromise) return await this.reconnectPromise;
		if (this.client !== failedClient) return;
		const reconnect = (async () => {
			await this.closeConnection();
			if (this.disposed) throw error;
			await this.openConnection();
			// The owner closed us while the new transport was opening: close it instead of leaking it.
			if (this.disposed) {
				await this.client?.close().catch(() => {});
				this.connectionPromise = undefined;
				this.closed = true;
				throw error;
			}
		})();
		this.reconnectPromise = reconnect;
		try {
			await reconnect;
		} finally {
			if (this.reconnectPromise === reconnect) this.reconnectPromise = undefined;
		}
	}

	private async notifyToolCallSettled(event: McpToolCallSettledEvent): Promise<void> {
		try {
			await this.config.onToolCallSettled?.(event);
		} catch (error) {
			console.error(`MCP tool call observer error for server "${this.config.name}":`, error);
		}
	}

	async disconnect(): Promise<void> {
		this.disposed = true;
		await this.closeConnection();
	}

	private async closeConnection(): Promise<void> {
		if (this.disconnectPromise) return await this.disconnectPromise;
		const promise = this.doDisconnect();
		this.disconnectPromise = promise;
		return await promise.finally(() => {
			if (this.disconnectPromise === promise) this.disconnectPromise = undefined;
		});
	}

	private async doDisconnect(): Promise<void> {
		if (this.closed) return;
		if (this.client) await this.client.close();
		this.connectionPromise = undefined;
		this.closed = true;
	}

	get name(): string {
		return this.config.name;
	}

	/**
	 * Returns true when this server's config declares per-server approval requirements
	 * without requiring a network connection.
	 */
	declaresApproval(): boolean {
		const { configureTools, configureToolsNonInterrupting, requireApproval } = this.config;
		return (
			(configureTools !== undefined && !configureToolsNonInterrupting) ||
			requireApproval === true ||
			(Array.isArray(requireApproval) && requireApproval.length > 0)
		);
	}

	private createTransport(config: McpServerConfig, sdk: McpSdkModule): McpTransport {
		if (config.command) {
			return new sdk.StdioClientTransport({
				command: config.command,
				args: config.args,
				env: config.env,
			});
		} else if (config.url) {
			const url = new URL(config.url);

			if (config.transport === 'sse') return this.createSseTransport(url, sdk);
			return new sdk.StreamableHTTPClientTransport(url, {
				fetch: this.httpFetch,
				redirectPolicy: 'follow',
			});
		}
		throw new Error(`MCP server "${config.name}": provide either "url" or "command"`);
	}

	private createSseTransport(url: URL, sdk: McpSdkModule): McpTransport {
		return new sdk.SSEClientTransport(url, {
			fetch: this.httpFetch,
			eventSourceInit: { fetch: this.httpFetch },
			redirectPolicy: 'follow',
		});
	}
}
