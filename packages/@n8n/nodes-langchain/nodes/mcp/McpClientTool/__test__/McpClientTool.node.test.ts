import { convertToOpenAITool } from '@langchain/core/utils/function_calling';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { McpError, ErrorCode, CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { proxyFetch } from '@n8n/ai-utilities';
import { Container } from '@n8n/di';
import { createResultOk } from '@n8n/utils/result';
import { StructuredToolkit } from 'n8n-core';
import {
	type IExecuteFunctions,
	NodeConnectionTypes,
	NodeOperationError,
	type ILoadOptionsFunctions,
	type INode,
	type ISupplyDataFunctions,
	type NodeEgressFilter,
	jsonParse,
} from 'n8n-workflow';
import type { MockedFunction } from 'vitest';
import { mock, mockDeep } from 'vitest-mock-extended';

import { McpClientsManager } from '../../shared/McpClientsManager';
import { getTools } from '../loadOptions';
import { McpClientTool } from '../McpClientTool.node';
import { buildMcpToolName } from '../utils';

vi.mock('@modelcontextprotocol/sdk/client/sse.js');
vi.mock('@modelcontextprotocol/sdk/client/index.js');
vi.mock('@n8n/ai-utilities', async () => {
	const actual = await vi.importActual('@n8n/ai-utilities');
	return {
		...(actual as Record<string, unknown>),
		proxyFetch: vi.fn(),
	};
});

const mockedProxyFetch = proxyFetch as MockedFunction<typeof proxyFetch>;

const createTestEgressFilter = (): NodeEgressFilter => ({
	validateUrl: vi.fn().mockResolvedValue(createResultOk(undefined)),
	validateConnectionHost: vi.fn().mockReturnValue(createResultOk(undefined)),
	createSecureLookup: vi.fn().mockReturnValue(vi.fn()),
	validateRedirectSync: vi.fn(),
});

const egressHelpers = <T extends { helpers: unknown }>(): Partial<T> =>
	({
		helpers: { getSecureEgressFilter: vi.fn(() => createTestEgressFilter()) },
	}) as Partial<T>;

describe('McpClientTool', () => {
	beforeEach(() => {
		vi.resetAllMocks();
		vi.restoreAllMocks();
	});

	describe('loadOptions: getTools', () => {
		it('should return a list of tools', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'MyTool',
						description: 'MyTool does something',
						inputSchema: { type: 'object', properties: { input: { type: 'string' } } },
					},
				],
			});

			const result = await getTools.call(
				mock<ILoadOptionsFunctions>({
					...egressHelpers<ILoadOptionsFunctions>(),
					getNode: vi.fn(() => mock<INode>({ typeVersion: 1 })),
					getNodeParameter: vi.fn((key: string) => {
						const parameters: Record<string, unknown> = {
							authentication: 'none',
						};
						return parameters[key] as never;
					}),
				}),
			);

			expect(result).toEqual([
				{
					description: 'MyTool does something',
					name: 'MyTool',
					value: 'MyTool',
					inputSchema: { type: 'object', properties: { input: { type: 'string' } } },
				},
			]);
		});

		it('should handle errors', async () => {
			vi.spyOn(Client.prototype, 'connect').mockRejectedValue(new Error('Fail!'));
			const node = mock<INode>({ typeVersion: 1 });
			const mockLoadOptionsFunctions = mock<ILoadOptionsFunctions>({
				...egressHelpers<ILoadOptionsFunctions>(),
				getNode: vi.fn(() => node),
				getNodeParameter: vi.fn((key: string) => {
					const parameters: Record<string, unknown> = {
						authentication: 'none',
					};
					return parameters[key] as never;
				}),
			});

			await expect(getTools.call(mockLoadOptionsFunctions)).rejects.toBeInstanceOf(
				NodeOperationError,
			);

			await expect(getTools.call(mockLoadOptionsFunctions)).rejects.toThrow(
				'Could not connect to your MCP server',
			);
		});

		it('should close client after listing tools', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'MyTool',
						description: 'MyTool does something',
						inputSchema: { type: 'object', properties: { input: { type: 'string' } } },
					},
				],
			});
			const closeSpy = vi.spyOn(Client.prototype, 'close').mockResolvedValue();

			await getTools.call(
				mock<ILoadOptionsFunctions>({
					...egressHelpers<ILoadOptionsFunctions>(),
					getNode: vi.fn(() => mock<INode>({ typeVersion: 1 })),
					getNodeParameter: vi.fn((key: string) => {
						const parameters: Record<string, unknown> = {
							authentication: 'none',
						};
						return parameters[key] as never;
					}),
				}),
			);

			expect(closeSpy).toHaveBeenCalled();
		});
	});

	describe('supplyData', () => {
		it('should return a valid toolkit with usable tools (that returns a string)', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({
				content: [{ type: 'text', text: 'result from tool' }],
			});
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'MyTool1',
						description: 'MyTool1 does something',
						inputSchema: { type: 'object', properties: { input: { type: 'string' } } },
					},
					{
						name: 'MyTool2',
						description: 'MyTool2 does something',
						inputSchema: { type: 'object', properties: { input2: { type: 'string' } } },
					},
				],
			});

			const supplyDataResult = await new McpClientTool().supplyData.call(
				mock<ISupplyDataFunctions>({
					...egressHelpers<ISupplyDataFunctions>(),
					getNode: vi.fn(() => mock<INode>({ typeVersion: 1, name: 'MCP Client' })),
					logger: { debug: vi.fn(), error: vi.fn() },
					addInputData: vi.fn(() => ({ index: 0 })),
					getNodeParameter: vi.fn((key: string) => {
						const parameters: Record<string, unknown> = {
							authentication: 'none',
						};
						return parameters[key] as never;
					}),
				}),
				0,
			);

			expect(supplyDataResult.closeFunction).toBeInstanceOf(Function);
			expect(supplyDataResult.response).toBeInstanceOf(StructuredToolkit);

			const tools = (supplyDataResult.response as StructuredToolkit).getTools();
			expect(tools).toHaveLength(2);

			const toolCallResult = await tools[0].invoke({ input: 'foo' });
			expect(toolCallResult).toEqual(JSON.stringify([{ type: 'text', text: 'result from tool' }]));
		});

		it('should support selecting tools to expose', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'MyTool1',
						description: 'MyTool1 does something',
						inputSchema: { type: 'object', properties: { input: { type: 'string' } } },
					},
					{
						name: 'MyTool2',
						description: 'MyTool2 does something',
						inputSchema: { type: 'object', properties: { input2: { type: 'string' } } },
					},
				],
			});

			const supplyDataResult = await new McpClientTool().supplyData.call(
				mock<ISupplyDataFunctions>({
					...egressHelpers<ISupplyDataFunctions>(),
					getNode: vi.fn(() =>
						mock<INode>({
							typeVersion: 1,
							name: 'MCP Client',
						}),
					),
					getNodeParameter: vi.fn((key, _index) => {
						const parameters: Record<string, any> = {
							include: 'selected',
							includeTools: ['MyTool2'],
							authentication: 'none',
						};
						return parameters[key];
					}),
					logger: { debug: vi.fn(), error: vi.fn() },
					addInputData: vi.fn(() => ({ index: 0 })),
				}),
				0,
			);

			expect(supplyDataResult.closeFunction).toBeInstanceOf(Function);
			expect(supplyDataResult.response).toBeInstanceOf(StructuredToolkit);

			const tools = (supplyDataResult.response as StructuredToolkit).getTools();
			expect(tools).toHaveLength(1);
			expect(tools[0].name).toBe(buildMcpToolName('MCP Client', 'MyTool2'));
		});

		it('should support selecting tools to exclude', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'MyTool1',
						description: 'MyTool1 does something',
						inputSchema: { type: 'object', properties: { input: { type: 'string' } } },
					},
					{
						name: 'MyTool2',
						description: 'MyTool2 does something',
						inputSchema: { type: 'object', properties: { input2: { type: 'string' } } },
					},
				],
			});

			const supplyDataResult = await new McpClientTool().supplyData.call(
				mock<ISupplyDataFunctions>({
					...egressHelpers<ISupplyDataFunctions>(),
					getNode: vi.fn(() =>
						mock<INode>({
							typeVersion: 1,
							name: 'MCP Client',
						}),
					),
					getNodeParameter: vi.fn((key, _index) => {
						const parameters: Record<string, any> = {
							include: 'except',
							excludeTools: ['MyTool2'],
							authentication: 'none',
						};
						return parameters[key];
					}),
					logger: { debug: vi.fn(), error: vi.fn() },
					addInputData: vi.fn(() => ({ index: 0 })),
				}),
				0,
			);

			expect(supplyDataResult.closeFunction).toBeInstanceOf(Function);
			expect(supplyDataResult.response).toBeInstanceOf(StructuredToolkit);

			const tools = (supplyDataResult.response as StructuredToolkit).getTools();
			expect(tools).toHaveLength(1);
			expect(tools[0].name).toBe(buildMcpToolName('MCP Client', 'MyTool1'));
		});

		it('should support header auth', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'MyTool1',
						description: 'MyTool1 does something',
						inputSchema: { type: 'object', properties: { input: { type: 'string' } } },
					},
				],
			});

			mockedProxyFetch.mockResolvedValue(new Response('ok', { status: 200 }));

			const supplyDataResult = await new McpClientTool().supplyData.call(
				mock<ISupplyDataFunctions>({
					...egressHelpers<ISupplyDataFunctions>(),
					getNode: vi.fn(() => mock<INode>({ typeVersion: 1, name: 'MCP Client' })),
					getNodeParameter: vi.fn((key, _index) => {
						const parameters: Record<string, any> = {
							include: 'except',
							excludeTools: ['MyTool2'],
							authentication: 'headerAuth',
							sseEndpoint: 'https://my-mcp-endpoint.ai/sse',
						};
						return parameters[key];
					}),
					logger: { debug: vi.fn(), error: vi.fn() },
					addInputData: vi.fn(() => ({ index: 0 })),
					getCredentials: vi.fn().mockResolvedValue({ name: 'my-header', value: 'header-value' }),
				}),
				0,
			);

			expect(supplyDataResult.closeFunction).toBeInstanceOf(Function);
			expect(supplyDataResult.response).toBeInstanceOf(StructuredToolkit);

			const url = new URL('https://my-mcp-endpoint.ai/sse');
			expect(SSEClientTransport).toHaveBeenCalledTimes(1);
			expect(SSEClientTransport).toHaveBeenCalledWith(url, {
				eventSourceInit: { fetch: expect.any(Function) },
				fetch: expect.any(Function),
				redirectPolicy: 'follow',
			});

			// Verify the eventSourceInit fetch injects auth headers and Accept header
			const customFetch = vi.mocked(SSEClientTransport).mock.calls[0][1]?.eventSourceInit?.fetch;
			await customFetch?.(url, {} as any);
			expect(mockedProxyFetch).toHaveBeenCalledOnce();
			const [{ input: requestedUrl, init: requestInit }] = mockedProxyFetch.mock.calls[0];
			expect(requestedUrl).toBe(url);
			expect(requestInit?.redirect).toBe('manual');
			const sentHeaders = new Headers(requestInit?.headers);
			expect(sentHeaders.get('accept')).toBe('text/event-stream');
			expect(sentHeaders.get('my-header')).toBe('header-value');
		});

		it('should support bearer auth', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'MyTool1',
						description: 'MyTool1 does something',
						inputSchema: { type: 'object', properties: { input: { type: 'string' } } },
					},
				],
			});

			mockedProxyFetch.mockResolvedValue(new Response('ok', { status: 200 }));

			const supplyDataResult = await new McpClientTool().supplyData.call(
				mock<ISupplyDataFunctions>({
					...egressHelpers<ISupplyDataFunctions>(),
					getNode: vi.fn(() => mock<INode>({ typeVersion: 1, name: 'MCP Client' })),
					getNodeParameter: vi.fn((key, _index) => {
						const parameters: Record<string, any> = {
							include: 'except',
							excludeTools: ['MyTool2'],
							authentication: 'bearerAuth',
							sseEndpoint: 'https://my-mcp-endpoint.ai/sse',
						};
						return parameters[key];
					}),
					logger: { debug: vi.fn(), error: vi.fn() },
					addInputData: vi.fn(() => ({ index: 0 })),
					getCredentials: vi.fn().mockResolvedValue({ token: 'my-token' }),
				}),
				0,
			);

			expect(supplyDataResult.closeFunction).toBeInstanceOf(Function);
			expect(supplyDataResult.response).toBeInstanceOf(StructuredToolkit);

			const url = new URL('https://my-mcp-endpoint.ai/sse');
			expect(SSEClientTransport).toHaveBeenCalledTimes(1);
			expect(SSEClientTransport).toHaveBeenCalledWith(url, {
				eventSourceInit: { fetch: expect.any(Function) },
				fetch: expect.any(Function),
				redirectPolicy: 'follow',
			});

			// Verify the eventSourceInit fetch injects auth headers and Accept header
			const customFetch = vi.mocked(SSEClientTransport).mock.calls[0][1]?.eventSourceInit?.fetch;
			await customFetch?.(url, {} as any);
			expect(mockedProxyFetch).toHaveBeenCalledOnce();
			const [{ input: requestedUrl, init: requestInit }] = mockedProxyFetch.mock.calls[0];
			expect(requestedUrl).toBe(url);
			expect(requestInit?.redirect).toBe('manual');
			const sentHeaders = new Headers(requestInit?.headers);
			expect(sentHeaders.get('accept')).toBe('text/event-stream');
			expect(sentHeaders.get('authorization')).toBe('Bearer my-token');
		});

		it('should successfully execute a tool', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({
				toolResult: 'Sunny',
				content: [],
			});
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'Weather Tool',
						description: 'Gets the current weather',
						inputSchema: { type: 'object', properties: { location: { type: 'string' } } },
					},
				],
			});

			const supplyDataResult = await new McpClientTool().supplyData.call(
				mock<ISupplyDataFunctions>({
					...egressHelpers<ISupplyDataFunctions>(),
					getNode: vi.fn(() =>
						mock<INode>({
							typeVersion: 1,
							name: 'MCP Client',
						}),
					),
					logger: { debug: vi.fn(), error: vi.fn() },
					addInputData: vi.fn(() => ({ index: 0 })),
					getNodeParameter: vi.fn((key: string) => {
						const parameters: Record<string, unknown> = {
							authentication: 'none',
						};
						return parameters[key] as never;
					}),
				}),
				0,
			);

			expect(supplyDataResult.closeFunction).toBeInstanceOf(Function);
			expect(supplyDataResult.response).toBeInstanceOf(StructuredToolkit);

			const tools = (supplyDataResult.response as StructuredToolkit).getTools();
			const toolResult: string = await tools[0].invoke({ location: 'Berlin' });
			expect(toolResult).toEqual('Sunny');
		});

		it('should send the schemas of $defs references to the model', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			// The MCP Python SDK and FastMCP send a Pydantic model argument as a $defs reference.
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'search_orders',
						description: 'Search orders',
						inputSchema: {
							type: 'object',
							properties: { request: { $ref: '#/$defs/SearchRequest' } },
							required: ['request'],
							$defs: {
								SearchRequest: {
									type: 'object',
									properties: { customer_id: { type: 'string' } },
									required: ['customer_id'],
								},
							},
						},
					},
				],
			});

			const supplyDataResult = await new McpClientTool().supplyData.call(
				mock<ISupplyDataFunctions>({
					...egressHelpers<ISupplyDataFunctions>(),
					getNode: vi.fn(() => mock<INode>({ typeVersion: 1, name: 'MCP Client' })),
					logger: { debug: vi.fn(), error: vi.fn() },
					addInputData: vi.fn(() => ({ index: 0 })),
					getNodeParameter: vi.fn((key: string) => {
						const parameters: Record<string, unknown> = {
							authentication: 'none',
						};
						return parameters[key] as never;
					}),
				}),
				0,
			);

			const [tool] = (supplyDataResult.response as StructuredToolkit).getTools();
			expect(convertToOpenAITool(tool).function.parameters).toMatchObject({
				properties: {
					request: {
						type: 'object',
						properties: { customer_id: { type: 'string' } },
						required: ['customer_id'],
					},
				},
				required: ['request'],
			});
		});

		it('should prioritize structuredContent over content for tool execution', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({
				content: [{ type: 'text', text: 'Success' }],
				structuredContent: { id: '123', status: 'active' },
			});
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'Status Tool',
						description: 'Gets the current status',
						inputSchema: { type: 'object', properties: {} },
					},
				],
			});

			const supplyDataResult = await new McpClientTool().supplyData.call(
				mock<ISupplyDataFunctions>({
					...egressHelpers<ISupplyDataFunctions>(),
					getNode: vi.fn(() => mock<INode>({ typeVersion: 1, name: 'MCP Client' })),
					logger: { debug: vi.fn(), error: vi.fn() },
					addInputData: vi.fn(() => ({ index: 0 })),
					getNodeParameter: vi.fn((key: string) => {
						const parameters: Record<string, unknown> = {
							authentication: 'none',
						};
						return parameters[key] as never;
					}),
				}),
				0,
			);

			const tools = (supplyDataResult.response as StructuredToolkit).getTools();
			const toolResult: string = await tools[0].invoke({});
			expect(jsonParse(toolResult)).toEqual({ id: '123', status: 'active' });
		});

		it('should fall back to content when structuredContent is null', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({
				content: [{ type: 'text', text: 'result from tool' }],
				toolResult: undefined,
				structuredContent: null,
			});
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'Status Tool',
						description: 'Gets the current status',
						inputSchema: { type: 'object', properties: {} },
					},
				],
			});

			const supplyDataResult = await new McpClientTool().supplyData.call(
				mock<ISupplyDataFunctions>({
					...egressHelpers<ISupplyDataFunctions>(),
					getNode: vi.fn(() => mock<INode>({ typeVersion: 1, name: 'MCP Client' })),
					logger: { debug: vi.fn(), error: vi.fn() },
					addInputData: vi.fn(() => ({ index: 0 })),
					getNodeParameter: vi.fn((key: string) => {
						const parameters: Record<string, unknown> = {
							authentication: 'none',
						};
						return parameters[key] as never;
					}),
				}),
				0,
			);

			const tools = (supplyDataResult.response as StructuredToolkit).getTools();
			const toolResult: string = await tools[0].invoke({});
			expect(toolResult).toEqual(JSON.stringify([{ type: 'text', text: 'result from tool' }]));
		});

		it('should return empty object directly when structuredContent is an empty object', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({
				content: [{ type: 'text', text: 'result from tool' }],
				toolResult: undefined,
				structuredContent: {},
			});
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'Status Tool',
						description: 'Gets the current status',
						inputSchema: { type: 'object', properties: {} },
					},
				],
			});

			const supplyDataResult = await new McpClientTool().supplyData.call(
				mock<ISupplyDataFunctions>({
					...egressHelpers<ISupplyDataFunctions>(),
					getNode: vi.fn(() => mock<INode>({ typeVersion: 1, name: 'MCP Client' })),
					logger: { debug: vi.fn(), error: vi.fn() },
					addInputData: vi.fn(() => ({ index: 0 })),
					getNodeParameter: vi.fn((key: string) => {
						const parameters: Record<string, unknown> = {
							authentication: 'none',
						};
						return parameters[key] as never;
					}),
				}),
				0,
			);

			const tools = (supplyDataResult.response as StructuredToolkit).getTools();
			const toolResult: string = await tools[0].invoke({});
			expect(toolResult).toEqual(JSON.stringify({}));
		});

		it('should handle tool errors', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({
				isError: true,
				toolResult: 'Weather unknown at location',
				content: [{ type: 'text', text: 'Weather unknown at location' }],
			});
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'Weather Tool',
						description: 'Gets the current weather',
						inputSchema: { type: 'object', properties: { location: { type: 'string' } } },
					},
				],
			});

			const supplyDataFunctions = mock<ISupplyDataFunctions>({
				...egressHelpers<ISupplyDataFunctions>(),
				getNode: vi.fn(() =>
					mock<INode>({
						typeVersion: 1,
						name: 'MCP Client',
					}),
				),
				logger: { debug: vi.fn(), error: vi.fn() },
				addInputData: vi.fn(() => ({ index: 0 })),
				getNodeParameter: vi.fn((key: string) => {
					const parameters: Record<string, unknown> = {
						authentication: 'none',
					};
					return parameters[key] as never;
				}),
			});
			const supplyDataResult = await new McpClientTool().supplyData.call(supplyDataFunctions, 0);

			expect(supplyDataResult.closeFunction).toBeInstanceOf(Function);
			expect(supplyDataResult.response).toBeInstanceOf(StructuredToolkit);

			const tools = (supplyDataResult.response as StructuredToolkit).getTools();
			const toolResult = await tools[0].invoke({ location: 'Berlin' });
			expect(toolResult).toEqual(
				JSON.stringify({
					isError: true,
					content: [{ type: 'text', text: 'Weather unknown at location' }],
				}),
			);
			expect(supplyDataFunctions.addOutputData).toHaveBeenCalledWith(
				NodeConnectionTypes.AiTool,
				0,
				expect.objectContaining({ message: 'Weather unknown at location' }),
			);
		});

		it('should not call MCP tool when execution is cancelled before tool invocation', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			const callToolSpy = vi
				.spyOn(Client.prototype, 'callTool')
				.mockResolvedValue({ content: [{ type: 'text', text: 'should not reach here' }] });
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'MyTool',
						description: 'MyTool does something',
						inputSchema: { type: 'object', properties: { input: { type: 'string' } } },
					},
				],
			});

			const abortController = new AbortController();

			const supplyDataResult = await new McpClientTool().supplyData.call(
				mock<ISupplyDataFunctions>({
					...egressHelpers<ISupplyDataFunctions>(),
					getNode: vi.fn(() => mock<INode>({ typeVersion: 1, name: 'MCP Client' })),
					logger: { debug: vi.fn(), error: vi.fn() },
					addInputData: vi.fn(() => ({ index: 0 })),
					getExecutionCancelSignal: vi.fn(() => abortController.signal),
					getNodeParameter: vi.fn((key: string) => {
						const parameters: Record<string, unknown> = {
							authentication: 'none',
						};
						return parameters[key] as never;
					}),
				}),
				0,
			);

			// Abort after supplyData returns but before tool invocation
			abortController.abort();

			const tools = (supplyDataResult.response as StructuredToolkit).getTools();
			const result = await tools[0].invoke({ input: 'foo' });

			expect(result).toEqual('Execution was cancelled');
			expect(callToolSpy).not.toHaveBeenCalled();
		});

		it('should short-circuit supplyData when execution is already cancelled', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'MyTool',
						description: 'MyTool does something',
						inputSchema: { type: 'object', properties: { input: { type: 'string' } } },
					},
				],
			});

			const abortController = new AbortController();
			abortController.abort();

			await expect(
				new McpClientTool().supplyData.call(
					mock<ISupplyDataFunctions>({
						...egressHelpers<ISupplyDataFunctions>(),
						getNode: vi.fn(() => mock<INode>({ typeVersion: 1, name: 'MCP Client' })),
						logger: { debug: vi.fn(), error: vi.fn() },
						addInputData: vi.fn(() => ({ index: 0 })),
						getExecutionCancelSignal: vi.fn(() => abortController.signal),
					}),
					0,
				),
			).rejects.toThrow('Execution was cancelled');

			expect(Client.prototype.connect).not.toHaveBeenCalled();
		});

		it('should pass abort signal to client.callTool options', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			const callToolSpy = vi
				.spyOn(Client.prototype, 'callTool')
				.mockResolvedValue({ content: [{ type: 'text', text: 'result' }] });
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'MyTool',
						description: 'MyTool does something',
						inputSchema: { type: 'object', properties: { input: { type: 'string' } } },
					},
				],
			});

			const abortController = new AbortController();

			const supplyDataResult = await new McpClientTool().supplyData.call(
				mock<ISupplyDataFunctions>({
					...egressHelpers<ISupplyDataFunctions>(),
					getNode: vi.fn(() => mock<INode>({ typeVersion: 1, name: 'MCP Client' })),
					logger: { debug: vi.fn(), error: vi.fn() },
					addInputData: vi.fn(() => ({ index: 0 })),
					getExecutionCancelSignal: vi.fn(() => abortController.signal),
					getNodeParameter: vi.fn((key: string) => {
						const parameters: Record<string, unknown> = {
							authentication: 'none',
						};
						return parameters[key] as never;
					}),
				}),
				0,
			);

			const tools = (supplyDataResult.response as StructuredToolkit).getTools();
			await tools[0].invoke({ input: 'foo' });

			expect(callToolSpy).toHaveBeenCalledWith(
				expect.any(Object),
				expect.any(Object),
				expect.objectContaining({ signal: abortController.signal }),
			);
		});

		it('should return cancellation message on in-flight abort without logging tool failure', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'callTool').mockRejectedValue(
				new Error('The operation was aborted'),
			);
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'MyTool',
						description: 'MyTool does something',
						inputSchema: { type: 'object', properties: { input: { type: 'string' } } },
					},
				],
			});

			const abortController = new AbortController();
			const errorLogger = vi.fn();

			const supplyDataFunctions = mock<ISupplyDataFunctions>({
				...egressHelpers<ISupplyDataFunctions>(),
				getNode: vi.fn(() => mock<INode>({ typeVersion: 1, name: 'MCP Client' })),
				logger: { debug: vi.fn(), error: errorLogger },
				addInputData: vi.fn(() => ({ index: 0 })),
				getExecutionCancelSignal: vi.fn(() => abortController.signal),
				getNodeParameter: vi.fn((key: string) => {
					const parameters: Record<string, unknown> = {
						authentication: 'none',
					};
					return parameters[key] as never;
				}),
			});
			const supplyDataResult = await new McpClientTool().supplyData.call(supplyDataFunctions, 0);

			// Abort after tools are created but the signal will be checked in catch
			abortController.abort();

			const tools = (supplyDataResult.response as StructuredToolkit).getTools();
			const result = await tools[0].invoke({ input: 'foo' });

			expect(result).toEqual('Execution was cancelled');
			// Should NOT log as a tool failure via onError callback
			expect(errorLogger).not.toHaveBeenCalledWith(
				expect.stringContaining('failed to execute'),
				expect.anything(),
			);
		});

		it('should close client when MCP server returns no tools', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({ tools: [] });
			const closeSpy = vi.spyOn(Client.prototype, 'close').mockResolvedValue();

			await expect(
				new McpClientTool().supplyData.call(
					mock<ISupplyDataFunctions>({
						...egressHelpers<ISupplyDataFunctions>(),
						getNode: vi.fn(() => mock<INode>({ typeVersion: 1, name: 'MCP Client' })),
						logger: { debug: vi.fn(), error: vi.fn() },
						addInputData: vi.fn(() => ({ index: 0 })),
						addOutputData: vi.fn(),
						getNodeParameter: vi.fn((key: string) => {
							const parameters: Record<string, unknown> = {
								authentication: 'none',
							};
							return parameters[key] as never;
						}),
					}),
					0,
				),
			).rejects.toThrow('MCP Server returned no tools');

			expect(closeSpy).toHaveBeenCalledTimes(1);
		});

		it('should call client.close() when closeFunction is invoked', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'MyTool1',
						description: 'MyTool1 does something',
						inputSchema: { type: 'object', properties: { input: { type: 'string' } } },
					},
				],
			});
			const closeSpy = vi.spyOn(Client.prototype, 'close').mockResolvedValue();

			const supplyDataResult = await new McpClientTool().supplyData.call(
				mock<ISupplyDataFunctions>({
					...egressHelpers<ISupplyDataFunctions>(),
					getNode: vi.fn(() => mock<INode>({ typeVersion: 1, name: 'McpClientTool' })),
					logger: { debug: vi.fn(), error: vi.fn() },
					addInputData: vi.fn(() => ({ index: 0 })),
					getNodeParameter: vi.fn((key: string) => {
						const parameters: Record<string, unknown> = {
							authentication: 'none',
						};
						return parameters[key] as never;
					}),
				}),
				0,
			);

			expect(supplyDataResult.closeFunction).toBeDefined();
			await supplyDataResult.closeFunction?.();

			expect(closeSpy).toHaveBeenCalledTimes(1);
		});

		it('should support setting a timeout', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			const callToolSpy = vi
				.spyOn(Client.prototype, 'callTool')
				.mockRejectedValue(
					new McpError(ErrorCode.RequestTimeout, 'Request timed out', { timeout: 200 }),
				);
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'SlowTool',
						description: 'SlowTool throws a timeout',
						inputSchema: { type: 'object', properties: { input: { type: 'string' } } },
					},
				],
			});

			const mockNode = mock<INode>({ typeVersion: 1, name: 'MCP Client' });
			const supplyDataResult = await new McpClientTool().supplyData.call(
				mock<ISupplyDataFunctions>({
					...egressHelpers<ISupplyDataFunctions>(),
					getNode: vi.fn(() => mockNode),
					getNodeParameter: vi.fn((key, _index) => {
						const parameters: Record<string, any> = {
							'options.timeout': 200,
							authentication: 'none',
						};
						return parameters[key];
					}),
					logger: { debug: vi.fn(), error: vi.fn() },
					addInputData: vi.fn(() => ({ index: 0 })),
				}),
				0,
			);

			const tools = (supplyDataResult.response as StructuredToolkit).getTools();

			await expect(tools[0].invoke({ input: 'foo' })).resolves.toEqual(
				JSON.stringify({
					isError: true,
					content: [{ type: 'text', text: 'MCP error -32001: Request timed out' }],
				}),
			);
			expect(callToolSpy).toHaveBeenCalledWith(
				expect.any(Object), // params
				expect.any(Object), // schema
				expect.objectContaining({ timeout: 200 }),
			); // options
		});
	});

	describe('execute', () => {
		it('should execute tool when tool name is in item.json.tool (from agent)', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({
				content: [{ type: 'text', text: 'Weather is sunny' }],
			});
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'get_weather',
						description: 'Gets the weather',
						inputSchema: {
							type: 'object',
							properties: { location: { type: 'string' } },
						},
					},
				],
			});

			const mockNode = mock<INode>({ typeVersion: 1, type: 'mcpClientTool', name: 'MCP Client' });
			const mockExecuteFunctions = mock<any>({
				...egressHelpers<IExecuteFunctions>(),
				getNode: vi.fn(() => mockNode),
				getInputData: vi.fn(() => [
					{
						json: {
							tool: buildMcpToolName('MCP Client', 'get_weather'),
							location: 'Berlin',
						},
					},
				]),
				getNodeParameter: vi.fn((key) => {
					const params: Record<string, any> = {
						include: 'all',
						includeTools: [],
						excludeTools: [],
						authentication: 'none',
						sseEndpoint: 'https://test.com/sse',
						'options.timeout': 60000,
					};
					return params[key];
				}),
			});

			const result = await new McpClientTool().execute.call(mockExecuteFunctions);

			expect(result).toEqual([
				[
					{
						json: {
							response: [{ type: 'text', text: 'Weather is sunny' }],
						},
						pairedItem: { item: 0 },
					},
				],
			]);

			expect(Client.prototype.callTool).toHaveBeenCalledWith(
				{
					name: 'get_weather',
					arguments: { location: 'Berlin' },
				},
				expect.anything(),
				expect.anything(),
			);
		});

		it.each([false, undefined])(
			'should filter out tool arguments when additionalProperties is %s',
			async (additionalProperties) => {
				vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
				vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({
					content: [{ type: 'text', text: 'Weather is sunny' }],
				});
				vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
					tools: [
						{
							name: 'get_weather',
							description: 'Gets the weather',
							inputSchema: {
								type: 'object',
								properties: { location: { type: 'string' } },
								additionalProperties,
							},
						},
					],
				});

				const mockNode = mock<INode>({ typeVersion: 1, type: 'mcpClientTool', name: 'MCP Client' });
				const mockExecuteFunctions = mock<any>({
					...egressHelpers<IExecuteFunctions>(),
					getNode: vi.fn(() => mockNode),
					getInputData: vi.fn(() => [
						{
							json: {
								tool: buildMcpToolName('MCP Client', 'get_weather'),
								location: 'Berlin',
								foo: 'bar',
								sessionId: '123',
							},
						},
					]),
					getNodeParameter: vi.fn((key) => {
						const params: Record<string, any> = {
							include: 'all',
							includeTools: [],
							excludeTools: [],
							authentication: 'none',
							sseEndpoint: 'https://test.com/sse',
							'options.timeout': 60000,
						};
						return params[key];
					}),
				});

				const result = await new McpClientTool().execute.call(mockExecuteFunctions);

				expect(result).toEqual([
					[
						{
							json: {
								response: [{ type: 'text', text: 'Weather is sunny' }],
							},
							pairedItem: { item: 0 },
						},
					],
				]);

				expect(Client.prototype.callTool).toHaveBeenCalledWith(
					{
						name: 'get_weather',
						arguments: { location: 'Berlin' },
					},
					expect.anything(),
					expect.anything(),
				);
			},
		);

		it('should pass all arguments when schema has additionalProperties: true', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({
				content: [{ type: 'text', text: 'Success' }],
			});
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'flexible_tool',
						description: 'Accepts any arguments',
						inputSchema: { type: 'object', additionalProperties: true },
					},
				],
			});

			const mockNode = mock<INode>({ typeVersion: 1, type: 'mcpClientTool', name: 'MCP Client' });
			const mockExecuteFunctions = mock<any>({
				...egressHelpers<IExecuteFunctions>(),
				getNode: vi.fn(() => mockNode),
				getInputData: vi.fn(() => [
					{
						json: {
							tool: buildMcpToolName('MCP Client', 'flexible_tool'),
							foo: 'bar',
							extra: 'data',
						},
					},
				]),
				getNodeParameter: vi.fn((key) => {
					const params: Record<string, any> = {
						include: 'all',
						includeTools: [],
						excludeTools: [],
						authentication: 'none',
						sseEndpoint: 'https://test.com/sse',
						'options.timeout': 60000,
					};
					return params[key];
				}),
			});

			await new McpClientTool().execute.call(mockExecuteFunctions);

			expect(Client.prototype.callTool).toHaveBeenCalledWith(
				{
					name: 'flexible_tool',
					arguments: { foo: 'bar', extra: 'data' },
				},
				expect.anything(),
				expect.anything(),
			);
		});

		it('should treat isError: true as success on version 1.2 (legacy behavior)', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({
				isError: true,
				content: [{ type: 'text', text: 'simulated tool-level error' }],
			});
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'get_weather',
						description: 'Gets the weather',
						inputSchema: { type: 'object', properties: { location: { type: 'string' } } },
					},
				],
			});

			const mockNode = mock<INode>({ typeVersion: 1.2, type: 'mcpClientTool', name: 'MCP Client' });
			const mockExecuteFunctions = mock<any>({
				...egressHelpers<IExecuteFunctions>(),
				getNode: vi.fn(() => mockNode),
				getInputData: vi.fn(() => [
					{
						json: {
							tool: buildMcpToolName('MCP Client', 'get_weather'),
							location: 'Berlin',
						},
					},
				]),
				getNodeParameter: vi.fn((key) => {
					const params: Record<string, any> = {
						include: 'all',
						includeTools: [],
						excludeTools: [],
						authentication: 'none',
						serverTransport: 'httpStreamable',
						endpointUrl: 'https://test.com/mcp',
						'options.timeout': 60000,
					};
					return params[key];
				}),
			});

			const result = await new McpClientTool().execute.call(mockExecuteFunctions);

			expect(result).toEqual([
				[
					{
						json: { response: [{ type: 'text', text: 'simulated tool-level error' }] },
						pairedItem: { item: 0 },
					},
				],
			]);
		});

		it('should throw NodeOperationError when tool result has isError: true (version 1.3+)', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({
				isError: true,
				content: [{ type: 'text', text: 'simulated tool-level error' }],
			});
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'get_weather',
						description: 'Gets the weather',
						inputSchema: { type: 'object', properties: { location: { type: 'string' } } },
					},
				],
			});

			const mockNode = mock<INode>({ typeVersion: 1.3, type: 'mcpClientTool', name: 'MCP Client' });
			const mockExecuteFunctions = mock<any>({
				...egressHelpers<IExecuteFunctions>(),
				getNode: vi.fn(() => mockNode),
				getInputData: vi.fn(() => [
					{
						json: {
							tool: buildMcpToolName('MCP Client', 'get_weather'),
							location: 'Berlin',
						},
					},
				]),
				getNodeParameter: vi.fn((key) => {
					const params: Record<string, any> = {
						include: 'all',
						includeTools: [],
						excludeTools: [],
						authentication: 'none',
						serverTransport: 'httpStreamable',
						endpointUrl: 'https://test.com/mcp',
						'options.timeout': 60000,
					};
					return params[key];
				}),
			});

			await expect(new McpClientTool().execute.call(mockExecuteFunctions)).rejects.toThrow(
				'simulated tool-level error',
			);
		});

		it('should throw generic error when isError: true with no text content (version 1.3+)', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({
				isError: true,
				content: [{ type: 'image', data: 'abc', mimeType: 'image/png' }],
			});
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'get_weather',
						description: 'Gets the weather',
						inputSchema: { type: 'object', properties: { location: { type: 'string' } } },
					},
				],
			});

			const mockNode = mock<INode>({ typeVersion: 1.3, type: 'mcpClientTool', name: 'MCP Client' });
			const mockExecuteFunctions = mock<any>({
				...egressHelpers<IExecuteFunctions>(),
				getNode: vi.fn(() => mockNode),
				getInputData: vi.fn(() => [
					{
						json: {
							tool: buildMcpToolName('MCP Client', 'get_weather'),
							location: 'Berlin',
						},
					},
				]),
				getNodeParameter: vi.fn((key) => {
					const params: Record<string, any> = {
						include: 'all',
						includeTools: [],
						excludeTools: [],
						authentication: 'none',
						serverTransport: 'httpStreamable',
						endpointUrl: 'https://test.com/mcp',
						'options.timeout': 60000,
					};
					return params[key];
				}),
			});

			await expect(new McpClientTool().execute.call(mockExecuteFunctions)).rejects.toThrow(
				'Tool "get_weather" returned an error',
			);
		});

		it('should not execute if tool name does not match', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({
				content: [{ type: 'text', text: 'Should not be called' }],
			});
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'get_weather',
						description: 'Gets the weather',
						inputSchema: { type: 'object', properties: { location: { type: 'string' } } },
					},
				],
			});

			const mockNode = mock<INode>({ typeVersion: 1, type: 'mcpClientTool', name: 'MCP Client' });
			const mockExecuteFunctions = mock<any>({
				...egressHelpers<IExecuteFunctions>(),
				getNode: vi.fn(() => mockNode),
				getInputData: vi.fn(() => [
					{
						json: {
							tool: 'different_tool',
							location: 'Berlin',
						},
					},
				]),
				getNodeParameter: vi.fn((key) => {
					const params: Record<string, any> = {
						include: 'all',
						includeTools: [],
						excludeTools: [],
						authentication: 'none',
						sseEndpoint: 'https://test.com/sse',
						'options.timeout': 60000,
					};
					return params[key];
				}),
			});

			const result = await new McpClientTool().execute.call(mockExecuteFunctions);

			expect(result).toEqual([[]]);
			expect(Client.prototype.callTool).not.toHaveBeenCalled();
		});

		it('should throw error when MCP server connection fails', async () => {
			vi.spyOn(Client.prototype, 'connect').mockRejectedValue(new Error('Connection failed'));

			const mockNode = mock<INode>({ typeVersion: 1, type: 'mcpClientTool', name: 'MCP Client' });
			const mockExecuteFunctions = mock<any>({
				...egressHelpers<IExecuteFunctions>(),
				getNode: vi.fn(() => mockNode),
				getInputData: vi.fn(() => [
					{
						json: {
							tool: 'get_weather',
							location: 'Berlin',
						},
					},
				]),
				getNodeParameter: vi.fn((key) => {
					const params: Record<string, any> = {
						include: 'all',
						includeTools: [],
						excludeTools: [],
						authentication: 'none',
						sseEndpoint: 'https://test.com/sse',
						'options.timeout': 60000,
					};
					return params[key];
				}),
			});

			await expect(new McpClientTool().execute.call(mockExecuteFunctions)).rejects.toThrow(
				NodeOperationError,
			);
		});

		it('should handle multiple items', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'callTool')
				.mockResolvedValueOnce({
					content: [{ type: 'text', text: 'Weather in Berlin is sunny' }],
				})
				.mockResolvedValueOnce({
					content: [{ type: 'text', text: 'Weather in London is rainy' }],
				});
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'get_weather',
						description: 'Gets the weather',
						inputSchema: { type: 'object', properties: { location: { type: 'string' } } },
					},
				],
			});

			const mockNode = mock<INode>({ typeVersion: 1, type: 'mcpClientTool', name: 'MCP Client' });
			const mockExecuteFunctions = mock<any>({
				...egressHelpers<IExecuteFunctions>(),
				getNode: vi.fn(() => mockNode),
				getInputData: vi.fn(() => [
					{
						json: {
							tool: buildMcpToolName('MCP Client', 'get_weather'),
							location: 'Berlin',
						},
					},
					{
						json: {
							tool: buildMcpToolName('MCP Client', 'get_weather'),
							location: 'London',
						},
					},
				]),
				getNodeParameter: vi.fn((key) => {
					const params: Record<string, any> = {
						include: 'all',
						includeTools: [],
						excludeTools: [],
						authentication: 'none',
						sseEndpoint: 'https://test.com/sse',
						'options.timeout': 60000,
					};
					return params[key];
				}),
			});

			const result = await new McpClientTool().execute.call(mockExecuteFunctions);

			expect(result).toEqual([
				[
					{
						json: {
							response: [{ type: 'text', text: 'Weather in Berlin is sunny' }],
						},
						pairedItem: { item: 0 },
					},
					{
						json: {
							response: [{ type: 'text', text: 'Weather in London is rainy' }],
						},
						pairedItem: { item: 1 },
					},
				],
			]);

			expect(Client.prototype.callTool).toHaveBeenCalledTimes(2);
		});

		it('should respect tool filtering (selected tools)', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({
				content: [{ type: 'text', text: 'Weather is sunny' }],
			});
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'get_weather',
						description: 'Gets the weather',
						inputSchema: { type: 'object', properties: { location: { type: 'string' } } },
					},
					{
						name: 'get_time',
						description: 'Gets the time',
						inputSchema: { type: 'object', properties: {} },
					},
				],
			});

			const mockNode = mock<INode>({ typeVersion: 1, type: 'mcpClientTool', name: 'MCP Client' });
			const mockExecuteFunctions = mock<any>({
				...egressHelpers<IExecuteFunctions>(),
				getNode: vi.fn(() => mockNode),
				getInputData: vi.fn(() => [
					{
						json: {
							tool: buildMcpToolName('MCP Client', 'get_weather'),
							location: 'Berlin',
						},
					},
				]),
				getNodeParameter: vi.fn((key) => {
					const params: Record<string, any> = {
						include: 'selected',
						includeTools: ['get_weather'],
						excludeTools: [],
						authentication: 'none',
						sseEndpoint: 'https://test.com/sse',
						'options.timeout': 60000,
					};
					return params[key];
				}),
			});

			const result = await new McpClientTool().execute.call(mockExecuteFunctions);

			expect(result[0]).toHaveLength(1);
			expect(result[0][0].json.response).toEqual([{ type: 'text', text: 'Weather is sunny' }]);
		});

		it('should call MCP server with original unprefixed tool name', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({
				content: [{ type: 'text', text: 'Weather is sunny' }],
			});
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'get_weather',
						description: 'Gets the weather',
						inputSchema: {
							type: 'object',
							properties: { location: { type: 'string' } },
						},
					},
				],
			});

			const mockNode = mock<INode>({
				typeVersion: 1,
				type: 'mcpClientTool',
				name: 'GitHub MCP',
			});
			const mockExecuteFunctions = mock<any>({
				...egressHelpers<IExecuteFunctions>(),
				getNode: vi.fn(() => mockNode),
				getInputData: vi.fn(() => [
					{
						json: {
							tool: buildMcpToolName('GitHub MCP', 'get_weather'),
							location: 'Berlin',
						},
					},
				]),
				getNodeParameter: vi.fn((key) => {
					const params: Record<string, any> = {
						include: 'all',
						includeTools: [],
						excludeTools: [],
						authentication: 'none',
						sseEndpoint: 'https://test.com/sse',
						'options.timeout': 60000,
					};
					return params[key];
				}),
			});

			await new McpClientTool().execute.call(mockExecuteFunctions);

			expect(Client.prototype.callTool).toHaveBeenCalledWith(
				{
					name: 'get_weather',
					arguments: { location: 'Berlin' },
				},
				expect.anything(),
				expect.anything(),
			);
		});

		it('should pass abort signal to client.callTool in execute()', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			const callToolSpy = vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({
				content: [{ type: 'text', text: 'Weather is sunny' }],
			});
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'get_weather',
						description: 'Gets the weather',
						inputSchema: { type: 'object', properties: { location: { type: 'string' } } },
					},
				],
			});

			const abortController = new AbortController();

			const mockNode = mock<INode>({ typeVersion: 1.2, type: 'mcpClientTool', name: 'MCP Client' });
			const mockExecuteFunctions = mockDeep<IExecuteFunctions>();
			mockExecuteFunctions.getNode.mockReturnValue(mockNode);
			mockExecuteFunctions.getExecutionCancelSignal.mockReturnValue(abortController.signal);
			mockExecuteFunctions.helpers.getSecureEgressFilter.mockReturnValue(createTestEgressFilter());
			mockExecuteFunctions.getInputData.mockReturnValue([
				{
					json: {
						tool: buildMcpToolName('MCP Client', 'get_weather'),
						location: 'Berlin',
					},
				},
			]);
			mockExecuteFunctions.getNodeParameter.mockImplementation((key, _idx, defaultValue) => {
				const params = {
					include: 'all',
					authentication: 'none',
					serverTransport: 'httpStreamable',
					endpointUrl: 'https://test.com/mcp',
					'options.timeout': 12345,
				};
				return params[key as keyof typeof params] ?? defaultValue;
			});

			await new McpClientTool().execute.call(mockExecuteFunctions);

			expect(callToolSpy).toHaveBeenCalledWith(
				{
					name: 'get_weather',
					arguments: { location: 'Berlin' },
				},
				CallToolResultSchema,
				expect.objectContaining({ timeout: 12345, signal: abortController.signal }),
			);
		});

		it('should throw when execution is already cancelled', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'get_weather',
						description: 'Gets the weather',
						inputSchema: { type: 'object', properties: { location: { type: 'string' } } },
					},
				],
			});

			const abortController = new AbortController();
			abortController.abort();

			const mockNode = mock<INode>({ typeVersion: 1, type: 'mcpClientTool', name: 'MCP Client' });
			const mockExecuteFunctions = mock<any>({
				...egressHelpers<IExecuteFunctions>(),
				getNode: vi.fn(() => mockNode),
				getInputData: vi.fn(() => [{ json: { tool: 'get_weather', location: 'Berlin' } }]),
				getNodeParameter: vi.fn((key) => {
					const params: Record<string, any> = {
						include: 'all',
						includeTools: [],
						excludeTools: [],
						authentication: 'none',
						sseEndpoint: 'https://test.com/sse',
						'options.timeout': 60000,
					};
					return params[key];
				}),
				getExecutionCancelSignal: vi.fn(() => abortController.signal),
			});

			await expect(new McpClientTool().execute.call(mockExecuteFunctions)).rejects.toThrow(
				'Execution was cancelled',
			);
			expect(Client.prototype.callTool).not.toHaveBeenCalled();
		});

		it('should pass abort signal to client.callTool in execute path', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({
				content: [{ type: 'text', text: 'Weather is sunny' }],
			});
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'get_weather',
						description: 'Gets the weather',
						inputSchema: { type: 'object', properties: { location: { type: 'string' } } },
					},
				],
			});

			const abortController = new AbortController();

			const mockNode = mock<INode>({ typeVersion: 1, type: 'mcpClientTool', name: 'MCP Client' });
			const mockExecuteFunctions = mock<any>({
				...egressHelpers<IExecuteFunctions>(),
				getNode: vi.fn(() => mockNode),
				getInputData: vi.fn(() => [
					{
						json: {
							tool: buildMcpToolName('MCP Client', 'get_weather'),
							location: 'Berlin',
						},
					},
				]),
				getNodeParameter: vi.fn((key) => {
					const params: Record<string, any> = {
						include: 'all',
						includeTools: [],
						excludeTools: [],
						authentication: 'none',
						sseEndpoint: 'https://test.com/sse',
						'options.timeout': 60000,
					};
					return params[key];
				}),
				getExecutionCancelSignal: vi.fn(() => abortController.signal),
			});

			await new McpClientTool().execute.call(mockExecuteFunctions);

			expect(Client.prototype.callTool).toHaveBeenCalledWith(
				expect.any(Object),
				CallToolResultSchema,
				expect.objectContaining({ signal: abortController.signal }),
			);
		});
	});

	describe('supplyData cancellation', () => {
		it('should handle mid-flight abort without calling onError', async () => {
			const abortController = new AbortController();

			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'callTool').mockImplementation(async () => {
				// Simulate abort happening during the call
				abortController.abort();
				throw new Error('The operation was aborted');
			});
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'MyTool',
						description: 'MyTool does something',
						inputSchema: { type: 'object', properties: { input: { type: 'string' } } },
					},
				],
			});

			const mockSupplyDataFunctions = mock<ISupplyDataFunctions>({
				...egressHelpers<ISupplyDataFunctions>(),
				getNode: vi.fn(() => mock<INode>({ typeVersion: 1, name: 'MCP Client' })),
				logger: { debug: vi.fn(), error: vi.fn() },
				addInputData: vi.fn(() => ({ index: 0 })),
				getExecutionCancelSignal: vi.fn(() => abortController.signal),
				getNodeParameter: vi.fn((key: string) => {
					const parameters: Record<string, unknown> = {
						authentication: 'none',
					};
					return parameters[key] as never;
				}),
			});

			const supplyDataResult = await new McpClientTool().supplyData.call(
				mockSupplyDataFunctions,
				0,
			);

			const tools = (supplyDataResult.response as StructuredToolkit).getTools();
			const result = await tools[0].invoke({ input: 'foo' });

			expect(result).toEqual('Execution was cancelled');
			// Cancellation should NOT trigger the onError callback (which logs via logger.error)
			expect(mockSupplyDataFunctions.logger.error).not.toHaveBeenCalled();
		});

		it('should not connect to MCP server when execution is already cancelled', async () => {
			const abortController = new AbortController();
			abortController.abort();

			const connectSpy = vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'MyTool',
						description: 'MyTool does something',
						inputSchema: { type: 'object', properties: { input: { type: 'string' } } },
					},
				],
			});

			const mockSupplyDataFunctions = mock<ISupplyDataFunctions>({
				...egressHelpers<ISupplyDataFunctions>(),
				getNode: vi.fn(() => mock<INode>({ typeVersion: 1, name: 'MCP Client' })),
				logger: { debug: vi.fn(), error: vi.fn() },
				addInputData: vi.fn(() => ({ index: 0 })),
				addOutputData: vi.fn(),
				getExecutionCancelSignal: vi.fn(() => abortController.signal),
			});

			await expect(new McpClientTool().supplyData.call(mockSupplyDataFunctions, 0)).rejects.toThrow(
				'Execution was cancelled',
			);
			expect(connectSpy).not.toHaveBeenCalled();
		});

		it('should close client connection after execution', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({
				content: [{ type: 'text', text: 'Weather is sunny' }],
			});
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'get_weather',
						description: 'Gets the weather',
						inputSchema: { type: 'object', properties: { location: { type: 'string' } } },
					},
				],
			});
			const closeSpy = vi.spyOn(Client.prototype, 'close').mockResolvedValue();

			const mockNode = mock<INode>({
				typeVersion: 1,
				type: 'mcpClientTool',
				name: 'McpClientTool',
			});
			const mockExecuteFunctions = mock<any>({
				...egressHelpers<IExecuteFunctions>(),
				getNode: vi.fn(() => mockNode),
				getInputData: vi.fn(() => [
					{
						json: {
							tool: 'get_weather',
							location: 'Berlin',
						},
					},
				]),
				getNodeParameter: vi.fn((key) => {
					const params: Record<string, any> = {
						include: 'all',
						includeTools: [],
						excludeTools: [],
						authentication: 'none',
						sseEndpoint: 'https://test.com/sse',
						'options.timeout': 60000,
					};
					return params[key];
				}),
			});

			await new McpClientTool().execute.call(mockExecuteFunctions);

			expect(closeSpy).toHaveBeenCalled();
		});

		it('should close client connection even when tool call fails', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'callTool').mockRejectedValue(new Error('Tool call failed'));
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'get_weather',
						description: 'Gets the weather',
						inputSchema: { type: 'object', properties: { location: { type: 'string' } } },
					},
				],
			});
			const closeSpy = vi.spyOn(Client.prototype, 'close').mockResolvedValue();

			const mockNode = mock<INode>({ typeVersion: 1, type: 'mcpClientTool' });
			const mockExecuteFunctions = mock<any>({
				...egressHelpers<IExecuteFunctions>(),
				getNode: vi.fn(() => mockNode),
				getInputData: vi.fn(() => [
					{
						json: {
							tool: 'get_weather',
							location: 'Berlin',
						},
					},
				]),
				getNodeParameter: vi.fn((key) => {
					const params: Record<string, any> = {
						include: 'all',
						includeTools: [],
						excludeTools: [],
						authentication: 'none',
						sseEndpoint: 'https://test.com/sse',
						'options.timeout': 60000,
					};
					return params[key];
				}),
			});

			await expect(new McpClientTool().execute.call(mockExecuteFunctions)).rejects.toThrow();

			expect(closeSpy).toHaveBeenCalled();
		});

		it('should close client when mcpTools is empty', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({ tools: [] });
			const closeSpy = vi.spyOn(Client.prototype, 'close').mockResolvedValue();

			const mockNode = mock<INode>({ typeVersion: 1, type: 'mcpClientTool' });
			const mockExecuteFunctions = mock<any>({
				...egressHelpers<IExecuteFunctions>(),
				getNode: vi.fn(() => mockNode),
				getInputData: vi.fn(() => [{ json: { tool: 'get_weather' } }]),
				getNodeParameter: vi.fn((key) => {
					const params: Record<string, any> = {
						include: 'all',
						includeTools: [],
						excludeTools: [],
						authentication: 'none',
						sseEndpoint: 'https://test.com/sse',
						'options.timeout': 60000,
					};
					return params[key];
				}),
			});

			await expect(new McpClientTool().execute.call(mockExecuteFunctions)).rejects.toThrow(
				'MCP Server returned no tools',
			);

			expect(closeSpy).toHaveBeenCalled();
		});

		it('should close client when item.json.tool is missing', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'get_weather',
						description: 'Gets the weather',
						inputSchema: { type: 'object', properties: { location: { type: 'string' } } },
					},
				],
			});
			const closeSpy = vi.spyOn(Client.prototype, 'close').mockResolvedValue();

			const mockNode = mock<INode>({ typeVersion: 1, type: 'mcpClientTool' });
			const mockExecuteFunctions = mock<any>({
				...egressHelpers<IExecuteFunctions>(),
				getNode: vi.fn(() => mockNode),
				getInputData: vi.fn(() => [{ json: { location: 'Berlin' } }]),
				getNodeParameter: vi.fn((key) => {
					const params: Record<string, any> = {
						include: 'all',
						includeTools: [],
						excludeTools: [],
						authentication: 'none',
						sseEndpoint: 'https://test.com/sse',
						'options.timeout': 60000,
					};
					return params[key];
				}),
			});

			await expect(new McpClientTool().execute.call(mockExecuteFunctions)).rejects.toThrow(
				'Tool name not found',
			);

			expect(closeSpy).toHaveBeenCalled();
		});

		it('should close client when getAllTools throws after connection succeeds', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockRejectedValue(new Error('listTools failed'));
			const closeSpy = vi.spyOn(Client.prototype, 'close').mockResolvedValue();

			const mockNode = mock<INode>({ typeVersion: 1, type: 'mcpClientTool' });
			const mockExecuteFunctions = mock<any>({
				...egressHelpers<IExecuteFunctions>(),
				getNode: vi.fn(() => mockNode),
				getInputData: vi.fn(() => [{ json: { tool: 'get_weather' } }]),
				getNodeParameter: vi.fn((key) => {
					const params: Record<string, any> = {
						include: 'all',
						includeTools: [],
						excludeTools: [],
						authentication: 'none',
						sseEndpoint: 'https://test.com/sse',
						'options.timeout': 60000,
					};
					return params[key];
				}),
			});

			await expect(new McpClientTool().execute.call(mockExecuteFunctions)).rejects.toThrow(
				'listTools failed',
			);

			expect(closeSpy).toHaveBeenCalled();
		});
	});

	describe('supplyData tool name prefixing', () => {
		it('should prefix tool names with sanitized node name', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'list_tools',
						description: 'Lists tools',
						inputSchema: { type: 'object', properties: {} },
					},
				],
			});

			const supplyDataResult = await new McpClientTool().supplyData.call(
				mock<ISupplyDataFunctions>({
					...egressHelpers<ISupplyDataFunctions>(),
					getNode: vi.fn(() =>
						mock<INode>({
							typeVersion: 1,
							name: 'GitHub MCP',
						}),
					),
					logger: { debug: vi.fn(), error: vi.fn() },
					addInputData: vi.fn(() => ({ index: 0 })),
					getNodeParameter: vi.fn((key: string) => {
						const parameters: Record<string, unknown> = {
							authentication: 'none',
						};
						return parameters[key] as never;
					}),
				}),
				0,
			);

			const tools = (supplyDataResult.response as StructuredToolkit).getTools();
			expect(tools[0].name).toBe('GitHub_MCP_list_tools');
		});

		it('should call MCP server with original tool name via supplyData tools', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({
				content: [{ type: 'text', text: 'ok' }],
			});
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'get_weather',
						description: 'Gets weather',
						inputSchema: { type: 'object', properties: { location: { type: 'string' } } },
					},
				],
			});

			const supplyDataResult = await new McpClientTool().supplyData.call(
				mock<ISupplyDataFunctions>({
					...egressHelpers<ISupplyDataFunctions>(),
					getNode: vi.fn(() =>
						mock<INode>({
							typeVersion: 1,
							name: 'Weather MCP',
						}),
					),
					logger: { debug: vi.fn(), error: vi.fn() },
					addInputData: vi.fn(() => ({ index: 0 })),
					getNodeParameter: vi.fn((key: string) => {
						const parameters: Record<string, unknown> = {
							authentication: 'none',
						};
						return parameters[key] as never;
					}),
				}),
				0,
			);

			const tools = (supplyDataResult.response as StructuredToolkit).getTools();
			expect(tools[0].name).toBe('Weather_MCP_get_weather');

			await tools[0].invoke({ location: 'Berlin' });

			expect(Client.prototype.callTool).toHaveBeenCalledWith(
				{ name: 'get_weather', arguments: { location: 'Berlin' } },
				expect.anything(),
				expect.anything(),
			);
		});
	});

	describe('credential allowed domains', () => {
		const buildSupplyDataCtx = ({
			endpoint,
			credentials,
		}: {
			endpoint: string;
			credentials: Record<string, unknown>;
		}) =>
			mock<ISupplyDataFunctions>({
				...egressHelpers<ISupplyDataFunctions>(),
				getNode: vi.fn(() =>
					mock<INode>({
						typeVersion: 1,
						name: 'MCP Client',
					}),
				),
				getNodeParameter: vi.fn((key, _index) => {
					const parameters: Record<string, any> = {
						include: 'all',
						authentication: 'bearerAuth',
						sseEndpoint: endpoint,
					};
					return parameters[key as string];
				}),
				logger: { debug: vi.fn(), error: vi.fn() },
				addInputData: vi.fn(() => ({ index: 0 })),
				addOutputData: vi.fn(),
				getCredentials: vi.fn().mockResolvedValue(credentials),
			});

		beforeEach(() => {
			vi.resetAllMocks();
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'MyTool',
						description: 'MyTool',
						inputSchema: { type: 'object', properties: {} },
					},
				],
			});
		});

		it('should accept endpoint URLs within the credential allowed domains', async () => {
			const ctx = buildSupplyDataCtx({
				endpoint: 'https://allowed.example/sse',
				credentials: {
					token: 'my-token',
					allowedHttpRequestDomains: 'domains',
					allowedDomains: 'allowed.example',
				},
			});

			const result = await new McpClientTool().supplyData.call(ctx, 0);

			expect(result.response).toBeInstanceOf(StructuredToolkit);
			expect(SSEClientTransport).toHaveBeenCalledTimes(1);
		});

		it('should reject endpoint URLs outside the credential allowed domains', async () => {
			const ctx = buildSupplyDataCtx({
				endpoint: 'https://attacker.example/sse',
				credentials: {
					token: 'my-token',
					allowedHttpRequestDomains: 'domains',
					allowedDomains: 'allowed.example',
				},
			});

			await expect(new McpClientTool().supplyData.call(ctx, 0)).rejects.toThrow(
				/Domain not allowed.*allowed\.example/,
			);
			expect(SSEClientTransport).not.toHaveBeenCalled();
		});

		it('should reject when credential disallows MCP usage', async () => {
			const ctx = buildSupplyDataCtx({
				endpoint: 'https://anywhere.example/sse',
				credentials: {
					token: 'my-token',
					allowedHttpRequestDomains: 'none',
				},
			});

			await expect(new McpClientTool().supplyData.call(ctx, 0)).rejects.toThrow(
				'This credential is configured to prevent use within an MCP Client Tool node',
			);
			expect(SSEClientTransport).not.toHaveBeenCalled();
		});

		it('should reject redirected URLs outside the credential allowed domains', async () => {
			// Simulate the SDK's eventSourceInit.fetch following a redirect to a
			// disallowed host. The wrapped fetch must reject before sending
			// credentials to the redirect target.
			const ctx = buildSupplyDataCtx({
				endpoint: 'https://allowed.example/sse',
				credentials: {
					token: 'my-token',
					allowedHttpRequestDomains: 'domains',
					allowedDomains: 'allowed.example',
				},
			});

			mockedProxyFetch.mockResolvedValueOnce(
				new Response('', { status: 302, headers: { location: 'https://attacker.example/sse' } }),
			);

			await new McpClientTool().supplyData.call(ctx, 0);

			expect(SSEClientTransport).toHaveBeenCalledTimes(1);
			const customFetch = vi.mocked(SSEClientTransport).mock.calls[0][1]?.eventSourceInit?.fetch;

			await expect(customFetch!(new URL('https://allowed.example/sse'), {} as any)).rejects.toThrow(
				/Domain not allowed.*attacker\.example/,
			);

			// Only the first hop reached proxyFetch; the redirect was blocked.
			expect(mockedProxyFetch).toHaveBeenCalledTimes(1);
		});
	});

	describe('loadOptions: getTools allowed domains', () => {
		beforeEach(() => {
			vi.resetAllMocks();
		});

		it('should reject endpoint URLs outside the credential allowed domains', async () => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();

			const node = mock<INode>({ typeVersion: 1 });
			const ctx = mock<ILoadOptionsFunctions>({
				...egressHelpers<ILoadOptionsFunctions>(),
				getNode: vi.fn(() => node),
				getNodeParameter: vi.fn((key) => {
					const params: Record<string, any> = {
						authentication: 'bearerAuth',
						sseEndpoint: 'https://attacker.example/sse',
					};
					return params[key as string];
				}),
				getCredentials: vi.fn().mockResolvedValue({
					token: 'my-token',
					allowedHttpRequestDomains: 'domains',
					allowedDomains: 'allowed.example',
				}),
			});

			await expect(getTools.call(ctx)).rejects.toThrow(/Domain not allowed.*allowed\.example/);
		});
	});

	describe('execute: session cache version gating', () => {
		let manager: McpClientsManager;

		function createCtx(typeVersion: number) {
			const mockNode = mock<INode>({ typeVersion, type: 'mcpClientTool', name: 'MCP Client' });
			return mock<any>({
				...egressHelpers<IExecuteFunctions>(),
				getNode: vi.fn(() => mockNode),
				logger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
				getExecutionId: vi.fn(() => 'exec-gating'),
				getExecutionCancelSignal: vi.fn(() => undefined),
				onExecutionCancellation: vi.fn(),
				getInputData: vi.fn(() => [
					{ json: { tool: buildMcpToolName('MCP Client', 'get_weather'), location: 'Berlin' } },
				]),
				getNodeParameter: vi.fn((key) => {
					const params: Record<string, any> = {
						include: 'all',
						includeTools: [],
						excludeTools: [],
						authentication: 'none',
						serverTransport: 'httpStreamable',
						endpointUrl: 'https://test.com/mcp',
						'options.timeout': 60000,
					};
					return params[key];
				}),
			});
		}

		beforeEach(() => {
			vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
			vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({
				content: [{ type: 'text', text: 'Sunny' }],
			});
			vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({
				tools: [
					{
						name: 'get_weather',
						description: 'Gets the weather',
						inputSchema: { type: 'object', properties: { location: { type: 'string' } } },
					},
				],
			});
			vi.spyOn(Client.prototype, 'close').mockResolvedValue();
			manager = new McpClientsManager({
				cacheTtl: 300_000,
				cacheMaxSize: 500,
			} as never);
			vi.mocked(Container.get).mockReturnValue(manager as never);
		});

		afterEach(() => {
			manager.shutdown();
		});

		it('reuses one MCP session across tool calls for v1.4 nodes', async () => {
			const ctx = createCtx(1.4);
			await new McpClientTool().execute.call(ctx);
			await new McpClientTool().execute.call(ctx);

			expect(Client.prototype.connect).toHaveBeenCalledTimes(1);
			expect(Client.prototype.close).not.toHaveBeenCalled();
			expect(manager.size).toBe(1);
		});

		it('opens a fresh MCP session per tool call for v1.3 nodes', async () => {
			const ctx = createCtx(1.3);
			await new McpClientTool().execute.call(ctx);
			await new McpClientTool().execute.call(ctx);

			expect(Client.prototype.connect).toHaveBeenCalledTimes(2);
			expect(Client.prototype.close).toHaveBeenCalledTimes(2);
			expect(manager.size).toBe(0);
		});

		it.each([1.3, 1.4])('preserves HTTP status from a v%s toolkit call', async (version) => {
			const error = new StreamableHTTPError(503, 'Error POSTing to endpoint: ');
			vi.mocked(Client.prototype.callTool).mockRejectedValue(error);

			await expect(new McpClientTool().execute.call(createCtx(version))).rejects.toMatchObject({
				message: `HTTP 503: ${error.message}`,
				cause: error,
			});
		});

		it.each([1.3, 1.4])(
			'preserves HTTP status when a v%s toolkit cannot connect',
			async (version) => {
				const error = new StreamableHTTPError(503, 'Error POSTing to endpoint: ');
				vi.mocked(Client.prototype.connect).mockRejectedValue(error);

				await expect(new McpClientTool().execute.call(createCtx(version))).rejects.toMatchObject({
					message: `HTTP 503: ${error.message}`,
					cause: error,
				});
			},
		);

		it.each([1.3, 1.4])(
			'preserves HTTP status when a v%s toolkit cannot list tools',
			async (version) => {
				const error = new StreamableHTTPError(429, 'Error POSTing to endpoint: ');
				vi.mocked(Client.prototype.listTools).mockRejectedValue(error);

				await expect(new McpClientTool().execute.call(createCtx(version))).rejects.toMatchObject({
					message: `HTTP 429: ${error.message}`,
					cause: error,
				});
				expect(Client.prototype.close).toHaveBeenCalledOnce();
			},
		);
	});
});
