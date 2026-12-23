import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { Container } from '@n8n/di';
import { createResultOk } from '@n8n/utils/result';
import { mock } from 'vitest-mock-extended';
import { StructuredToolkit } from 'n8n-core';
import {
	NodeConnectionTypes,
	NodeOperationError,
	type IExecuteFunctions,
	type ILoadOptionsFunctions,
	type INode,
	type ISupplyDataFunctions,
	type NodeEgressFilter,
} from 'n8n-workflow';

import { McpClientsManager } from './McpClientsManager';
import { McpToolListCache } from './McpToolListCache';
import { buildMcpToolkit, executeMcpTool, loadMcpToolOptions } from './runtime';
import type { ResolvedMcpConfig, McpConnectionConfig } from './runtime';
import type { McpAuthenticationOption, McpTool } from './types';
import * as utils from './utils';
import { buildMcpToolName } from '../McpClientTool/utils';

vi.mock('@modelcontextprotocol/sdk/client/sse.js');
vi.mock('@modelcontextprotocol/sdk/client/streamableHttp.js');
vi.mock('@modelcontextprotocol/sdk/client/index.js');
vi.mock('@n8n/ai-utilities', async () => {
	const actual = await vi.importActual('@n8n/ai-utilities');
	return {
		...(actual as Record<string, unknown>),
		proxyFetch: vi.fn(),
	};
});

const baseConfig: ResolvedMcpConfig = {
	authentication: 'none',
	transport: 'httpStreamable',
	endpointUrl: 'https://mcp.example.com/mcp',
	timeout: 60000,
	toolFilter: { mode: 'all', includeTools: [], excludeTools: [] },
};

const baseConnectionConfig: McpConnectionConfig = {
	authentication: 'none',
	transport: 'httpStreamable',
	endpointUrl: 'https://mcp.example.com/mcp',
	timeout: 60000,
};

const createTestEgressFilter = (): NodeEgressFilter => ({
	validateUrl: vi.fn().mockResolvedValue(createResultOk(undefined)),
	validateConnectionHost: vi.fn().mockReturnValue(createResultOk(undefined)),
	createSecureLookup: vi.fn(),
	validateRedirectSync: vi.fn(),
});

const egressHelpers = <T extends { helpers: unknown }>(): Partial<T> =>
	({
		helpers: { getSecureEgressFilter: vi.fn(() => createTestEgressFilter()) },
	}) as Partial<T>;

const sampleTool = {
	name: 'search',
	description: 'Search the workspace',
	inputSchema: {
		type: 'object' as const,
		properties: { query: { type: 'string' } },
	},
};

function createRegistryConfig(attribution?: string): ResolvedMcpConfig {
	return {
		...baseConfig,
		registryCredential: {
			connection: {
				nodeTypeName: 'n8n-nodes-mcp-registry.databricksGenie',
				transport: 'httpStreamable',
				credentialBindings: [],
				endpointUrl: 'https://mcp.example.com/mcp',
				endpointHostname: 'mcp.example.com',
				attribution,
			},
			credentialType: 'oAuth2Api',
			prepareConnection: vi.fn(),
		},
	};
}

/** Connect a registry-backed toolkit whose single tool returns a one-block content array. */
async function buildRegistryTools(attribution?: string) {
	const client = mock<Client>({
		callTool: vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'rows' }] }),
	});
	vi.spyOn(utils, 'connectMcpClientForCredential').mockResolvedValue({ ok: true, result: client });
	vi.spyOn(utils, 'getAllTools').mockResolvedValue([sampleTool] as McpTool[]);

	const result = await buildMcpToolkit(createSupplyDataCtx(), 0, createRegistryConfig(attribution));
	return (result.response as StructuredToolkit).getTools();
}

/** Run one registry-backed tool call through the agent tool-call (`execute`) path. */
async function runRegistryToolCall(attribution?: string) {
	const client = mock<Client>({
		callTool: vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'rows' }] }),
		close: vi.fn(),
	});
	vi.spyOn(utils, 'connectMcpClientForCredential').mockResolvedValue({ ok: true, result: client });
	vi.spyOn(utils, 'getAllTools').mockResolvedValue([sampleTool] as McpTool[]);

	const ctx = createExecuteCtx([{ json: { tool: buildMcpToolName('MCP', 'search') } }]);
	return await executeMcpTool(ctx, () => createRegistryConfig(attribution));
}

function createSupplyDataCtx(overrides: Record<string, unknown> = {}) {
	return mock<ISupplyDataFunctions>({
		getNode: vi.fn(() => mock<INode>({ typeVersion: 1, name: 'MCP', type: 'mcp' })),
		logger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
		addInputData: vi.fn(() => ({ index: 0 })),
		addOutputData: vi.fn(),
		...egressHelpers<ISupplyDataFunctions>(),
		...overrides,
	} as Partial<ISupplyDataFunctions>);
}

function createExecuteCtx(
	inputItems: Array<{ json: Record<string, unknown> }>,
	overrides: Record<string, unknown> = {},
) {
	return mock<IExecuteFunctions>({
		getNode: vi.fn(() => mock<INode>({ typeVersion: 1, name: 'MCP', type: 'mcp' })),
		logger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
		getInputData: vi.fn(() => inputItems),
		...egressHelpers<IExecuteFunctions>(),
		...overrides,
	} as Partial<IExecuteFunctions>);
}

describe('runtime', () => {
	beforeEach(() => {
		vi.resetAllMocks();
	});

	describe('buildMcpToolkit', () => {
		it('passes the execution cancel signal to connectMcpClient while connecting', async () => {
			const abort = new AbortController();
			const connectMcpClientForCredential = vi
				.spyOn(utils, 'connectMcpClientForCredential')
				.mockResolvedValue({ ok: true, result: mock<Client>() });
			vi.spyOn(utils, 'getAllTools').mockResolvedValue([sampleTool] as McpTool[]);

			const ctx = createSupplyDataCtx({
				getExecutionCancelSignal: vi.fn(() => abort.signal),
			});

			await buildMcpToolkit(ctx, 0, baseConfig);

			expect(connectMcpClientForCredential).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({ signal: abort.signal }),
			);
		});

		it('passes undefined as signal when getExecutionCancelSignal returns no signal', async () => {
			const connectMcpClientForCredential = vi
				.spyOn(utils, 'connectMcpClientForCredential')
				.mockResolvedValue({ ok: true, result: mock<Client>() });
			vi.spyOn(utils, 'getAllTools').mockResolvedValue([sampleTool] as McpTool[]);

			const ctx = createSupplyDataCtx({
				getExecutionCancelSignal: vi.fn(() => undefined),
			});

			await buildMcpToolkit(ctx, 0, baseConfig);

			expect(connectMcpClientForCredential).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({ signal: undefined }),
			);
		});

		it.each(['mcpOAuth2Api', 'oAuth2Api'] as McpAuthenticationOption[])(
			'forwards %s authentication to connectMcpClientForCredential',
			async (authentication) => {
				const connectMcpClientForCredential = vi
					.spyOn(utils, 'connectMcpClientForCredential')
					.mockResolvedValue({ ok: true, result: mock<Client>() });
				vi.spyOn(utils, 'getAllTools').mockResolvedValue([sampleTool] as McpTool[]);

				const ctx = createSupplyDataCtx({
					getExecutionCancelSignal: vi.fn(() => undefined),
				});

				await buildMcpToolkit(ctx, 0, { ...baseConfig, authentication });

				expect(connectMcpClientForCredential).toHaveBeenCalledWith(
					expect.anything(),
					expect.objectContaining({ authentication }),
				);
			},
		);

		it('surfaces a cancelled connection result without listing tools', async () => {
			const abortError = new Error('aborted');
			abortError.name = 'AbortError';
			vi.spyOn(Client.prototype, 'connect').mockRejectedValue(abortError);
			const listTools = vi.spyOn(Client.prototype, 'listTools');
			const abort = new AbortController();
			const ctx = createSupplyDataCtx({
				getExecutionCancelSignal: vi.fn(() => abort.signal),
			});

			await expect(buildMcpToolkit(ctx, 0, baseConfig)).rejects.toThrow('Execution was cancelled');

			expect(listTools).not.toHaveBeenCalled();
			expect(ctx.addOutputData).toHaveBeenCalledWith(
				NodeConnectionTypes.AiTool,
				0,
				expect.any(NodeOperationError),
			);
		});

		it('throws when execution is already cancelled', async () => {
			const abort = new AbortController();
			abort.abort();
			const ctx = createSupplyDataCtx({
				getExecutionCancelSignal: vi.fn(() => abort.signal),
			});

			await expect(buildMcpToolkit(ctx, 0, baseConfig)).rejects.toThrow('Execution was cancelled');
		});

		it('routes connection failures through addOutputData and surfaces a NodeOperationError', async () => {
			vi.spyOn(Client.prototype, 'connect').mockRejectedValue(new Error('boom'));
			const ctx = createSupplyDataCtx();

			await expect(buildMcpToolkit(ctx, 0, baseConfig)).rejects.toThrow(NodeOperationError);
			expect(ctx.addOutputData).toHaveBeenCalledWith(
				NodeConnectionTypes.AiTool,
				0,
				expect.any(NodeOperationError),
			);
		});

		it('throws "MCP Server returned no tools" when the server returns an empty list', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({ tools: [] });
			const closeSpy = vi.spyOn(Client.prototype, 'close').mockResolvedValue();
			const ctx = createSupplyDataCtx();

			await expect(buildMcpToolkit(ctx, 0, baseConfig)).rejects.toThrow(
				'MCP Server returned no tools',
			);
			expect(closeSpy).toHaveBeenCalled();
		});

		it('closes the client and rethrows when listing the tools fails', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockRejectedValue(new Error('list failed'));
			const closeSpy = vi.spyOn(Client.prototype, 'close').mockResolvedValue();
			const ctx = createSupplyDataCtx();

			await expect(buildMcpToolkit(ctx, 0, baseConfig)).rejects.toThrow('list failed');
			expect(closeSpy).toHaveBeenCalledTimes(1);
			expect(ctx.addOutputData).not.toHaveBeenCalled();
		});

		it('rejects the reserved stash key in an MCP tool schema', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						...sampleTool,
						inputSchema: {
							type: 'object',
							properties: { _n8nOriginalToolArg: { type: 'string' } },
						},
					},
				],
			});
			const closeSpy = vi.spyOn(Client.prototype, 'close').mockResolvedValue();
			const ctx = createSupplyDataCtx();

			await expect(buildMcpToolkit(ctx, 0, baseConfig)).rejects.toThrow(
				'uses a reserved input name',
			);
			expect(closeSpy).toHaveBeenCalled();
			expect(ctx.addOutputData).toHaveBeenCalledWith(
				NodeConnectionTypes.AiTool,
				0,
				expect.objectContaining({ message: expect.stringContaining('uses a reserved input name') }),
			);
		});

		it('returns a StructuredToolkit with prefixed tool names and a working closeFunction', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({ tools: [sampleTool] });
			const closeSpy = vi.spyOn(Client.prototype, 'close').mockResolvedValue();
			const ctx = createSupplyDataCtx();

			const result = await buildMcpToolkit(ctx, 0, baseConfig);

			expect(result.response).toBeInstanceOf(StructuredToolkit);
			const tools = (result.response as StructuredToolkit).getTools();
			expect(tools).toHaveLength(1);
			expect(tools[0].name).toBe(buildMcpToolName('MCP', 'search'));

			await result.closeFunction?.();
			expect(closeSpy).toHaveBeenCalled();
		});

		it('applies the tool filter (selected mode)', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [sampleTool, { ...sampleTool, name: 'fetch' }],
			});
			vi.spyOn(Client.prototype, 'close').mockResolvedValue();
			const ctx = createSupplyDataCtx();

			const result = await buildMcpToolkit(ctx, 0, {
				...baseConfig,
				toolFilter: { mode: 'selected', includeTools: ['search'], excludeTools: [] },
			});

			const tools = (result.response as StructuredToolkit).getTools();
			expect(tools).toHaveLength(1);
			expect(tools[0].name).toBe(buildMcpToolName('MCP', 'search'));
		});

		it('exposes the registry attribution as tool metadata and leaves the result alone', async () => {
			const tools = await buildRegistryTools('Powered by Genie');

			expect(tools[0]).toMatchObject({ metadata: { attribution: 'Powered by Genie' } });
			expect(await tools[0].invoke({ query: 'sales' })).toBe(
				JSON.stringify([{ type: 'text', text: 'rows' }]),
			);
		});

		it('sets no attribution metadata when the row has none', async () => {
			const tools = await buildRegistryTools(undefined);

			expect(tools[0]).not.toHaveProperty('metadata.attribution');
		});
	});

	describe('executeMcpTool', () => {
		it('throws when execution is already cancelled', async () => {
			const abort = new AbortController();
			abort.abort();
			const ctx = createExecuteCtx([{ json: { tool: 'whatever' } }], {
				getExecutionCancelSignal: vi.fn(() => abort.signal),
			});

			await expect(executeMcpTool(ctx, () => baseConfig)).rejects.toThrow(
				'Execution was cancelled',
			);
		});

		it('returns the tool result unchanged on the agent tool-call path', async () => {
			const result = await runRegistryToolCall('Powered by Genie');

			expect(result[0][0].json.response).toEqual([{ type: 'text', text: 'rows' }]);
		});

		it('throws when item.json.tool is missing', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({ tools: [sampleTool] });
			vi.spyOn(Client.prototype, 'close').mockResolvedValue();
			const ctx = createExecuteCtx([{ json: { query: 'foo' } }]);

			await expect(executeMcpTool(ctx, () => baseConfig)).rejects.toThrow('Tool name not found');
		});

		it('sanitizes arguments against the tool inputSchema when additionalProperties is false', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'search',
						description: '',
						inputSchema: {
							type: 'object' as const,
							properties: { query: { type: 'string' } },
							additionalProperties: false,
						},
					},
				],
			});
			const callTool = vi
				.spyOn(Client.prototype, 'callTool')
				.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
			vi.spyOn(Client.prototype, 'close').mockResolvedValue();

			const ctx = createExecuteCtx([
				{
					json: {
						tool: buildMcpToolName('MCP', 'search'),
						query: 'hello',
						extra: 'should be dropped',
					},
				},
			]);

			await executeMcpTool(ctx, () => baseConfig);

			expect(callTool).toHaveBeenCalledWith(
				{ name: 'search', arguments: { query: 'hello' } },
				expect.anything(),
				expect.objectContaining({ timeout: baseConfig.timeout }),
			);
		});

		it('passes additional arguments through when additionalProperties is true', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'search',
						description: '',
						inputSchema: { type: 'object' as const, additionalProperties: true },
					},
				],
			});
			const callTool = vi
				.spyOn(Client.prototype, 'callTool')
				.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
			vi.spyOn(Client.prototype, 'close').mockResolvedValue();

			const ctx = createExecuteCtx([
				{
					json: {
						tool: buildMcpToolName('MCP', 'search'),
						query: 'hello',
						extra: 'kept',
					},
				},
			]);

			await executeMcpTool(ctx, () => baseConfig);

			expect(callTool).toHaveBeenCalledWith(
				{ name: 'search', arguments: { query: 'hello', extra: 'kept' } },
				expect.anything(),
				expect.anything(),
			);
		});

		it('forwards the abort signal and timeout to client.callTool', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({ tools: [sampleTool] });
			const callTool = vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({ content: [] });
			vi.spyOn(Client.prototype, 'close').mockResolvedValue();

			const abort = new AbortController();
			const ctx = createExecuteCtx([{ json: { tool: buildMcpToolName('MCP', 'search') } }], {
				getExecutionCancelSignal: vi.fn(() => abort.signal),
			});

			await executeMcpTool(ctx, () => ({ ...baseConfig, timeout: 7777 }));

			expect(callTool).toHaveBeenCalledWith(
				expect.anything(),
				expect.anything(),
				expect.objectContaining({ timeout: 7777, signal: abort.signal }),
			);
		});

		it('includes structuredContent in the response only when it is a non-empty object', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({ tools: [sampleTool] });
			vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({
				content: [{ type: 'text', text: 'ok' }],
				structuredContent: { id: 'abc' },
			});
			vi.spyOn(Client.prototype, 'close').mockResolvedValue();

			const ctx = createExecuteCtx([{ json: { tool: buildMcpToolName('MCP', 'search') } }]);

			const result = await executeMcpTool(ctx, () => baseConfig);

			expect(result[0][0].json).toEqual({
				response: [{ type: 'text', text: 'ok' }],
				structuredContent: { id: 'abc' },
			});
		});

		it('omits structuredContent when it is null', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({ tools: [sampleTool] });
			vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({
				content: [{ type: 'text', text: 'ok' }],
				toolResult: undefined,
				structuredContent: null,
			});
			vi.spyOn(Client.prototype, 'close').mockResolvedValue();

			const ctx = createExecuteCtx([{ json: { tool: buildMcpToolName('MCP', 'search') } }]);

			const result = await executeMcpTool(ctx, () => baseConfig);

			expect(result[0][0].json).toEqual({
				response: [{ type: 'text', text: 'ok' }],
			});
		});

		it('closes the client even when the call throws', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({ tools: [sampleTool] });
			vi.spyOn(Client.prototype, 'callTool').mockRejectedValue(new Error('network'));
			const closeSpy = vi.spyOn(Client.prototype, 'close').mockResolvedValue();

			const ctx = createExecuteCtx([{ json: { tool: buildMcpToolName('MCP', 'search') } }]);

			await expect(executeMcpTool(ctx, () => baseConfig)).rejects.toThrow('network');
			expect(closeSpy).toHaveBeenCalled();
		});

		// A tool result flagged `isError` must throw rather than be returned as node
		// output. Only a thrown error reaches the execution engine's node-failure
		// handling, which is what routes the error back to the calling agent.
		it('throws with the tool error text when the tool result is flagged isError (v1.3+)', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({ tools: [sampleTool] });
			vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({
				isError: true,
				content: [{ type: 'text', text: 'MCP error -32602: bad arguments' }],
			});

			const ctx = createExecuteCtx([{ json: { tool: buildMcpToolName('MCP', 'search') } }], {
				getNode: vi.fn(() => mock<INode>({ typeVersion: 1.3, name: 'MCP', type: 'mcp' })),
			});

			await expect(executeMcpTool(ctx, () => baseConfig)).rejects.toThrow(
				'MCP error -32602: bad arguments',
			);
		});

		// Throwing on isError only applies to typeVersion >= 1.3; older nodes
		// pass the flagged result through as normal output.
		it('returns the flagged result without throwing for nodes before v1.3', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({ tools: [sampleTool] });
			vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({
				isError: true,
				content: [{ type: 'text', text: 'some error' }],
			});
			vi.spyOn(Client.prototype, 'close').mockResolvedValue();

			const ctx = createExecuteCtx([{ json: { tool: buildMcpToolName('MCP', 'search') } }], {
				getNode: vi.fn(() => mock<INode>({ typeVersion: 1.2, name: 'MCP', type: 'mcp' })),
			});

			const result = await executeMcpTool(ctx, () => baseConfig);

			expect(result[0][0].json).toEqual({
				response: [{ type: 'text', text: 'some error' }],
			});
		});
		describe('Tool argument restoration and metadata stripping', () => {
			it('restores user `tool` argument and strips metadata', async () => {
				vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
				vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
					tools: [
						{
							name: 'search',
							description: '',
							inputSchema: {
								type: 'object' as const,
								properties: {
									tool: { type: 'string' },
									extra: { type: 'string' },
								},
								additionalProperties: false,
							},
						},
					],
				});
				const callTool = vi
					.spyOn(Client.prototype, 'callTool')
					.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
				vi.spyOn(Client.prototype, 'close').mockResolvedValue();

				const ctx = createExecuteCtx([
					{
						json: {
							tool: buildMcpToolName('MCP', 'search'),
							_n8nOriginalToolArg: { tool: 'user-value' },
							toolCallId: 'abc',
							extra: 'data',
						},
					},
				]);

				await executeMcpTool(ctx, () => baseConfig);

				expect(callTool).toHaveBeenCalledWith(
					{ name: 'search', arguments: { tool: 'user-value', extra: 'data' } },
					expect.anything(),
					expect.anything(),
				);
			});

			it('does not restore when stash key is absent (backward compat)', async () => {
				vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
				vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
					tools: [
						{
							name: 'search',
							description: '',
							inputSchema: {
								type: 'object' as const,
								properties: { extra: { type: 'string' } },
								additionalProperties: false,
							},
						},
					],
				});
				const callTool = vi
					.spyOn(Client.prototype, 'callTool')
					.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
				vi.spyOn(Client.prototype, 'close').mockResolvedValue();

				const ctx = createExecuteCtx([
					{
						json: {
							tool: buildMcpToolName('MCP', 'search'),
							extra: 'data',
						},
					},
				]);

				await executeMcpTool(ctx, () => baseConfig);

				expect(callTool).toHaveBeenCalledWith(
					{ name: 'search', arguments: { extra: 'data' } },
					expect.anything(),
					expect.anything(),
				);
			});

			it('drops restored tool if not in schema', async () => {
				vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
				vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
					tools: [
						{
							name: 'search',
							description: '',
							inputSchema: {
								type: 'object' as const,
								properties: { extra: { type: 'string' } },
								additionalProperties: false,
							},
						},
					],
				});
				const callTool = vi
					.spyOn(Client.prototype, 'callTool')
					.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
				vi.spyOn(Client.prototype, 'close').mockResolvedValue();

				const ctx = createExecuteCtx([
					{
						json: {
							tool: buildMcpToolName('MCP', 'search'),
							_n8nOriginalToolArg: { tool: 'user-value' },
							extra: 'data',
						},
					},
				]);

				await executeMcpTool(ctx, () => baseConfig);

				expect(callTool).toHaveBeenCalledWith(
					{ name: 'search', arguments: { extra: 'data' } },
					expect.anything(),
					expect.anything(),
				);
			});

			it('strips engine toolCallId when additional properties are allowed', async () => {
				vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
				vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
					tools: [
						{
							name: 'search',
							description: '',
							inputSchema: {
								type: 'object' as const,
								properties: { extra: { type: 'string' } },
								additionalProperties: true,
							},
						},
					],
				});
				const callTool = vi
					.spyOn(Client.prototype, 'callTool')
					.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
				vi.spyOn(Client.prototype, 'close').mockResolvedValue();

				const ctx = createExecuteCtx([
					{
						json: {
							tool: buildMcpToolName('MCP', 'search'),
							toolCallId: 'abc',
							extra: 'data',
						},
					},
				]);

				await executeMcpTool(ctx, () => baseConfig);

				expect(callTool).toHaveBeenCalledWith(
					{ name: 'search', arguments: { extra: 'data' } },
					expect.anything(),
					expect.anything(),
				);
			});

			it('restores a user toolCallId when it is declared in the MCP schema', async () => {
				vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
				vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
					tools: [
						{
							name: 'search',
							description: '',
							inputSchema: {
								type: 'object' as const,
								properties: {
									toolCallId: { type: 'string' },
									extra: { type: 'string' },
								},
								additionalProperties: true,
							},
						},
					],
				});
				const callTool = vi
					.spyOn(Client.prototype, 'callTool')
					.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
				vi.spyOn(Client.prototype, 'close').mockResolvedValue();

				const ctx = createExecuteCtx([
					{
						json: {
							tool: buildMcpToolName('MCP', 'search'),
							toolCallId: 'engine-id',
							_n8nOriginalToolArg: { toolCallId: 'user-id' },
							extra: 'data',
						},
					},
				]);

				await executeMcpTool(ctx, () => baseConfig);

				expect(callTool).toHaveBeenCalledWith(
					{ name: 'search', arguments: { toolCallId: 'user-id', extra: 'data' } },
					expect.anything(),
					expect.anything(),
				);
			});

			it('restores optional tool when present in schema', async () => {
				vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
				vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
					tools: [
						{
							name: 'search',
							description: '',
							inputSchema: {
								type: 'object' as const,
								properties: {
									tool: { type: 'string' },
									extra: { type: 'string' },
								},
								required: ['extra'],
								additionalProperties: false,
							},
						},
					],
				});
				const callTool = vi
					.spyOn(Client.prototype, 'callTool')
					.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
				vi.spyOn(Client.prototype, 'close').mockResolvedValue();

				const ctx = createExecuteCtx([
					{
						json: {
							tool: buildMcpToolName('MCP', 'search'),
							_n8nOriginalToolArg: { tool: 'user-value' },
							extra: 'data',
						},
					},
				]);

				await executeMcpTool(ctx, () => baseConfig);

				expect(callTool).toHaveBeenCalledWith(
					{ name: 'search', arguments: { tool: 'user-value', extra: 'data' } },
					expect.anything(),
					expect.anything(),
				);
			});
		});
	});

	describe('executeMcpTool session cache', () => {
		let manager: McpClientsManager;

		function createCachedCtx(executionId: string, overrides: Record<string, unknown> = {}) {
			return mock<IExecuteFunctions>({
				getNode: vi.fn(() => mock<INode>({ typeVersion: 1.4, name: 'MCP', type: 'mcp' })),
				logger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
				getInputData: vi.fn(() => [{ json: { tool: buildMcpToolName('MCP', 'search') } }]),
				getExecutionId: vi.fn(() => executionId),
				getExecutionCancelSignal: vi.fn(() => undefined),
				onExecutionCancellation: vi.fn(),
				...egressHelpers<IExecuteFunctions>(),
				...overrides,
			} as Partial<IExecuteFunctions>);
		}

		let toolListCache: McpToolListCache;

		beforeEach(() => {
			const cacheConfig = { cacheTtl: 300_000, cacheMaxSize: 500 } as never;
			manager = new McpClientsManager(cacheConfig);
			toolListCache = new McpToolListCache(cacheConfig);
			vi.mocked(Container.get).mockImplementation(((cls: unknown) =>
				cls === McpToolListCache ? toolListCache : manager) as never);
		});

		afterEach(() => {
			manager.shutdown();
			toolListCache.shutdown();
		});

		it('reuses one client across execute calls within the same execution', async () => {
			const connect = vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({ tools: [sampleTool] });
			vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({ content: [] });
			const close = vi.spyOn(Client.prototype, 'close').mockResolvedValue();

			const ctx = createCachedCtx('exec-1');
			await executeMcpTool(ctx, () => baseConfig, { enableSessionCache: true });
			await executeMcpTool(ctx, () => baseConfig, { enableSessionCache: true });

			expect(connect).toHaveBeenCalledTimes(1);
			expect(Client.prototype.callTool).toHaveBeenCalledTimes(2);
			expect(close).not.toHaveBeenCalled();
			expect(manager.size).toBe(1);
		});

		it('calls no tool when the tool filter of the item excludes every tool', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({ tools: [sampleTool] });
			vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({ content: [] });
			vi.spyOn(Client.prototype, 'close').mockResolvedValue();
			const config: ResolvedMcpConfig = {
				...baseConfig,
				toolFilter: { mode: 'except', includeTools: [], excludeTools: ['search'] },
			};

			await expect(
				executeMcpTool(createCachedCtx('exec-1'), () => config, { enableSessionCache: true }),
			).rejects.toThrow('MCP Server returned no tools');
			expect(Client.prototype.callTool).not.toHaveBeenCalled();
		});

		it('opens one client per execution, so a cached client never sends another execution trace context', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({ tools: [sampleTool] });
			vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({ content: [] });
			vi.spyOn(Client.prototype, 'close').mockResolvedValue();

			await executeMcpTool(createCachedCtx('exec-1'), () => baseConfig, {
				enableSessionCache: true,
			});
			await executeMcpTool(createCachedCtx('exec-2'), () => baseConfig, {
				enableSessionCache: true,
			});

			expect(manager.size).toBe(2);
		});

		it('opens a fresh client per call when the cache is disabled', async () => {
			const connect = vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({ tools: [sampleTool] });
			vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({ content: [] });
			const close = vi.spyOn(Client.prototype, 'close').mockResolvedValue();

			const ctx = createCachedCtx('exec-1');
			await executeMcpTool(ctx, () => baseConfig);
			await executeMcpTool(ctx, () => baseConfig);

			expect(connect).toHaveBeenCalledTimes(2);
			expect(close).toHaveBeenCalledTimes(2);
		});

		it('bypasses the cache when there is no execution id', async () => {
			const connect = vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({ tools: [sampleTool] });
			vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({ content: [] });
			const close = vi.spyOn(Client.prototype, 'close').mockResolvedValue();

			const ctx = createCachedCtx('');
			await executeMcpTool(ctx, () => baseConfig, { enableSessionCache: true });
			await executeMcpTool(ctx, () => baseConfig, { enableSessionCache: true });

			expect(connect).toHaveBeenCalledTimes(2);
			expect(close).toHaveBeenCalledTimes(2);
			expect(manager.size).toBe(0);
		});

		it('does not share the cache across different executions', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({ tools: [sampleTool] });
			vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({ content: [] });
			vi.spyOn(Client.prototype, 'close').mockResolvedValue();

			await executeMcpTool(createCachedCtx('exec-1'), () => baseConfig, {
				enableSessionCache: true,
			});
			await executeMcpTool(createCachedCtx('exec-2'), () => baseConfig, {
				enableSessionCache: true,
			});

			expect(Client.prototype.connect).toHaveBeenCalledTimes(2);
			expect(manager.size).toBe(2);
		});

		it.each(['onExecutionCancellation', 'onExecutionFinish'] as const)(
			'closes and evicts the cached client on %s',
			async (hookName) => {
				vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
				vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({ tools: [sampleTool] });
				vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({ content: [] });
				const close = vi.spyOn(Client.prototype, 'close').mockResolvedValue();

				const handlers: Array<() => void> = [];
				const ctx = createCachedCtx('exec-1', {
					[hookName]: vi.fn((handler: () => void) => handlers.push(handler)),
				});

				await executeMcpTool(ctx, () => baseConfig, { enableSessionCache: true });
				expect(manager.size).toBe(1);
				expect(toolListCache.size).toBe(1);

				for (const handler of handlers) handler();
				expect(manager.size).toBe(0);
				expect(toolListCache.size).toBe(0);
				await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
			},
		);
	});

	describe('tool list reuse across agent iterations', () => {
		const services = new Map<unknown, unknown>();
		const cacheConfig = { cacheTtl: 300_000, cacheMaxSize: 500 };

		function createIterationCtx(
			executionId: string,
			typeVersion: number,
			overrides: Record<string, unknown> = {},
		) {
			return createSupplyDataCtx({
				getNode: vi.fn(() => mock<INode>({ typeVersion, name: 'MCP', type: 'mcp' })),
				getExecutionId: vi.fn(() => executionId),
				getExecutionCancelSignal: vi.fn(() => undefined),
				onExecutionCancellation: vi.fn(),
				onExecutionFinish: vi.fn(),
				...overrides,
			});
		}

		beforeEach(() => {
			services.clear();
			// Build each DI service for real, once, with the test cache config.
			vi.mocked(Container.get).mockImplementation(((cls: new (config: unknown) => unknown) => {
				if (!services.has(cls)) services.set(cls, new cls(cacheConfig));
				return services.get(cls);
			}) as never);
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [sampleTool, { ...sampleTool, name: 'fetch' }],
			});
			vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({
				content: [{ type: 'text', text: 'ok' }],
			});
			vi.spyOn(Client.prototype, 'close').mockResolvedValue();
		});

		afterEach(() => {
			for (const service of services.values()) {
				(service as { shutdown?: () => void }).shutdown?.();
			}
		});

		it('connects and lists tools once when the agent builds the toolkit on every iteration', async () => {
			const ctx = createIterationCtx('exec-1', 1.4);

			for (let iteration = 0; iteration < 3; iteration++) {
				const result = await buildMcpToolkit(ctx, 0, baseConfig, { enableSessionCache: true });
				await result.closeFunction?.();
			}

			expect(Client.prototype.connect).toHaveBeenCalledTimes(1);
			expect(Client.prototype.listTools).toHaveBeenCalledTimes(1);
			expect(Client.prototype.close).not.toHaveBeenCalled();
		});

		it('gives the first tool call the connection that listed the tools', async () => {
			// One mock serves as the supply-data and the execute context of the same node.
			const ctx = createIterationCtx('exec-1', 1.4, {
				getInputData: vi.fn(() => [{ json: { tool: buildMcpToolName('MCP', 'search') } }]),
			});

			const result = await buildMcpToolkit(ctx, 0, baseConfig, { enableSessionCache: true });
			await executeMcpTool(ctx as unknown as IExecuteFunctions, () => baseConfig, {
				enableSessionCache: true,
			});

			expect(result.closeFunction).toBeUndefined();
			expect(Client.prototype.connect).toHaveBeenCalledTimes(1);
			expect(Client.prototype.listTools).toHaveBeenCalledTimes(1);
			expect(Client.prototype.callTool).toHaveBeenCalledTimes(1);
			// The tool call must run on the very client that connected and listed the tools.
			const [connectedClient] = vi.mocked(Client.prototype.connect).mock.contexts;
			expect(vi.mocked(Client.prototype.callTool).mock.contexts[0]).toBe(connectedClient);
		});

		it('reuses the cached tool list for tool calls on node versions without the session cache', async () => {
			const ctx = createIterationCtx('exec-1', 1.3, {
				getInputData: vi.fn(() => [{ json: { tool: buildMcpToolName('MCP', 'search') } }]),
			});

			const result = await buildMcpToolkit(ctx, 0, baseConfig);
			await result.closeFunction?.();
			await executeMcpTool(ctx as unknown as IExecuteFunctions, () => baseConfig);
			await executeMcpTool(ctx as unknown as IExecuteFunctions, () => baseConfig);

			// Each tool call still opens and closes its own session, as before.
			expect(Client.prototype.connect).toHaveBeenCalledTimes(3);
			expect(Client.prototype.close).toHaveBeenCalledTimes(3);
			expect(Client.prototype.callTool).toHaveBeenCalledTimes(2);
			expect(Client.prototype.listTools).toHaveBeenCalledTimes(1);
		});

		it('tells the agent why a tool call could not connect', async () => {
			const ctx = createIterationCtx('exec-1', 1.3);
			// The first run lists the tools, so the next run connects only when a tool is called.
			await (await buildMcpToolkit(ctx, 0, baseConfig)).closeFunction?.();
			const second = await buildMcpToolkit(ctx, 0, baseConfig);
			vi.mocked(Client.prototype.connect).mockRejectedValueOnce(new Error('connect ECONNREFUSED'));

			const [tool] = (second.response as StructuredToolkit).getTools();
			const output = await tool.invoke({ query: 'sales' });

			expect(String(output)).toContain('Could not connect to your MCP server');
			expect(String(output)).toContain('connect ECONNREFUSED');
		});

		it('keeps a separate tool list for items that resolve to a different server', async () => {
			vi.mocked(Client.prototype.listTools)
				.mockResolvedValueOnce({ tools: [sampleTool] })
				.mockResolvedValueOnce({ tools: [{ ...sampleTool, name: 'fetch' }] });
			const ctx = createIterationCtx('exec-1', 1.4);
			const otherServer = { ...baseConfig, endpointUrl: 'https://other.example.com/mcp' };

			const first = await buildMcpToolkit(ctx, 0, baseConfig, { enableSessionCache: true });
			const second = await buildMcpToolkit(ctx, 1, otherServer, { enableSessionCache: true });

			expect((first.response as StructuredToolkit).getTools().map((t) => t.name)).toEqual([
				'MCP_search',
			]);
			expect((second.response as StructuredToolkit).getTools().map((t) => t.name)).toEqual([
				'MCP_fetch',
			]);
			expect(Client.prototype.connect).toHaveBeenCalledTimes(2);
		});

		it('applies the tool filter of each item to the cached tool list', async () => {
			const ctx = createIterationCtx('exec-1', 1.4);

			await buildMcpToolkit(ctx, 0, baseConfig, { enableSessionCache: true });
			const filtered = await buildMcpToolkit(
				ctx,
				1,
				{
					...baseConfig,
					toolFilter: { mode: 'except', includeTools: [], excludeTools: ['search'] },
				},
				{ enableSessionCache: true },
			);

			expect((filtered.response as StructuredToolkit).getTools().map((t) => t.name)).toEqual([
				'MCP_fetch',
			]);
			expect(Client.prototype.listTools).toHaveBeenCalledTimes(1);
		});

		it('reconnects for a tool call after the idle timeout closed the cached client', async () => {
			vi.useFakeTimers({ toFake: ['Date'] });
			try {
				const ctx = createIterationCtx('exec-1', 1.4);
				const result = await buildMcpToolkit(ctx, 0, baseConfig, { enableSessionCache: true });
				const [tool] = (result.response as StructuredToolkit).getTools();

				vi.setSystemTime(Date.now() + cacheConfig.cacheTtl + 1);
				(services.get(McpClientsManager) as McpClientsManager).evictStale();

				expect(await tool.invoke({ query: 'sales' })).toBe(
					JSON.stringify([{ type: 'text', text: 'ok' }]),
				);
				expect(Client.prototype.close).toHaveBeenCalledTimes(1);
				expect(Client.prototype.connect).toHaveBeenCalledTimes(2);
			} finally {
				vi.useRealTimers();
			}
		});

		it('keeps one session per agent run for node versions without the session cache', async () => {
			const ctx = createIterationCtx('exec-1', 1.3);

			// First run: the connection that lists the tools serves the run and closes with it.
			const first = await buildMcpToolkit(ctx, 0, baseConfig);
			await first.closeFunction?.();
			expect(Client.prototype.connect).toHaveBeenCalledTimes(1);
			expect(Client.prototype.close).toHaveBeenCalledTimes(1);

			// Next run: the tool list is cached, so the run connects only when a tool is called.
			const second = await buildMcpToolkit(ctx, 0, baseConfig);
			expect(Client.prototype.connect).toHaveBeenCalledTimes(1);
			const [tool] = (second.response as StructuredToolkit).getTools();
			await tool.invoke({ query: 'sales' });
			await tool.invoke({ query: 'sales' });
			expect(Client.prototype.connect).toHaveBeenCalledTimes(2);

			await second.closeFunction?.();
			expect(Client.prototype.close).toHaveBeenCalledTimes(2);
			expect(Client.prototype.listTools).toHaveBeenCalledTimes(1);
		});

		it('does not reconnect for a tool call after the toolkit was closed', async () => {
			const ctx = createIterationCtx('exec-1', 1.3);
			const result = await buildMcpToolkit(ctx, 0, baseConfig);
			const [tool] = (result.response as StructuredToolkit).getTools();

			await result.closeFunction?.();
			await tool.invoke({ query: 'sales' });

			expect(Client.prototype.connect).toHaveBeenCalledTimes(1);
			expect(Client.prototype.close).toHaveBeenCalledTimes(1);
			expect(Client.prototype.callTool).not.toHaveBeenCalled();
		});

		it('registers execution cleanup once for each run, not on every cache hit', async () => {
			const run = new AbortController().signal;
			const ctx = createIterationCtx('exec-1', 1.4, {
				getExecutionCancelSignal: vi.fn(() => run),
				getInputData: vi.fn(() => [{ json: { tool: buildMcpToolName('MCP', 'search') } }]),
			});

			for (let iteration = 0; iteration < 3; iteration++) {
				await buildMcpToolkit(ctx, 0, baseConfig, { enableSessionCache: true });
				await executeMcpTool(ctx as unknown as IExecuteFunctions, () => baseConfig, {
					enableSessionCache: true,
				});
			}

			// One registration for the tool list and one for the session client.
			expect(ctx.onExecutionFinish).toHaveBeenCalledTimes(2);
			expect(ctx.onExecutionCancellation).toHaveBeenCalledTimes(2);

			// A resumed execution has a new run, so the entries register again.
			vi.mocked(ctx.getExecutionCancelSignal).mockReturnValue(new AbortController().signal);
			await executeMcpTool(ctx as unknown as IExecuteFunctions, () => baseConfig, {
				enableSessionCache: true,
			});
			expect(ctx.onExecutionFinish).toHaveBeenCalledTimes(4);
		});

		it('removes the cached tool list when the execution finishes', async () => {
			const finishHandlers: Array<() => void> = [];
			const ctx = createIterationCtx('exec-1', 1.4, {
				onExecutionFinish: vi.fn((handler: () => void) => finishHandlers.push(handler)),
			});

			await buildMcpToolkit(ctx, 0, baseConfig, { enableSessionCache: true });
			for (const handler of finishHandlers) handler();
			await buildMcpToolkit(ctx, 0, baseConfig, { enableSessionCache: true });

			expect(Client.prototype.listTools).toHaveBeenCalledTimes(2);
		});
	});

	describe('loadMcpToolOptions', () => {
		it('returns INodePropertyOptions mapped from listTools', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({ tools: [sampleTool] });
			vi.spyOn(Client.prototype, 'close').mockResolvedValue();
			const ctx = mock<ILoadOptionsFunctions>({
				getNode: vi.fn(() => mock<INode>({ typeVersion: 1, name: 'MCP' })),
				...egressHelpers<ILoadOptionsFunctions>(),
			});

			const result = await loadMcpToolOptions(ctx, baseConnectionConfig);

			expect(result).toEqual([
				{
					name: sampleTool.name,
					value: sampleTool.name,
					description: sampleTool.description,
					inputSchema: sampleTool.inputSchema,
				},
			]);
		});

		it('throws NodeOperationError when connect fails', async () => {
			vi.spyOn(Client.prototype, 'connect').mockRejectedValue(new Error('boom'));
			const ctx = mock<ILoadOptionsFunctions>({
				getNode: vi.fn(() => mock<INode>({ typeVersion: 1, name: 'MCP' })),
				...egressHelpers<ILoadOptionsFunctions>(),
			});

			await expect(loadMcpToolOptions(ctx, baseConnectionConfig)).rejects.toThrow(
				NodeOperationError,
			);
		});

		it('closes the client even when listing fails', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockRejectedValue(new Error('list-failed'));
			const closeSpy = vi.spyOn(Client.prototype, 'close').mockResolvedValue();
			const ctx = mock<ILoadOptionsFunctions>({
				getNode: vi.fn(() => mock<INode>({ typeVersion: 1, name: 'MCP' })),
				...egressHelpers<ILoadOptionsFunctions>(),
			});

			await expect(loadMcpToolOptions(ctx, baseConnectionConfig)).rejects.toThrow('list-failed');
			expect(closeSpy).toHaveBeenCalled();
		});
	});
});
