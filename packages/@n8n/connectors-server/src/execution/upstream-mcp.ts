import {
	type OAuthClientProvider,
	UnauthorizedError,
} from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
	type CallToolResult,
	CallToolResultSchema,
	type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import type { McpBinding } from '@n8n/connectors-manifest';

import { ReauthorizationRequiredError } from '../auth/upstream-oauth-client';
import { ToolError, errorMessage } from '../errors';
import { type ConnectionAuth, renderAuth } from './http-client';

const TOOL_LIST_TTL_MS = 5 * 60 * 1000;

/** How n8n Connectors signs in to an upstream MCP server. */
export type UpstreamCredentials =
	| { type: 'apiKey'; auth: ConnectionAuth }
	| { type: 'oauth'; provider: OAuthClientProvider };

interface PoolEntry {
	client: Promise<Client>;
	tools?: { list: Tool[]; expiresAt: number };
}

/** The user must sign in to the service again. The message tells the agent what to do. */
export class UpstreamSignInError extends ToolError {}

function upstreamError(prefix: string, error: unknown): ToolError {
	if (error instanceof ReauthorizationRequiredError || error instanceof UnauthorizedError) {
		return new UpstreamSignInError(`${prefix}: the sign-in expired. The user must connect again.`);
	}
	return new ToolError(`${prefix}: ${errorMessage(error)}`);
}

/**
 * Keeps one MCP client for each connection and upstream server. For API keys, the cache
 * key includes the connection's encrypted data, so a changed credential gets a new client.
 * OAuth clients read and refresh their tokens through the provider.
 */
export class UpstreamMcpPool {
	private readonly entries = new Map<string, PoolEntry>();

	private async connect(binding: McpBinding, credentials: UpstreamCredentials): Promise<Client> {
		const url = new URL(binding.url);
		const headers: Record<string, string> = { 'User-Agent': 'n8n-connectors' };
		if (credentials.type === 'apiKey') {
			const injected = renderAuth(credentials.auth);
			for (const [name, value] of Object.entries(injected.query)) url.searchParams.set(name, value);
			Object.assign(headers, injected.headers);
		}
		const transport = new StreamableHTTPClientTransport(url, {
			requestInit: { headers },
			...(credentials.type === 'oauth' ? { authProvider: credentials.provider } : {}),
		});
		const client = new Client({ name: 'n8n-connectors', version: '0.1.0' });
		await client.connect(transport);
		return client;
	}

	private entry(key: string, binding: McpBinding, credentials: UpstreamCredentials): PoolEntry {
		let entry = this.entries.get(key);
		if (!entry) {
			const client = this.connect(binding, credentials);
			// Drop a failed connection, so the next call tries again.
			client.catch(() => this.entries.delete(key));
			entry = { client };
			this.entries.set(key, entry);
		}
		return entry;
	}

	async listTools(
		key: string,
		binding: McpBinding,
		credentials: UpstreamCredentials,
	): Promise<Tool[]> {
		const entry = this.entry(key, binding, credentials);
		if (entry.tools && entry.tools.expiresAt > Date.now()) return entry.tools.list;
		try {
			const client = await entry.client;
			const tools: Tool[] = [];
			let cursor: string | undefined;
			do {
				const page = await client.listTools(cursor ? { cursor } : undefined);
				tools.push(...page.tools);
				cursor = page.nextCursor;
			} while (cursor);
			entry.tools = { list: tools, expiresAt: Date.now() + TOOL_LIST_TTL_MS };
			return tools;
		} catch (error) {
			this.entries.delete(key);
			throw upstreamError('The upstream MCP server is not available', error);
		}
	}

	async callTool(
		key: string,
		binding: McpBinding,
		credentials: UpstreamCredentials,
		name: string,
		args: Record<string, unknown>,
	): Promise<CallToolResult> {
		const entry = this.entry(key, binding, credentials);
		try {
			const client = await entry.client;
			const parsed = CallToolResultSchema.safeParse(
				await client.callTool({ name, arguments: args }),
			);
			if (!parsed.success) throw new Error('The upstream server returned an unexpected result');
			return parsed.data;
		} catch (error) {
			this.entries.delete(key);
			throw upstreamError(`The upstream MCP tool "${name}" failed`, error);
		}
	}

	/** Forgets the client of a connection, for example after it signed in again. */
	forget(key: string) {
		const entry = this.entries.get(key);
		this.entries.delete(key);
		void entry?.client.then(async (client) => await client.close()).catch(() => {});
	}

	async closeAll() {
		const clients = [...this.entries.values()].map(async (entry) => await entry.client);
		this.entries.clear();
		await Promise.allSettled(clients.map(async (client) => await (await client).close()));
	}
}
