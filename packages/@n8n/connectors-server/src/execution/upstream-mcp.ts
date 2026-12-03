import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
	type CallToolResult,
	CallToolResultSchema,
	type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import type { McpBinding } from '@n8n/connectors-manifest';

import { ToolError, errorMessage } from '../errors';
import { type ConnectionAuth, renderAuth } from './http-client';

const TOOL_LIST_TTL_MS = 5 * 60 * 1000;

interface PoolEntry {
	client: Promise<Client>;
	tools?: { list: Tool[]; expiresAt: number };
}

/**
 * Keeps one MCP client for each connection and upstream server. The cache key
 * includes the connection's encrypted data, so a changed credential gets a new client.
 */
export class UpstreamMcpPool {
	private readonly entries = new Map<string, PoolEntry>();

	private async connect(binding: McpBinding, auth: ConnectionAuth): Promise<Client> {
		const injected = renderAuth(auth);
		const url = new URL(binding.url);
		for (const [name, value] of Object.entries(injected.query)) url.searchParams.set(name, value);
		const transport = new StreamableHTTPClientTransport(url, {
			requestInit: { headers: { 'User-Agent': 'n8n-connectors', ...injected.headers } },
		});
		const client = new Client({ name: 'n8n-connectors', version: '0.1.0' });
		await client.connect(transport);
		return client;
	}

	private entry(key: string, binding: McpBinding, auth: ConnectionAuth): PoolEntry {
		let entry = this.entries.get(key);
		if (!entry) {
			const client = this.connect(binding, auth);
			// Drop a failed connection, so the next call tries again.
			client.catch(() => this.entries.delete(key));
			entry = { client };
			this.entries.set(key, entry);
		}
		return entry;
	}

	async listTools(key: string, binding: McpBinding, auth: ConnectionAuth): Promise<Tool[]> {
		const entry = this.entry(key, binding, auth);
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
			throw new ToolError(`The upstream MCP server is not available: ${errorMessage(error)}`);
		}
	}

	async callTool(
		key: string,
		binding: McpBinding,
		auth: ConnectionAuth,
		name: string,
		args: Record<string, unknown>,
	): Promise<CallToolResult> {
		const entry = this.entry(key, binding, auth);
		try {
			const client = await entry.client;
			const parsed = CallToolResultSchema.safeParse(
				await client.callTool({ name, arguments: args }),
			);
			if (!parsed.success) throw new Error('The upstream server returned an unexpected result');
			return parsed.data;
		} catch (error) {
			this.entries.delete(key);
			throw new ToolError(`The upstream MCP tool "${name}" failed: ${errorMessage(error)}`);
		}
	}

	async closeAll() {
		const clients = [...this.entries.values()].map(async (entry) => await entry.client);
		this.entries.clear();
		await Promise.allSettled(clients.map(async (client) => await (await client).close()));
	}
}
