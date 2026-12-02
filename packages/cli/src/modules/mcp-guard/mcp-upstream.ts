import { OperationalError } from '@n8n/errors';
import https from 'node:https';
import http from 'node:http';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
	CallToolResultSchema,
	ListToolsResultSchema,
	type CallToolResult,
	type Tool,
} from '@modelcontextprotocol/sdk/types.js';

export interface McpCaller {
	listTools(): Promise<Tool[]>;
	callTool(name: string, args: Record<string, unknown>): Promise<CallToolResult>;
}

// One short-lived MCP client session per operation. No state is kept.
export function createMcpCaller(
	url: string,
	bearer: string,
	extraHeaders: Record<string, string> = {},
): McpCaller {
	const withClient = async <T>(fn: (c: Client) => Promise<T>): Promise<T> => {
		const client = new Client({ name: 'mcp-guard', version: '0.1.0' });
		const transport = new StreamableHTTPClientTransport(new URL(url), {
			requestInit: { headers: { Authorization: `Bearer ${bearer}`, ...extraHeaders } },
			// Node fetch ignores a Host override. Use http.request when one is set.
			...(extraHeaders.Host ? { fetch: hostFetch } : {}),
		});
		await client.connect(transport);
		try {
			return await fn(client);
		} finally {
			await client.close().catch(() => {});
		}
	};
	return {
		listTools: async () => await withClient(async (c) => (await c.listTools()).tools),
		callTool: async (name, args) =>
			await withClient(async (c) => {
				const res = await c.callTool({ name, arguments: args });
				return CallToolResultSchema.parse(res);
			}),
	};
}

/** A gym request that gets no answer in this time fails. */
const GYM_REQUEST_TIMEOUT_MS = 120_000;

// The gym keeps no session. Its answer to the `initialized` notification takes about 4 s, and a
// client session sends one for each call. So each call goes out as one plain JSON-RPC request.
export function createStatelessMcpCaller(
	url: string,
	bearer: string,
	extraHeaders: Record<string, string> = {},
): McpCaller {
	let nextId = 1;
	const request = async (method: string, params: Record<string, unknown>) => {
		const res = await hostFetch(url, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				accept: 'application/json, text/event-stream',
				Authorization: `Bearer ${bearer}`,
				...extraHeaders,
			},
			body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
			signal: AbortSignal.timeout(GYM_REQUEST_TIMEOUT_MS),
		});
		const text = await res.text();
		if (!res.ok) throw new OperationalError(`HTTP ${res.status}: ${text.slice(0, 300)}`);
		const message = parseRpcMessage(text);
		if (message.error) throw new OperationalError(message.error.message ?? 'MCP request failed');
		return message.result;
	};
	return {
		listTools: async () => {
			const result = await request('tools/list', {});
			return ListToolsResultSchema.parse(result).tools;
		},
		callTool: async (name, args) =>
			CallToolResultSchema.parse(await request('tools/call', { name, arguments: args })),
	};
}

interface RpcMessage {
	result?: unknown;
	error?: { message?: string };
}

/** The answer is a JSON body, or an event stream with the JSON in its last `data:` line. */
function parseRpcMessage(text: string): RpcMessage {
	const trimmed = text.trim();
	const json = trimmed.startsWith('{')
		? trimmed
		: trimmed
				.split('\n')
				.filter((line) => line.startsWith('data:'))
				.map((line) => line.slice(5).trim())
				.pop();
	if (!json) throw new OperationalError('The MCP answer has no message.');
	return JSON.parse(json) as RpcMessage;
}

const hostFetch: typeof fetch = async (input, init) => {
	const url = new URL(input instanceof Request ? input.url : String(input));
	const headers: Record<string, string> = {};
	new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
	// The gym serves one connection at a time. An idle keep-alive connection of ours would block
	// every new connection until it times out, so each request closes its connection.
	headers.connection = 'close';
	const body = typeof init?.body === 'string' ? init.body : undefined;
	return await new Promise<Response>((resolve, reject) => {
		const req = (url.protocol === 'https:' ? https : http).request(
			{
				host: url.hostname,
				port: url.port,
				path: url.pathname + url.search,
				method: init?.method ?? 'GET',
				headers,
			},
			(res) => {
				const out = new Headers();
				for (const [k, v] of Object.entries(res.headers)) {
					if (typeof v === 'string') out.set(k, v);
				}
				const noBody = res.statusCode === 202 || res.statusCode === 204;
				// Buffer the body. The gym answers each call with one finite response.
				const chunks: Buffer[] = [];
				res.on('data', (chunk: Buffer) => chunks.push(chunk));
				res.on('error', reject);
				res.on('end', () => {
					resolve(
						new Response(noBody ? null : new Uint8Array(Buffer.concat(chunks)), {
							status: res.statusCode ?? 500,
							headers: out,
						}),
					);
				});
			},
		);
		req.on('error', reject);
		init?.signal?.addEventListener('abort', () => req.destroy());
		req.end(body);
	});
};
