import { compileMcpToolPermissions } from '@n8n/ai-utilities/agent-config';

import { McpClient } from '../../sdk/mcp-client';
import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import { McpConnection } from '../mcp/mcp-connection';
import { executeTool } from '../tools/tool-adapter';

const sseCtor = vi.fn();
const streamableHttpCtor = vi.fn();
const stdioCtor = vi.fn();

const clientConnect = vi.fn().mockResolvedValue(undefined);
const clientListTools = vi.fn().mockResolvedValue({
	tools: [
		{ name: 'echo', description: '', inputSchema: { type: 'object' } },
		{ name: 'add', description: '', inputSchema: { type: 'object' } },
		{ name: 'subtract', description: '', inputSchema: { type: 'object' } },
	],
});
const clientCallTool = vi.fn().mockResolvedValue({ content: [] });
const clientClose = vi.fn().mockResolvedValue(undefined);

class FakeClient {
	connect = clientConnect;
	listTools = clientListTools;
	callTool = clientCallTool;
	close = clientClose;
}

vi.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
	Client: vi.fn(function () {
		return new FakeClient();
	}),
}));

vi.mock('@modelcontextprotocol/sdk/client/sse.js', async (importOriginal) => ({
	...(await importOriginal()),
	SSEClientTransport: vi.fn(function (url: URL, options: unknown) {
		sseCtor(url, options);
		return { type: 'sse', url, options };
	}),
}));

vi.mock('@modelcontextprotocol/sdk/client/stdio.js', () => ({
	StdioClientTransport: vi.fn(function (options: unknown) {
		stdioCtor(options);
		return { type: 'stdio', options };
	}),
}));

vi.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', async (importOriginal) => ({
	...(await importOriginal()),
	StreamableHTTPClientTransport: vi.fn(function (url: URL, options: unknown) {
		streamableHttpCtor(url, options);
		return { type: 'streamableHttp', url, options };
	}),
}));

vi.mock('@modelcontextprotocol/sdk/types.js', () => ({
	CallToolResultSchema: {},
}));

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('McpConnection — custom fetch forwarding', () => {
	beforeEach(() => {
		sseCtor.mockClear();
		streamableHttpCtor.mockClear();
		stdioCtor.mockClear();
		clientConnect.mockReset().mockResolvedValue(undefined);
		clientClose.mockReset().mockResolvedValue(undefined);
		clientListTools.mockClear();
	});

	it('forwards `fetch` to StreamableHTTPClientTransport when provided', async () => {
		const customFetch = vi.fn();
		const conn = new McpConnection({
			name: 's1',
			url: 'https://example.test/mcp',
			transport: 'streamableHttp',
			fetch: customFetch as unknown as typeof fetch,
		});

		await conn.connect();

		expect(streamableHttpCtor).toHaveBeenCalledTimes(1);
		const [, options] = streamableHttpCtor.mock.calls[0] as [URL, { fetch?: typeof fetch }];
		expect(options.fetch).toBe(customFetch);
	});

	it('uses Streamable HTTP for an unconfigured URL', async () => {
		const conn = new McpConnection({ name: 'default', url: 'https://example.test/mcp' });
		await conn.connect();
		expect(streamableHttpCtor).toHaveBeenCalledTimes(1);
		expect(sseCtor).not.toHaveBeenCalled();
	});

	it('retries a legacy SSE endpoint when Streamable HTTP is unsupported', async () => {
		const { StreamableHTTPError } = await import(
			'@modelcontextprotocol/sdk/client/streamableHttp.js'
		);
		clientConnect.mockRejectedValueOnce(new StreamableHTTPError(404, 'Not found'));
		const conn = new McpConnection({ name: 'legacy', url: 'https://example.test/sse' });
		await conn.connect();
		expect(streamableHttpCtor).toHaveBeenCalledTimes(1);
		expect(sseCtor).toHaveBeenCalledTimes(1);
		expect(clientClose).toHaveBeenCalled();
	});

	it('shares the connection timeout with the SSE retry', async () => {
		const { StreamableHTTPError } = await import(
			'@modelcontextprotocol/sdk/client/streamableHttp.js'
		);
		vi.useFakeTimers();
		try {
			clientConnect
				.mockImplementationOnce(async () => {
					await new Promise((resolve) => setTimeout(resolve, 90));
					throw new StreamableHTTPError(404, 'Not found');
				})
				.mockImplementationOnce(async () => await new Promise<void>(() => {}));
			const conn = new McpConnection({
				name: 'legacy',
				url: 'https://example.test/sse',
				connectionTimeoutMs: 100,
			});

			const connecting = conn.connect();
			await vi.advanceTimersByTimeAsync(90);
			expect(sseCtor).toHaveBeenCalledTimes(1);
			const timedOut = expect(connecting).rejects.toThrow('connection timed out after 100ms');
			await vi.advanceTimersByTimeAsync(10);
			await timedOut;
			expect(clientConnect).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it('forwards `fetch` to SSEClientTransport and to its eventSourceInit when provided', async () => {
		const customFetch = vi.fn();
		const conn = new McpConnection({
			name: 's2',
			url: 'https://example.test/mcp',
			transport: 'sse',
			fetch: customFetch as unknown as typeof fetch,
		});

		await conn.connect();

		expect(sseCtor).toHaveBeenCalledTimes(1);
		const [, options] = sseCtor.mock.calls[0] as [
			URL,
			{ fetch?: typeof fetch; eventSourceInit?: { fetch?: typeof fetch } },
		];
		expect(options.fetch).toBe(customFetch);
		expect(options.eventSourceInit?.fetch).toBe(customFetch);
	});

	it('uses a redirect-aware fetch for SSE when no custom fetch is provided', async () => {
		const conn = new McpConnection({
			name: 's3',
			url: 'https://example.test/mcp',
			transport: 'sse',
		});

		await conn.connect();

		expect(sseCtor).toHaveBeenCalledTimes(1);
		const [, options] = sseCtor.mock.calls[0] as [
			URL,
			{ fetch?: typeof fetch; eventSourceInit?: { fetch?: typeof fetch } },
		];
		expect(options.fetch).toEqual(expect.any(Function));
		expect(options.eventSourceInit?.fetch).toBe(options.fetch);
	});
});

describe('McpClient — connection failure handling', () => {
	beforeEach(() => {
		clientConnect.mockReset();
		clientListTools.mockReset();
		clientClose.mockReset();
	});

	it('skips a failing server, records the failure, and keeps the run going', async () => {
		clientConnect.mockRejectedValueOnce(
			new TypeError('fetch failed', {
				cause: new Error('The request was blocked because it resolves to a restricted IP address'),
			}),
		);

		const client = new McpClient([
			{
				name: 'custom_mcp',
				url: 'http://localhost:5678/mcp/my-mcp-server',
				transport: 'streamableHttp',
			},
		]);

		// The run is NOT aborted — listTools resolves with an empty tool list
		// (the failing server contributed nothing).
		const tools = await client.listTools();
		expect(tools).toEqual([]);

		// The failure is recorded with the nested cause flattened in.
		expect(client.getConnectionFailures()).toEqual([
			{
				server: 'custom_mcp',
				error:
					'fetch failed. The request was blocked because it resolves to a restricted IP address',
			},
		]);
	});

	it('invokes onConnectionFailed for each failing server', async () => {
		clientConnect.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('boom'));

		clientListTools.mockResolvedValueOnce({
			tools: [{ name: 'echo', description: '', inputSchema: { type: 'object' } }],
		});

		const onConnectionFailed = vi.fn();
		const client = new McpClient([
			{
				name: 'ok_server',
				url: 'https://example.test/mcp',
				transport: 'streamableHttp',
				onConnectionFailed,
			},
			{
				name: 'bad_server',
				url: 'https://example.test/mcp',
				transport: 'streamableHttp',
				onConnectionFailed,
			},
		]);

		const tools = await client.listTools();

		// Tools from the healthy server survive.
		expect(tools.map((t) => t.name)).toEqual(['ok_server_echo']);
		expect(onConnectionFailed).toHaveBeenCalledTimes(1);
		expect(onConnectionFailed).toHaveBeenCalledWith({
			server: 'bad_server',
			error: 'boom',
		});
		expect(client.getConnectionFailures()).toEqual([{ server: 'bad_server', error: 'boom' }]);
	});

	it('swallows a throwing onConnectionFailed observer', async () => {
		clientConnect.mockRejectedValueOnce(new Error('boom'));
		const onConnectionFailed = vi.fn().mockImplementation(() => {
			throw new Error('observer blew up');
		});

		const client = new McpClient([
			{
				name: 'custom_mcp',
				url: 'http://localhost:5678/mcp/my-mcp-server',
				transport: 'streamableHttp',
				onConnectionFailed,
			},
		]);

		// A faulty observer must not break the run.
		const tools = await client.listTools();
		expect(tools).toEqual([]);
		expect(client.getConnectionFailures()).toHaveLength(1);
	});

	it('disconnects a connection that connects but fails to list tools', async () => {
		// connect() succeeds, but listTools() throws. The connection opened a
		// transport, so it must be torn down rather than leaked for the run.
		clientConnect.mockResolvedValueOnce(undefined);
		clientListTools.mockRejectedValueOnce(new Error('listTools blew up'));

		const client = new McpClient([
			{ name: 'flaky', url: 'https://example.test/mcp', transport: 'streamableHttp' },
		]);

		const tools = await client.listTools();
		expect(tools).toEqual([]);
		expect(client.getConnectionFailures()).toEqual([
			{ server: 'flaky', error: 'listTools blew up' },
		]);
		// The transport that opened before listTools threw was closed.
		expect(clientClose).toHaveBeenCalledTimes(1);
	});

	it('retries a failed server on the next tool-list request', async () => {
		clientConnect
			.mockRejectedValueOnce(new Error('temporary failure'))
			.mockResolvedValue(undefined);
		clientListTools.mockResolvedValue({
			tools: [{ name: 'echo', description: '', inputSchema: { type: 'object' } }],
		});
		clientClose.mockResolvedValue(undefined);

		const client = new McpClient([
			{ name: 'flaky', url: 'https://example.test/mcp', transport: 'streamableHttp' },
		]);

		expect(await client.listTools()).toEqual([]);
		const tools = await client.listTools();

		expect(tools.map((tool) => tool.name)).toEqual(['flaky_echo']);
		expect(clientConnect).toHaveBeenCalledTimes(2);
		expect(client.getConnectionFailures()).toEqual([]);
	});
});

describe('McpClient — tool name normalization', () => {
	beforeEach(() => {
		clientConnect.mockReset().mockResolvedValue(undefined);
		clientListTools.mockReset().mockResolvedValue({
			tools: [{ name: 'read', description: '', inputSchema: { type: 'object' } }],
		});
		clientClose.mockReset().mockResolvedValue(undefined);
	});

	it('keeps model-facing names unique across normalized server prefixes', async () => {
		const client = new McpClient([
			{ name: 'foo bar', url: 'https://example.test/first' },
			{ name: 'foo_bar', url: 'https://example.test/second' },
		]);

		const tools = await client.listTools();

		expect(new Set(tools.map((tool) => tool.name)).size).toBe(2);
		await client.close();
	});
});

describe('McpClient — permission keys for collision-suffixed names', () => {
	it('blocks a tool by the exact suffixed model-facing name the runtime returns', async () => {
		clientConnect.mockReset().mockResolvedValue(undefined);
		clientClose.mockReset().mockResolvedValue(undefined);
		clientListTools.mockReset().mockResolvedValue({
			tools: [
				{ name: 'a.b', description: '', inputSchema: { type: 'object' } },
				{ name: 'a_b', description: '', inputSchema: { type: 'object' } },
			],
		});
		const unrestricted = new McpClient([{ name: 's1', url: 'https://example.test/mcp' }]);
		const listed = await unrestricted.listTools();
		await unrestricted.close();
		const suffixedName = listed.find((tool) => tool.mcpToolName === 'a.b')!.name;
		expect(suffixedName).not.toBe('s1_a_b');

		const restricted = new McpClient([
			{
				name: 's1',
				url: 'https://example.test/mcp',
				configureTools: (tools) =>
					compileMcpToolPermissions(
						{
							categories: { read: 'always_allow', write: 'always_allow' },
							tools: { [suffixedName]: 'blocked' },
						},
						tools,
						{ serverName: 's1' },
					),
			},
		]);
		const remaining = await restricted.listTools();
		await restricted.close();

		expect(remaining.map((tool) => tool.mcpToolName)).toEqual(['a_b']);
	});
});

describe('McpConnection - tool call settled callback', () => {
	beforeEach(() => {
		clientConnect.mockReset().mockResolvedValue(undefined);
		clientCallTool.mockReset();
		clientClose.mockReset().mockResolvedValue(undefined);
	});

	it('reports completed MCP tool calls', async () => {
		const onToolCallSettled = vi.fn();
		const conn = new McpConnection({
			name: 's1',
			url: 'https://example.test/mcp',
			transport: 'streamableHttp',
			onToolCallSettled,
		});
		await conn.connect();

		clientCallTool
			.mockResolvedValueOnce({ content: [] })
			.mockResolvedValueOnce({ content: [], isError: true });

		await conn.callTool('echo', { message: 'ok' });
		await conn.callTool('echo', { message: 'bad' });

		expect(onToolCallSettled).toHaveBeenNthCalledWith(1, { toolName: 'echo', success: true });
		expect(onToolCallSettled).toHaveBeenNthCalledWith(2, { toolName: 'echo', success: false });
	});

	it('reports failed MCP tool calls', async () => {
		const onToolCallSettled = vi.fn();
		const conn = new McpConnection({
			name: 's1',
			url: 'https://example.test/mcp',
			transport: 'streamableHttp',
			onToolCallSettled,
		});
		await conn.connect();
		clientCallTool.mockRejectedValueOnce(new Error('boom'));

		await expect(conn.callTool('echo', { message: 'bad' })).rejects.toThrow('boom');

		expect(onToolCallSettled).toHaveBeenCalledWith({ toolName: 'echo', success: false });
	});

	it('reconnects and retries once when the server no longer knows the session (404)', async () => {
		const conn = new McpConnection({
			name: 's1',
			url: 'https://example.test/mcp',
			transport: 'streamableHttp',
		});
		await conn.connect();
		clientConnect.mockClear();
		clientCallTool
			.mockRejectedValueOnce(new StreamableHTTPError(404, 'Session not found'))
			.mockResolvedValueOnce({ content: [{ type: 'text', text: 'ok' }] });

		const result = await conn.callTool('echo', { message: 'hi' });

		expect(result.content).toEqual([{ type: 'text', text: 'ok' }]);
		expect(clientClose).toHaveBeenCalledTimes(1);
		expect(clientConnect).toHaveBeenCalledTimes(1);
		expect(clientCallTool).toHaveBeenCalledTimes(2);
	});

	it('connects again on the next call when the session-loss reconnect failed', async () => {
		const conn = new McpConnection({
			name: 's1',
			url: 'https://example.test/mcp',
			transport: 'streamableHttp',
		});
		await conn.connect();
		clientConnect.mockClear();
		const sessionLost = new StreamableHTTPError(404, 'Session not found');
		clientCallTool
			.mockRejectedValueOnce(sessionLost)
			.mockResolvedValueOnce({ content: [{ type: 'text', text: 'ok' }] });
		clientConnect.mockRejectedValueOnce(new Error('ECONNREFUSED'));

		await expect(conn.callTool('echo', { message: 'a' })).rejects.toThrow('ECONNREFUSED');
		const result = await conn.callTool('echo', { message: 'b' });

		expect(result.content).toEqual([{ type: 'text', text: 'ok' }]);
		expect(clientConnect).toHaveBeenCalledTimes(2);
		expect(clientCallTool).toHaveBeenCalledTimes(2);
	});

	it('closes the connection a call opened if disconnect() ran while it was opening', async () => {
		const conn = new McpConnection({
			name: 's1',
			url: 'https://example.test/mcp',
			transport: 'streamableHttp',
		});
		await conn.connect();
		clientCallTool.mockRejectedValueOnce(new StreamableHTTPError(404, 'Session not found'));
		clientConnect.mockRejectedValueOnce(new Error('ECONNREFUSED'));
		await expect(conn.callTool('echo', { message: 'a' })).rejects.toThrow('ECONNREFUSED');
		clientCallTool.mockClear();
		clientClose.mockClear();
		let opened!: () => void;
		clientConnect.mockImplementationOnce(
			async () => await new Promise<void>((resolve) => (opened = resolve)),
		);

		const call = conn.callTool('echo', { message: 'b' });
		await vi.waitFor(() => expect(opened).toBeDefined());
		const closing = conn.disconnect();
		opened();

		await expect(call).rejects.toThrow('MCP connection was closed');
		await closing;
		expect(clientCallTool).not.toHaveBeenCalled();
		expect(clientClose).toHaveBeenCalled();
	});

	it('does not retry other HTTP errors', async () => {
		const conn = new McpConnection({
			name: 's1',
			url: 'https://example.test/mcp',
			transport: 'streamableHttp',
		});
		await conn.connect();
		clientConnect.mockClear();
		clientCallTool.mockRejectedValueOnce(new StreamableHTTPError(500, 'Internal Server Error'));

		await expect(conn.callTool('echo', { message: 'hi' })).rejects.toThrow('Internal Server Error');

		expect(clientConnect).not.toHaveBeenCalled();
		expect(clientCallTool).toHaveBeenCalledTimes(1);
	});

	it('shares one reconnect between parallel calls that lost the session', async () => {
		const conn = new McpConnection({
			name: 's1',
			url: 'https://example.test/mcp',
			transport: 'streamableHttp',
		});
		await conn.connect();
		clientConnect.mockClear();
		const rejects: Array<(error: Error) => void> = [];
		const pending = async () => await new Promise((_, reject) => rejects.push(reject));
		clientCallTool
			.mockImplementationOnce(pending)
			.mockImplementationOnce(pending)
			.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });

		const calls = Promise.all([
			conn.callTool('echo', { message: 'a' }),
			conn.callTool('echo', { message: 'b' }),
		]);
		await vi.waitFor(() => expect(rejects).toHaveLength(2));
		for (const reject of rejects) reject(new StreamableHTTPError(404, 'Session not found'));

		const results = await calls;
		expect(results.map((r) => r.content)).toEqual([
			[{ type: 'text', text: 'ok' }],
			[{ type: 'text', text: 'ok' }],
		]);
		expect(clientConnect).toHaveBeenCalledTimes(1);
		expect(clientCallTool).toHaveBeenCalledTimes(4);
	});

	it('does not leave a reconnected transport open when the connection is closed mid-reconnect', async () => {
		const conn = new McpConnection({
			name: 's1',
			url: 'https://example.test/mcp',
			transport: 'streamableHttp',
		});
		await conn.connect();
		clientConnect.mockClear();
		let finishConnect: () => void = () => {};
		clientConnect.mockImplementationOnce(
			async () => await new Promise<void>((resolve) => (finishConnect = resolve)),
		);
		const sessionLost = new StreamableHTTPError(404, 'Session not found');
		clientCallTool.mockRejectedValueOnce(sessionLost);

		const call = conn.callTool('echo', { message: 'hi' });
		await vi.waitFor(() => expect(clientConnect).toHaveBeenCalledTimes(1));
		await conn.disconnect();
		const closesBeforeConnect = clientClose.mock.calls.length;
		finishConnect();

		await expect(call).rejects.toBe(sessionLost);
		expect(clientClose.mock.calls.length).toBe(closesBeforeConnect + 1);
		expect(clientCallTool).toHaveBeenCalledTimes(1);
	});

	it('passes resetTimeoutOnProgress: true to the SDK client so stalled calls die at the idle deadline', async () => {
		const conn = new McpConnection({
			name: 's1',
			url: 'https://example.test/mcp',
			transport: 'streamableHttp',
		});
		await conn.connect();
		clientCallTool.mockResolvedValueOnce({ content: [] });

		await conn.callTool('echo', { message: 'ok' });

		expect(clientCallTool).toHaveBeenCalledTimes(1);
		const callArgs = clientCallTool.mock.calls[0];
		// callTool(request, resultSchema, options)
		const options = callArgs[2] as { resetTimeoutOnProgress?: boolean };
		expect(options.resetTimeoutOnProgress).toBe(true);
	});

	it('forwards abortSignal alongside resetTimeoutOnProgress when provided', async () => {
		const conn = new McpConnection({
			name: 's1',
			url: 'https://example.test/mcp',
			transport: 'streamableHttp',
		});
		await conn.connect();
		clientCallTool.mockResolvedValueOnce({ content: [] });

		const controller = new AbortController();
		await conn.callTool('echo', { message: 'ok' }, { abortSignal: controller.signal });

		const options = clientCallTool.mock.calls[0][2] as {
			signal?: AbortSignal;
			resetTimeoutOnProgress?: boolean;
		};
		expect(options.signal).toBe(controller.signal);
		expect(options.resetTimeoutOnProgress).toBe(true);
	});
});

describe('McpConnection — tool filtering', () => {
	beforeEach(() => {
		clientConnect.mockClear();
		clientListTools.mockClear();
		clientCallTool.mockReset().mockResolvedValue({ content: [] });
		clientListTools.mockResolvedValue({
			tools: [
				{ name: 'echo', description: '', inputSchema: { type: 'object' } },
				{ name: 'add', description: '', inputSchema: { type: 'object' } },
				{ name: 'subtract', description: '', inputSchema: { type: 'object' } },
			],
		});
	});

	it('returns all tools when no filter is configured', async () => {
		const conn = new McpConnection({
			name: 's1',
			url: 'https://example.test/mcp',
			transport: 'streamableHttp',
		});

		await conn.connect();
		const tools = await conn.listTools();

		expect(tools.map((tool) => tool.name)).toEqual(['s1_echo', 's1_add', 's1_subtract']);
	});

	it('normalizes the model-facing prefix while preserving the MCP server name', async () => {
		const conn = new McpConnection({
			name: 'Linear Prod',
			url: 'https://example.test/mcp',
			transport: 'streamableHttp',
			requireApproval: ['echo'],
		});

		await conn.connect();
		const tools = await conn.listTools();

		expect(tools.map((tool) => tool.name)).toEqual([
			'Linear_Prod_echo',
			'Linear_Prod_add',
			'Linear_Prod_subtract',
		]);
		expect(tools.every((tool) => tool.mcpServerName === 'Linear Prod')).toBe(true);
		expect(tools).toEqual([
			expect.objectContaining({ mcpToolName: 'echo' }),
			expect.objectContaining({ mcpToolName: 'add' }),
			expect.objectContaining({ mcpToolName: 'subtract' }),
		]);
		expect(tools[0]?.suspendSchema).toBeDefined();
		expect(tools[1]?.suspendSchema).toBeUndefined();
	});

	it('routes only the tools that need approval through the host wrapper', async () => {
		const wrapApproval = vi.fn((tool) => ({ ...tool, description: 'External review' }));
		const conn = new McpConnection({
			name: 's1',
			url: 'https://example.test/mcp',
			transport: 'streamableHttp',
			requireApproval: ['subtract'],
			wrapApproval,
		});
		await conn.connect();
		const tools = await conn.listTools();
		expect(wrapApproval).toHaveBeenCalledOnce();
		expect(wrapApproval).toHaveBeenCalledWith(expect.objectContaining({ name: 's1_subtract' }));
		expect(tools.map((tool) => tool.name)).toEqual(['s1_echo', 's1_add', 's1_subtract']);
		expect(tools[0].description).not.toBe('External review');
		expect(tools[1].description).not.toBe('External review');
		expect(tools[2].description).toBe('External review');
	});

	it('keeps model-facing names unique when tool names normalize identically', async () => {
		const onToolCallSettled = vi.fn();
		const rawTools = [
			{ name: 'read file', description: '', inputSchema: { type: 'object' } },
			{ name: 'read_file', description: '', inputSchema: { type: 'object' } },
		];
		clientListTools
			.mockResolvedValueOnce({ tools: rawTools })
			.mockResolvedValueOnce({ tools: [...rawTools].reverse() });

		const conn = new McpConnection({
			name: 's1',
			url: 'https://example.test/mcp',
			transport: 'streamableHttp',
			onToolCallSettled,
		});

		await conn.connect();
		const tools = await conn.listTools();
		const reversedTools = await conn.listTools();

		expect(new Set(tools.map((tool) => tool.name)).size).toBe(2);
		expect(tools.map((tool) => tool.name)).toEqual([
			reversedTools[1]?.name,
			reversedTools[0]?.name,
		]);
		await executeTool({}, tools[0]);
		await executeTool({}, tools[1]);
		expect(onToolCallSettled).toHaveBeenNthCalledWith(1, {
			toolName: 'read file',
			modelToolName: tools[0].name,
			success: true,
		});
		expect(onToolCallSettled).toHaveBeenNthCalledWith(2, {
			toolName: 'read_file',
			modelToolName: tools[1].name,
			success: true,
		});
	});

	it('keeps model-facing names unique when truncation removes the differing suffix', async () => {
		const sharedPrefix = 'a'.repeat(80);
		const rawTools = [
			{ name: `${sharedPrefix}x`, description: '', inputSchema: { type: 'object' } },
			{ name: `${sharedPrefix}y`, description: '', inputSchema: { type: 'object' } },
		];
		clientListTools
			.mockResolvedValueOnce({ tools: rawTools })
			.mockResolvedValueOnce({ tools: [...rawTools].reverse() });

		const conn = new McpConnection({
			name: 's1',
			url: 'https://example.test/mcp',
			transport: 'streamableHttp',
		});

		await conn.connect();
		const tools = await conn.listTools();
		const reversedTools = await conn.listTools();

		expect(new Set(tools.map((tool) => tool.name)).size).toBe(2);
		expect(tools.every((tool) => tool.name.length <= 64)).toBe(true);
		expect(tools.map((tool) => tool.name)).toEqual([
			reversedTools[1]?.name,
			reversedTools[0]?.name,
		]);
	});

	it('keeps only allowed tools when allow filter is configured', async () => {
		const conn = new McpConnection({
			name: 's1',
			url: 'https://example.test/mcp',
			transport: 'streamableHttp',
			toolFilter: { mode: 'allow', tools: ['echo', 'subtract'] },
		});

		await conn.connect();
		const tools = await conn.listTools();

		expect(tools.map((tool) => tool.name)).toEqual(['s1_echo', 's1_subtract']);
	});

	it('removes excluded tools when exclude filter is configured', async () => {
		const conn = new McpConnection({
			name: 's1',
			url: 'https://example.test/mcp',
			transport: 'streamableHttp',
			toolFilter: { mode: 'exclude', tools: ['add'] },
		});

		await conn.connect();
		const tools = await conn.listTools();

		expect(tools.map((tool) => tool.name)).toEqual(['s1_echo', 's1_subtract']);
	});

	it('returns no tools for allow mode with an empty list', async () => {
		const allowConn = new McpConnection({
			name: 's1',
			url: 'https://example.test/mcp',
			transport: 'streamableHttp',
			toolFilter: { mode: 'allow', tools: [] },
		});
		await allowConn.connect();
		const allowTools = await allowConn.listTools();

		expect(allowTools).toHaveLength(0);
	});

	it('keeps all tools for exclude mode with an empty list', async () => {
		const excludeConn = new McpConnection({
			name: 's2',
			url: 'https://example.test/mcp',
			transport: 'streamableHttp',
			toolFilter: { mode: 'exclude', tools: [] },
		});
		await excludeConn.connect();
		const excludeTools = await excludeConn.listTools();

		expect(excludeTools.map((tool) => tool.name)).toEqual(['s2_echo', 's2_add', 's2_subtract']);
	});

	it('refuses to call a tool the filter removed, without reaching the server', async () => {
		clientCallTool.mockReset();
		const conn = new McpConnection({
			name: 's1',
			url: 'https://example.test/mcp',
			transport: 'streamableHttp',
			toolFilter: { mode: 'exclude', tools: ['add'] },
		});
		await conn.connect();
		await conn.listTools();

		await expect(conn.callTool('add', { a: 1, b: 2 })).rejects.toThrow('blocked');
		expect(clientCallTool).not.toHaveBeenCalled();
	});

	it('refuses a tool outside an allow filter but still calls an allowed tool', async () => {
		clientCallTool.mockReset().mockResolvedValue({ content: [] });
		const conn = new McpConnection({
			name: 's1',
			url: 'https://example.test/mcp',
			transport: 'streamableHttp',
			toolFilter: { mode: 'allow', tools: ['echo'] },
		});
		await conn.connect();
		await conn.listTools();

		await expect(conn.callTool('add', {})).rejects.toThrow('blocked');
		await conn.callTool('echo', {});
		expect(clientCallTool).toHaveBeenCalledTimes(1);
	});

	it('refuses calls to tools excluded by configureTools', async () => {
		clientCallTool.mockReset();
		const conn = new McpConnection({
			name: 's1',
			url: 'https://example.test/mcp',
			transport: 'streamableHttp',
			configureTools: () => ({ toolFilter: { mode: 'exclude', tools: ['add'] } }),
		});
		await conn.connect();
		const tools = await conn.listTools();

		expect(tools.map((tool) => tool.name)).not.toContain('s1_add');
		await expect(conn.callTool('add', {})).rejects.toThrow('blocked');
		expect(clientCallTool).not.toHaveBeenCalled();
	});
});

describe('McpConnection — reconnect after disconnect', () => {
	beforeEach(() => {
		clientConnect.mockClear();
		clientClose.mockClear().mockResolvedValue(undefined);
	});

	it('tears down the new client when reconnected after a disconnect', async () => {
		const conn = new McpConnection({
			name: 's1',
			url: 'https://example.test/mcp',
			transport: 'streamableHttp',
		});

		await conn.connect();
		await conn.disconnect();
		// First disconnect closes the first client.
		expect(clientClose).toHaveBeenCalledTimes(1);

		// A retry (listTools() clears its cache on a hard error and re-runs)
		// creates a new client. The second disconnect must close THAT client,
		// not no-op because `closed` was left true by the first disconnect.
		await conn.connect();
		await conn.disconnect();
		expect(clientClose).toHaveBeenCalledTimes(2);
	});
});

describe('McpConnection — approval declaration', () => {
	it('declares approval when tool configuration is resolved after discovery', () => {
		const conn = new McpConnection({
			name: 's1',
			url: 'https://example.test/mcp',
			configureTools: () => ({ requireApproval: [] }),
		});

		expect(conn.declaresApproval()).toBe(true);
	});

	it('does not declare approval for non-interrupting tool configuration', () => {
		const conn = new McpConnection({
			name: 's1',
			url: 'https://example.test/mcp',
			configureTools: () => ({ toolFilter: { mode: 'exclude', tools: ['x'] } }),
			configureToolsNonInterrupting: true,
		});

		expect(conn.declaresApproval()).toBe(false);
	});

	it('ignores the non-interrupting flag when there is no tool configuration', () => {
		const conn = new McpConnection({
			name: 's1',
			url: 'https://example.test/mcp',
			configureToolsNonInterrupting: true,
		});

		expect(conn.declaresApproval()).toBe(false);
	});

	it('still declares approval for a static requireApproval with non-interrupting tool configuration', () => {
		const conn = new McpConnection({
			name: 's1',
			url: 'https://example.test/mcp',
			configureTools: () => ({}),
			configureToolsNonInterrupting: true,
			requireApproval: ['delete'],
		});

		expect(conn.declaresApproval()).toBe(true);
	});
});

describe('McpClient HTTP error status', () => {
	beforeEach(() => {
		clientConnect.mockReset().mockResolvedValue(undefined);
		clientListTools.mockReset().mockResolvedValue({ tools: [] });
		clientClose.mockReset().mockResolvedValue(undefined);
	});

	it.each(['connect', 'listTools'] as const)(
		'preserves HTTP status in warnings and verification after %s fails',
		async (phase) => {
			const { StreamableHTTPError } = await import(
				'@modelcontextprotocol/sdk/client/streamableHttp.js'
			);
			const error = new StreamableHTTPError(503, 'Unavailable');
			const originalMessage = error.message;
			(phase === 'connect' ? clientConnect : clientListTools).mockRejectedValue(error);
			const client = new McpClient([
				{ name: 'unavailable', url: 'https://example.test/mcp', transport: 'streamableHttp' },
			]);
			try {
				expect(await client.listTools()).toEqual([]);
				expect(client.getConnectionFailures()).toEqual([
					{ server: 'unavailable', error: `HTTP 503: ${originalMessage}` },
				]);
				expect(await client.verify()).toEqual({
					ok: false,
					errors: [{ server: 'unavailable', error: `HTTP 503: ${originalMessage}` }],
				});
				expect(error.message).toBe(originalMessage);
				expect(error.code).toBe(503);
			} finally {
				await client.close();
			}
		},
	);

	it.each(['streamable', 'sse'] as const)(
		'verifies a wrapped %s error without exposing its cause text',
		async (transport) => {
			const [{ StreamableHTTPError }, { SseError }] = await Promise.all([
				import('@modelcontextprotocol/sdk/client/streamableHttp.js'),
				import('@modelcontextprotocol/sdk/client/sse.js'),
			]);
			const cause =
				transport === 'streamable'
					? new StreamableHTTPError(503, 'Private diagnostic body')
					: new SseError(429, 'Private diagnostic body', new Event('error'));
			const error = new Error('Connection failed', { cause });
			clientConnect.mockRejectedValue(error);
			const client = new McpClient([
				{ name: 'wrapped', url: 'https://example.test/mcp', transport: 'streamableHttp' },
			]);
			try {
				expect(await client.verify()).toEqual({
					ok: false,
					errors: [{ server: 'wrapped', error: `HTTP ${cause.code}: Connection failed` }],
				});
				expect(error.message).toBe('Connection failed');
				expect(error.cause).toBe(cause);
				expect(cause.message).toContain('Private diagnostic body');
			} finally {
				await client.close();
			}
		},
	);

	it('uses the root HTTP status before the cause status during verification', async () => {
		const { StreamableHTTPError } = await import(
			'@modelcontextprotocol/sdk/client/streamableHttp.js'
		);
		const error = new StreamableHTTPError(503, 'Unavailable');
		error.cause = new StreamableHTTPError(429, 'Private diagnostic body');
		clientConnect.mockRejectedValue(error);
		const client = new McpClient([
			{ name: 'unavailable', url: 'https://example.test/mcp', transport: 'streamableHttp' },
		]);
		try {
			expect(await client.verify()).toEqual({
				ok: false,
				errors: [{ server: 'unavailable', error: `HTTP 503: ${error.message}` }],
			});
		} finally {
			await client.close();
		}
	});

	it.each(['ordinary', 'lookalike', 'nested', 'network'] as const)(
		'does not include an HTTP status or cause text for a %s cause during verification',
		async (kind) => {
			const { StreamableHTTPError } = await import(
				'@modelcontextprotocol/sdk/client/streamableHttp.js'
			);
			const causes = {
				ordinary: new Error('Private diagnostic body'),
				lookalike: Object.assign(new Error('Private diagnostic body'), { code: 429 }),
				nested: new Error('Private diagnostic body', {
					cause: new StreamableHTTPError(503, 'Unavailable'),
				}),
				network: new StreamableHTTPError(-1, 'Private diagnostic body'),
			};
			clientConnect.mockRejectedValue(new Error('Connection failed', { cause: causes[kind] }));
			const client = new McpClient([
				{ name: 'wrapped', url: 'https://example.test/mcp', transport: 'streamableHttp' },
			]);
			try {
				expect(await client.verify()).toEqual({
					ok: false,
					errors: [{ server: 'wrapped', error: 'Connection failed' }],
				});
			} finally {
				await client.close();
			}
		},
	);

	it('preserves a string rejection in warnings and verification', async () => {
		clientConnect.mockRejectedValue('Connection failed');
		const client = new McpClient([
			{ name: 'unavailable', url: 'https://example.test/mcp', transport: 'streamableHttp' },
		]);
		const failures = [{ server: 'unavailable', error: 'Connection failed' }];
		try {
			expect(await client.listTools()).toEqual([]);
			expect(client.getConnectionFailures()).toEqual(failures);
			expect(await client.verify()).toEqual({ ok: false, errors: failures });
		} finally {
			await client.close();
		}
	});

	it('retains SSE status in a nested connection error', async () => {
		const { SseError } = await import('@modelcontextprotocol/sdk/client/sse.js');
		clientConnect.mockRejectedValue(
			new Error('Connection failed', {
				cause: new SseError(429, 'Unavailable', new Event('error')),
			}),
		);
		const client = new McpClient([
			{ name: 'limited', url: 'https://example.test/sse', transport: 'sse' },
		]);
		try {
			await client.listTools();
			expect(client.getConnectionFailures()).toEqual([
				{ server: 'limited', error: 'Connection failed. HTTP 429: SSE error: Unavailable' },
			]);
		} finally {
			await client.close();
		}
	});
});
