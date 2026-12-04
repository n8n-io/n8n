/**
 * Unit-style tests for McpConnection.listTools() approval wrapping.
 *
 * These tests use a real in-process MCP SSE server but do NOT require an LLM.
 * They verify that the `requireApproval` field on McpServerConfig correctly
 * wraps the appropriate tools with a suspend/resume approval gate.
 *
 * Tool names from the test server: echo, add, image (prefixed: tools_echo, tools_add, tools_image).
 */
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import http from 'http';
import { setTimeout as delay } from 'timers/promises';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { startSseServer, type TestServer } from './mcp-server-helpers';
import { McpConnection } from '../../runtime/mcp/mcp-connection';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Returns true when the tool has been wrapped with an approval gate (has a suspendSchema). */
function isApprovalWrapped(tool: { suspendSchema?: unknown }): boolean {
	return tool.suspendSchema !== undefined;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('McpConnection.listTools() — requireApproval config', () => {
	let server: TestServer;
	let connection: McpConnection | undefined;

	beforeAll(async () => {
		server = await startSseServer();
	});

	afterAll(async () => {
		await server.close();
	});

	afterEach(async () => {
		if (connection) {
			await connection.disconnect();
			connection = undefined;
		}
	});

	// -----------------------------------------------------------------------
	// no approval
	// -----------------------------------------------------------------------

	it('does not wrap any tools when requireApproval is not set', async () => {
		connection = new McpConnection({ name: 'tools', url: server.url });
		await connection.connect();
		const tools = await connection.listTools();

		expect(tools.length).toBeGreaterThan(0);
		expect(tools.every((t) => !isApprovalWrapped(t))).toBe(true);
	});

	it('does not wrap any tools when requireApproval is false', async () => {
		connection = new McpConnection({ name: 'tools', url: server.url, requireApproval: false });
		await connection.connect();
		const tools = await connection.listTools();

		expect(tools.every((t) => !isApprovalWrapped(t))).toBe(true);
	});

	it('does not wrap any tools when requireApproval is an empty array', async () => {
		connection = new McpConnection({ name: 'tools', url: server.url, requireApproval: [] });
		await connection.connect();
		const tools = await connection.listTools();

		expect(tools.every((t) => !isApprovalWrapped(t))).toBe(true);
	});

	// -----------------------------------------------------------------------
	// requireApproval: true — all tools
	// -----------------------------------------------------------------------

	it('wraps all tools when requireApproval: true in server config', async () => {
		connection = new McpConnection({ name: 'tools', url: server.url, requireApproval: true });
		await connection.connect();
		const tools = await connection.listTools();

		expect(tools.length).toBeGreaterThan(0);
		expect(tools.every((t) => isApprovalWrapped(t))).toBe(true);
	});

	// -----------------------------------------------------------------------
	// requireApproval: string[] — selective tools
	// -----------------------------------------------------------------------

	it('wraps only the listed tool when requireApproval names a single tool', async () => {
		connection = new McpConnection({
			name: 'tools',
			url: server.url,
			requireApproval: ['echo'],
		});
		await connection.connect();
		const tools = await connection.listTools();

		const echo = tools.find((t) => t.name === 'tools_echo');
		const add = tools.find((t) => t.name === 'tools_add');
		const image = tools.find((t) => t.name === 'tools_image');

		expect(echo).toBeDefined();
		expect(add).toBeDefined();
		expect(image).toBeDefined();

		expect(isApprovalWrapped(echo!)).toBe(true);
		expect(isApprovalWrapped(add!)).toBe(false);
		expect(isApprovalWrapped(image!)).toBe(false);
	});

	it('wraps multiple listed tools when requireApproval names several tools', async () => {
		connection = new McpConnection({
			name: 'tools',
			url: server.url,
			requireApproval: ['echo', 'add'],
		});
		await connection.connect();
		const tools = await connection.listTools();

		const echo = tools.find((t) => t.name === 'tools_echo');
		const add = tools.find((t) => t.name === 'tools_add');
		const image = tools.find((t) => t.name === 'tools_image');

		expect(isApprovalWrapped(echo!)).toBe(true);
		expect(isApprovalWrapped(add!)).toBe(true);
		expect(isApprovalWrapped(image!)).toBe(false);
	});

	it('does not wrap tools that are not in the requireApproval list', async () => {
		connection = new McpConnection({
			name: 'tools',
			url: server.url,
			requireApproval: ['image'],
		});
		await connection.connect();
		const tools = await connection.listTools();

		const echo = tools.find((t) => t.name === 'tools_echo');
		const add = tools.find((t) => t.name === 'tools_add');
		const image = tools.find((t) => t.name === 'tools_image');

		expect(isApprovalWrapped(echo!)).toBe(false);
		expect(isApprovalWrapped(add!)).toBe(false);
		expect(isApprovalWrapped(image!)).toBe(true);
	});

	it('ignores the removed legacy global flag and only uses server approval config', async () => {
		type LegacyMcpConnectionConstructor = new (
			config: ConstructorParameters<typeof McpConnection>[0],
			legacyGlobalApproval: boolean,
		) => McpConnection;
		const LegacyMcpConnection = McpConnection as unknown as LegacyMcpConnectionConstructor;

		connection = new LegacyMcpConnection(
			{ name: 'tools', url: server.url, requireApproval: ['echo'] },
			true,
		);
		await connection.connect();
		const tools = await connection.listTools();

		const echo = tools.find((t) => t.name === 'tools_echo');
		const add = tools.find((t) => t.name === 'tools_add');
		const image = tools.find((t) => t.name === 'tools_image');

		expect(isApprovalWrapped(echo!)).toBe(true);
		expect(isApprovalWrapped(add!)).toBe(false);
		expect(isApprovalWrapped(image!)).toBe(false);
	});

	it('wraps all tools when config.requireApproval: true', async () => {
		connection = new McpConnection({ name: 'tools', url: server.url, requireApproval: true });
		await connection.connect();
		const tools = await connection.listTools();

		expect(tools.every((t) => isApprovalWrapped(t))).toBe(true);
	});

	// -----------------------------------------------------------------------
	// prefix stripping — server name used as prefix
	// -----------------------------------------------------------------------

	it('matches tool names without prefix when requireApproval contains un-prefixed names', async () => {
		// The server is named 'srv'; tools will be 'srv_echo', 'srv_add', 'srv_image'.
		// requireApproval uses the un-prefixed original names.
		connection = new McpConnection({ name: 'srv', url: server.url, requireApproval: ['echo'] });
		await connection.connect();
		const tools = await connection.listTools();

		const echo = tools.find((t) => t.name === 'srv_echo');
		const add = tools.find((t) => t.name === 'srv_add');

		expect(isApprovalWrapped(echo!)).toBe(true);
		expect(isApprovalWrapped(add!)).toBe(false);
	});
});

// ---------------------------------------------------------------------------
// Disconnect idempotency
// ---------------------------------------------------------------------------

type McpConnectionInternals = { client: { close(): Promise<void> } };

describe('McpConnection.disconnect() — idempotency', () => {
	let server: TestServer;

	beforeAll(async () => {
		server = await startSseServer();
	});

	afterAll(async () => {
		await server.close();
	});

	it('does not throw and does not call client.close() again when disconnect is called on an already-closed connection', async () => {
		const conn = new McpConnection({ name: 'tools', url: server.url });
		await conn.connect();

		const clientClose = vi
			.spyOn((conn as unknown as McpConnectionInternals).client, 'close')
			.mockResolvedValue(undefined);

		await conn.disconnect();
		await conn.disconnect();

		expect(clientClose).toHaveBeenCalledTimes(1);
	});

	it('does not throw and calls client.close() exactly once when disconnect is called concurrently', async () => {
		const conn = new McpConnection({ name: 'tools', url: server.url });
		await conn.connect();

		const clientClose = vi
			.spyOn((conn as unknown as McpConnectionInternals).client, 'close')
			.mockResolvedValue(undefined);

		await Promise.all([conn.disconnect(), conn.disconnect()]);

		expect(clientClose).toHaveBeenCalledTimes(1);
	});
});

describe('McpConnection.callTool() — progress timeout', () => {
	it.each([
		{ transport: 'streamableHttp' as const, reportProgress: true, abort: false, stall: false },
		{ transport: 'streamableHttp' as const, reportProgress: true, abort: false, stall: true },
		{ transport: 'streamableHttp' as const, reportProgress: true, abort: true, stall: false },
		{ transport: 'streamableHttp' as const, reportProgress: false, abort: false, stall: false },
		{ transport: 'sse' as const, reportProgress: true, abort: false, stall: false },
		{ transport: 'sse' as const, reportProgress: false, abort: false, stall: false },
	])(
		'handles a long call over $transport with progress=$reportProgress abort=$abort stall=$stall',
		async ({ transport: transportType, reportProgress, abort, stall }) => {
			const cleanup = new AbortController();
			const caller = new AbortController();
			const handlers: Array<Promise<void>> = [];
			let receivedProgress = false;
			let progressToken: string | number | undefined;
			// oxlint-disable-next-line typescript/no-deprecated -- Test the supported SSE compatibility path.
			let sseTransport: SSEServerTransport | undefined;
			const httpServer = http.createServer(async (req, res) => {
				if (transportType === 'sse' && req.method === 'POST') {
					await sseTransport?.handlePostMessage(req, res);
					return;
				}
				const server = new McpServer({ name: 'progress-test', version: '1.0.0' });
				server.registerTool(
					'slow',
					{ inputSchema: { reportProgress: z.boolean() } },
					async (args, extra) => {
						let finishHandler!: () => void;
						handlers.push(
							new Promise<void>((resolve) => {
								finishHandler = resolve;
							}),
						);
						try {
							progressToken = extra._meta?.progressToken;
							for (let progress = 1; progress <= 5; progress++) {
								await delay(100, undefined, { signal: cleanup.signal });
								if (args.reportProgress && extra._meta?.progressToken !== undefined) {
									await extra.sendNotification({
										method: 'notifications/progress',
										params: { progressToken: extra._meta.progressToken, progress, total: 5 },
									});
									if (stall) await delay(1000, undefined, { signal: cleanup.signal });
								}
							}
							return { content: [{ type: 'text', text: 'done' }] };
						} finally {
							finishHandler();
						}
					},
				);
				if (transportType === 'sse') {
					// oxlint-disable-next-line typescript/no-deprecated -- Test the supported SSE compatibility path.
					sseTransport = new SSEServerTransport('/message', res);
					await server.connect(sseTransport);
				} else {
					const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
					await server.connect(transport);
					await transport.handleRequest(req, res);
				}
			});
			await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
			const { port } = httpServer.address() as { port: number };
			const callTimeoutMs = 300;
			const connection = new McpConnection({
				name: 'progress',
				url: `http://127.0.0.1:${port}/${transportType === 'sse' ? 'sse' : 'mcp'}`,
				transport: transportType,
				callTimeoutMs,
			});
			try {
				await connection.connect();
				const client = (connection as unknown as { client: Client }).client;
				const originalCallTool = client.callTool.bind(client);
				vi.spyOn(client, 'callTool').mockImplementation(async (params, schema, options) => {
					const onprogress = options?.onprogress;
					if (options && onprogress) {
						options = {
							...options,
							onprogress: (progress) => {
								receivedProgress = true;
								onprogress(progress);
								if (abort) caller.abort();
							},
						};
					}
					return await originalCallTool(params, schema, options);
				});
				const startedAt = performance.now();
				const call = connection.callTool(
					'slow',
					{ reportProgress },
					{ abortSignal: caller.signal },
				);
				if (abort) {
					await expect(call).rejects.toMatchObject({
						code: -32001,
						message: expect.stringMatching(/AbortError/),
					});
					expect(receivedProgress).toBe(true);
				} else if (stall) {
					await expect(call).rejects.toMatchObject({
						code: -32001,
						message: expect.stringMatching(/timed out/i),
					});
					expect(performance.now() - startedAt).toBeGreaterThanOrEqual(callTimeoutMs);
					expect(receivedProgress).toBe(true);
				} else if (reportProgress) {
					await expect(call).resolves.toMatchObject({ content: [{ type: 'text', text: 'done' }] });
				} else {
					await expect(call).rejects.toThrow(/timed out/i);
				}
				expect(progressToken).toBeDefined();
			} finally {
				cleanup.abort();
				await connection.disconnect();
				await Promise.all(handlers);
				httpServer.closeAllConnections();
				await new Promise<void>((resolve) => httpServer.close(() => resolve()));
			}
		},
	);
});
