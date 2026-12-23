import {
	createMockLogger,
	createMockRequest,
	createMockRequestWithSessionId,
	createMockRequestWithHeaderSessionId,
	createMockResponse,
	createMockTool,
	createMockTransport,
	createValidToolCallMessage,
	createListToolsMessage,
	createMockServer,
	MCP_SESSION_ID_HEADER,
} from './helpers';
import type { McpServerConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import type { CredentialCheckResult, ExecutionAdmissionResult } from 'n8n-workflow';
import { z } from 'zod/v3';

import { createCallTool } from '../../McpClientTool/utils';
import { QueuedExecutionStrategy } from '../execution/QueuedExecutionStrategy';
import { McpServer } from '../McpServer';
import { InMemorySessionStore } from '../session/InMemorySessionStore';
import type { SessionManager } from '../session/SessionManager';

const setEvictionConfig = (sessionIdleTtl: number, sessionSweepInterval: number) =>
	vi
		.mocked(Container.get)
		.mockReturnValue({ sessionIdleTtl, sessionSweepInterval } as McpServerConfig);

describe('McpServer', () => {
	let mcpServer: McpServer;
	let mockLogger: ReturnType<typeof createMockLogger>;

	beforeEach(() => {
		// Reset singleton for testing
		(McpServer as unknown as { instance_: McpServer | undefined }).instance_ = undefined;
		setEvictionConfig(60 * 60 * 1000, 5 * 60 * 1000);
		mockLogger = createMockLogger();
		mcpServer = McpServer.instance(mockLogger);
	});

	describe('tools/list schema dialect', () => {
		const sessionId = 'dialect-session';

		const toolWithTuple = () =>
			createMockTool('with_tuple', {
				schema: z.object({ range: z.tuple([z.number(), z.number()]).rest(z.number()) }),
			});

		type ListToolsHandler = (
			request: unknown,
			extra: { sessionId?: string },
		) => { tools: Array<{ name: string; inputSchema: Record<string, unknown> }> };

		async function advertisedTools() {
			const server = createMockServer();
			const internals = mcpServer as unknown as {
				sessionManager: SessionManager;
				setupHandlers(server: unknown): void;
			};

			await internals.sessionManager.registerSession(
				sessionId,
				server,
				createMockTransport(sessionId, 'streamableHttp'),
				[toolWithTuple()],
			);
			internals.setupHandlers(server);

			const listTools = server.setRequestHandler.mock.calls[0][1] as unknown as ListToolsHandler;
			return listTools({}, { sessionId }).tools;
		}

		it('declares JSON Schema 2020-12', async () => {
			const [tool] = await advertisedTools();

			expect(tool.inputSchema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
		});

		it('advertises tuples with the 2020-12 keywords', async () => {
			const [tool] = await advertisedTools();

			expect(tool.inputSchema.properties).toMatchObject({
				range: {
					type: 'array',
					prefixItems: [{ type: 'number' }, { type: 'number' }],
					items: { type: 'number' },
				},
			});
			expect(JSON.stringify(tool.inputSchema)).not.toContain('additionalItems');
		});

		it('keeps plain objects open to extra keys', async () => {
			const [tool] = await advertisedTools();

			expect(tool.inputSchema.additionalProperties).toBe(true);
		});

		it('relays the same dialect over SSE', async () => {
			const server = createMockServer();
			const transport = createMockTransport(sessionId, 'sse');
			const internals = mcpServer as unknown as { sessionManager: SessionManager };

			await internals.sessionManager.registerSession(sessionId, server, transport, [
				toolWithTuple(),
			]);
			mcpServer.handleWorkerResponse(sessionId, 'msg-1', { _listToolsRequest: true });

			const [message] = transport.send.mock.calls[0] as unknown as [
				{ result: { tools: Array<{ inputSchema: Record<string, unknown> }> } },
			];
			expect(message.result.tools[0].inputSchema).toMatchObject({
				$schema: 'https://json-schema.org/draft/2020-12/schema',
				properties: { range: { prefixItems: [{ type: 'number' }, { type: 'number' }] } },
			});
		});
	});

	afterEach(() => {
		mcpServer.stopSweep();
		// Clean up singleton
		(McpServer as unknown as { instance_: McpServer | undefined }).instance_ = undefined;
	});

	describe('singleton pattern', () => {
		it('should return same instance for subsequent calls', () => {
			const instance1 = McpServer.instance(mockLogger);
			const instance2 = McpServer.instance(mockLogger);
			expect(instance1).toBe(instance2);
		});

		it('should log debug message when creating singleton', () => {
			expect(mockLogger.debug).toHaveBeenCalledWith('McpServer created');
			expect(mockLogger.debug).toHaveBeenCalledWith('Created singleton McpServer');
		});
	});

	describe('getSessionId', () => {
		it('should extract sessionId from query parameters', () => {
			const req = createMockRequestWithSessionId('session-123', '{}');
			expect(mcpServer.getSessionId(req)).toBe('session-123');
		});

		it('should extract sessionId from mcp-session-id header', () => {
			const req = createMockRequestWithHeaderSessionId('header-session-456');

			expect(mcpServer.getSessionId(req)).toBe('header-session-456');
		});

		it('should prefer query parameter over header', () => {
			const req = createMockRequest({
				query: { sessionId: 'query-session' },
				headers: { [MCP_SESSION_ID_HEADER]: 'header-session' },
			});

			expect(mcpServer.getSessionId(req)).toBe('query-session');
		});

		it('should return undefined when no sessionId present', () => {
			const req = createMockRequest({ query: {}, headers: {} });

			expect(mcpServer.getSessionId(req)).toBeUndefined();
		});
	});

	describe('getMcpMetadata', () => {
		it('should extract sessionId and messageId from request', () => {
			const rawBody = '{"jsonrpc":"2.0","id":"msg-123","method":"test"}';
			const req = createMockRequestWithSessionId('session-1', rawBody);

			const metadata = mcpServer.getMcpMetadata(req);

			expect(metadata).toEqual({
				sessionId: 'session-1',
				messageId: 'msg-123',
			});
		});

		it('should return empty messageId when not present in body', () => {
			const rawBody = '{"jsonrpc":"2.0","method":"notification"}';
			const req = createMockRequestWithSessionId('session-1', rawBody);

			const metadata = mcpServer.getMcpMetadata(req);

			expect(metadata).toEqual({
				sessionId: 'session-1',
				messageId: '',
			});
		});

		it('should return undefined when no sessionId', () => {
			const req = createMockRequest({ query: {}, headers: {} });

			expect(mcpServer.getMcpMetadata(req)).toBeUndefined();
		});
	});

	describe('handlePostMessage', () => {
		it('should return 401 when no transport found for session', async () => {
			const response = createMockResponse();
			const request = createMockRequestWithSessionId('non-existent', '{}');

			await mcpServer.handlePostMessage(request, response, []);

			expect(response.status).toHaveBeenCalledWith(401);
			expect(response.send).toHaveBeenCalledWith('No transport found for sessionId');
		});

		it('should identify tool call messages', async () => {
			const response = createMockResponse();
			const toolCallBody = createValidToolCallMessage('get_weather', { city: 'London' });
			const request = createMockRequestWithSessionId('non-existent', toolCallBody);

			const result = await mcpServer.handlePostMessage(request, response, []);

			expect(result.wasToolCall).toBe(true);
			expect(result.toolCallInfo).toEqual({
				toolName: 'get_weather',
				arguments: { city: 'London' },
			});
		});

		it('should add sourceNodeName from tool metadata', async () => {
			const response = createMockResponse();
			const tools = [
				createMockTool('get_weather', {
					metadata: { sourceNodeName: 'Weather Node' },
				}),
			];
			const toolCallBody = createValidToolCallMessage('get_weather', { city: 'London' });
			const request = createMockRequestWithSessionId('non-existent', toolCallBody);

			const result = await mcpServer.handlePostMessage(request, response, tools);

			expect(result.toolCallInfo).toEqual({
				toolName: 'get_weather',
				arguments: { city: 'London' },
				sourceNodeName: 'Weather Node',
			});
		});

		it('should identify non-tool-call messages', async () => {
			const response = createMockResponse();
			const listToolsBody = createListToolsMessage();
			const request = createMockRequestWithSessionId('non-existent', listToolsBody);

			const result = await mcpServer.handlePostMessage(request, response, []);

			expect(result.wasToolCall).toBe(false);
		});
	});

	describe('handlePostMessage resolution', () => {
		const sessionId = 'sse-session';
		const requestId = 'call-1';

		type CallToolHandler = (
			request: { params: { name: string; arguments: Record<string, unknown> } },
			extra: { sessionId?: string; requestId?: string | number },
		) => Promise<{ isError?: boolean; content: Array<{ text: string }> }>;

		async function setupSseSession(
			tool: ReturnType<typeof createMockTool>,
			id: string | number = requestId,
		) {
			const transport = createMockTransport(sessionId, 'sse');
			const server = createMockServer();
			const internals = mcpServer as unknown as {
				sessionManager: SessionManager;
				setupHandlers(server: unknown): void;
			};

			await internals.sessionManager.registerSession(sessionId, server, transport, [tool]);
			internals.setupHandlers(server);

			const handler = server.setRequestHandler.mock.calls[1][1] as unknown as CallToolHandler;
			let handlerResult: ReturnType<CallToolHandler> | undefined;
			transport.handleRequest.mockImplementation(async () => {
				handlerResult = handler(
					{ params: { name: tool.name, arguments: {} } },
					{ sessionId, requestId: id },
				);
			});

			return {
				transport,
				getHandlerResult: (): ReturnType<CallToolHandler> | undefined => handlerResult,
			};
		}

		const postToolCall = async (
			tool: ReturnType<typeof createMockTool>,
			checkAdmission?: () => Promise<ExecutionAdmissionResult>,
			resp = createMockResponse(),
			id: string | number = requestId,
		) =>
			await mcpServer.handlePostMessage(
				createMockRequestWithSessionId(sessionId, createValidToolCallMessage(tool.name, {}, id)),
				resp,
				[tool],
				undefined,
				undefined,
				undefined,
				checkAdmission,
			);

		it('should keep an SSE tool call pending until the tool has finished', async () => {
			let finishTool!: () => void;
			const tool = createMockTool('get_weather');
			tool.invoke.mockImplementation(async () => {
				await new Promise<void>((resolve) => (finishTool = resolve));
				return { ok: true };
			});
			await setupSseSession(tool);

			let resolved = false;
			const postPromise = postToolCall(tool).then((result) => {
				resolved = true;
				return result;
			});

			await new Promise((resolve) => setImmediate(resolve));
			expect(tool.invoke).toHaveBeenCalled();
			expect(resolved).toBe(false);

			finishTool();

			expect((await postPromise).wasToolCall).toBe(true);
		});

		it('should resolve an SSE tool call whose tool throws', async () => {
			const tool = createMockTool('get_weather', { invokeError: new Error('boom') });
			const { getHandlerResult } = await setupSseSession(tool);

			expect((await postToolCall(tool)).wasToolCall).toBe(true);

			const handlerResult = await getHandlerResult();
			expect(handlerResult?.isError).toBe(true);
			expect(handlerResult?.content[0].text).toContain('boom');
		});

		it('should set isError when a proxied MCP Client tool returns an error result', async () => {
			const content = [{ type: 'text', text: '{"error":"invalid_request","status":400}' }];
			const client = {
				callTool: vi.fn().mockResolvedValue({ isError: true, content }),
			} as unknown as Client;
			const callTool = createCallTool('fail_tool', client, 1000, vi.fn());
			const tool = createMockTool('fail_tool', { metadata: { isFromToolkit: true } });
			tool.invoke.mockImplementation(async (args) => JSON.stringify(await callTool(args)));
			const { getHandlerResult } = await setupSseSession(tool);

			await postToolCall(tool);

			expect(await getHandlerResult()).toEqual({ isError: true, content });
		});

		it('should resolve an SSE tool call when the transport fails to handle the request', async () => {
			const tool = createMockTool('get_weather');
			const { transport } = await setupSseSession(tool);
			transport.handleRequest.mockRejectedValue(new Error('SSE connection not established'));

			expect((await postToolCall(tool)).wasToolCall).toBe(true);
			expect(tool.invoke).not.toHaveBeenCalled();
		});

		it('should resolve a queue-mode tool call before the worker result arrives', async () => {
			const tool = createMockTool('get_weather');
			const { getHandlerResult } = await setupSseSession(tool);
			mcpServer.setExecutionStrategy(
				new QueuedExecutionStrategy(mcpServer.getPendingCallsManager()),
			);

			expect((await postToolCall(tool)).wasToolCall).toBe(true);
			expect(mcpServer.hasPendingResponse(sessionId, requestId)).toBe(true);

			mcpServer.handleWorkerResponse(sessionId, requestId, { ok: true });

			expect((await getHandlerResult())?.isError).toBeUndefined();
		});

		describe('execution admission', () => {
			const refusal = { allowed: false as const, message: 'The execution limit is reached' };
			const refusalResult = { isError: true, content: [{ type: 'text', text: refusal.message }] };
			const useQueueMode = () =>
				mcpServer.setExecutionStrategy(
					new QueuedExecutionStrategy(mcpServer.getPendingCallsManager()),
				);

			it.each([
				['direct', requestId, false],
				['queue', requestId, true],
				['direct', 0, false],
			])(
				'refuses a %s-mode tool call with id %s without running the tool',
				async (_, id, queueMode) => {
					const tool = createMockTool('get_weather');
					const { getHandlerResult } = await setupSseSession(tool, id);
					if (queueMode) useQueueMode();

					const result = await postToolCall(tool, async () => refusal, undefined, id);

					expect(tool.invoke).not.toHaveBeenCalled();
					expect(await getHandlerResult()).toEqual(refusalResult);
					expect(result.wasToolCall).toBe(false);
					expect(mcpServer.hasPendingResponse(sessionId, String(id))).toBe(false);
					expect(mcpServer.getPendingCallsManager().hasForSession(sessionId)).toBe(false);
				},
			);

			it('runs a direct-mode tool call that admission allows', async () => {
				const tool = createMockTool('get_weather', { invokeReturn: 'sunny' });
				const { getHandlerResult } = await setupSseSession(tool);

				const result = await postToolCall(tool, async () => ({ allowed: true }));

				expect(tool.invoke).toHaveBeenCalled();
				expect(await getHandlerResult()).toEqual({ content: [{ type: 'text', text: 'sunny' }] });
				expect(result.wasToolCall).toBe(true);
			});

			it('sends a relayed refusal over the SSE transport', async () => {
				const { transport } = await setupSseSession(createMockTool('get_weather'));

				mcpServer.handleWorkerResponse(sessionId, requestId, {
					_mcpToolRefusal: true,
					message: refusal.message,
				});

				expect(transport.send).toHaveBeenCalledWith({
					jsonrpc: '2.0',
					id: requestId,
					result: refusalResult,
				});
			});

			describe('on a cross-main SSE session', () => {
				beforeEach(useQueueMode);

				it('accepts the POST and returns the refusal for the relay', async () => {
					const resp = createMockResponse();

					const result = await postToolCall(
						createMockTool('get_weather'),
						async () => refusal,
						resp,
					);

					expect(resp.status).toHaveBeenCalledWith(202);
					expect(result).toEqual({
						wasToolCall: false,
						messageId: requestId,
						relaySessionId: sessionId,
						refusalMessage: refusal.message,
					});
				});
			});
		});
	});

	describe('Streamable HTTP queue mode with numeric JSON-RPC request IDs (NODE-5803)', () => {
		const sessionId = 'streamable-queue-session';

		interface SentJsonRpcResponse {
			jsonrpc: string;
			id: string | number;
			result?: { isError?: boolean; content: Array<{ type: string; text: string }> };
		}

		// Registers a real SDK Server with a stub Streamable HTTP transport whose
		// handleRequest stays pending until the Server writes the JSON-RPC response.
		async function setupStreamableHttpQueueSession(
			tool: ReturnType<typeof createMockTool>,
			timeoutMs = 200,
		) {
			const sent: SentJsonRpcResponse[] = [];
			const pendingStreams = new Map<string | number, () => void>();
			const internals = mcpServer as unknown as {
				sessionManager: SessionManager;
				createServer(serverName: string): Server;
				setupHandlers(server: Server): void;
			};

			const server = internals.createServer('test-server');
			internals.setupHandlers(server);

			const transport = {
				transportType: 'streamableHttp' as const,
				sessionId,
				start: vi.fn().mockResolvedValue(undefined),
				close: vi.fn().mockResolvedValue(undefined),
				onmessage: undefined as ((message: unknown) => void) | undefined,
				send: vi.fn().mockImplementation(async (message: SentJsonRpcResponse) => {
					sent.push(message);
					pendingStreams.get(message.id)?.();
					pendingStreams.delete(message.id);
				}),
				handleRequest: vi
					.fn()
					.mockImplementation(async (_req: unknown, _resp: unknown, parsedBody: { id: number }) => {
						await new Promise<void>((resolve) => {
							pendingStreams.set(parsedBody.id, resolve);
							transport.onmessage?.(parsedBody);
						});
					}),
			};

			await server.connect(transport as never);
			await internals.sessionManager.registerSession(sessionId, server, transport as never, [tool]);
			mcpServer.setExecutionStrategy(
				new QueuedExecutionStrategy(mcpServer.getPendingCallsManager(), timeoutMs),
			);

			const postToolCall = async (id: number, gateResult?: CredentialCheckResult) =>
				await mcpServer.handlePostMessage(
					createMockRequestWithHeaderSessionId(
						sessionId,
						createValidToolCallMessage(tool.name, { city: 'London' }, id),
					),
					createMockResponse(),
					[tool],
					undefined,
					gateResult,
				);

			const postListTools = async (id: number) =>
				await mcpServer.handlePostMessage(
					createMockRequestWithHeaderSessionId(sessionId, createListToolsMessage(id)),
					createMockResponse(),
					[tool],
				);

			return { sent, postToolCall, postListTools };
		}

		afterEach(() => {
			mcpServer.getPendingCallsManager().cleanupBySessionId(sessionId);
		});

		it('should resolve handlePostMessage before worker execution for non-zero request ID', async () => {
			const tool = createMockTool('get_weather', {
				metadata: { sourceNodeName: 'Weather Tool' },
			});
			const { sent, postToolCall } = await setupStreamableHttpQueueSession(tool);

			const postResult = await postToolCall(1);

			expect(postResult.wasToolCall).toBe(true);
			expect(postResult.messageId).toBe('1');
			expect(sent).toEqual([]);
			expect(mcpServer.getPendingCallsManager().has(`${sessionId}_1`)).toBe(true);

			mcpServer.handleWorkerResponse(sessionId, '1', [{ weather: 'sunny' }], tool.name);

			await vi.waitFor(() => expect(sent).toHaveLength(1));
			expect(sent[0].id).toBe(1);
			expect(sent[0].result?.isError).toBeUndefined();
			expect(sent[0].result?.content[0].text).toBe(JSON.stringify([{ weather: 'sunny' }]));
		});

		// Regression test for NODE-5803: JSON-RPC request ID 0 is falsy in JS, so
		// CallToolRequestSchema computes callId without `_0` and misses resolveFunctions[`${sessionId}_0`].
		// handlePostMessage deadlocks instead of returning to enqueue the worker job, causing
		// PendingCallsManager to reject with "Worker tool execution timeout".
		it('should resolve handlePostMessage before worker execution for request ID 0', async () => {
			const tool = createMockTool('get_weather', {
				metadata: { sourceNodeName: 'Weather Tool' },
			});
			const { sent, postToolCall } = await setupStreamableHttpQueueSession(tool);

			const postResult = await postToolCall(0);

			expect(postResult.wasToolCall).toBe(true);
			expect(postResult.messageId).toBe('0');
			expect(sent).toEqual([]);
			expect(mcpServer.getPendingCallsManager().has(`${sessionId}_0`)).toBe(true);

			mcpServer.handleWorkerResponse(sessionId, '0', [{ weather: 'sunny' }], tool.name);

			await vi.waitFor(() => expect(sent).toHaveLength(1));
			expect(sent[0].id).toBe(0);
			expect(sent[0].result?.isError).toBeUndefined();
			expect(sent[0].result?.content[0].text).toBe(JSON.stringify([{ weather: 'sunny' }]));
		});

		it('should handle multi-step tools/list and repeated tools/call in the same session with request ID 0', async () => {
			const tool = createMockTool('get_weather', {
				metadata: { sourceNodeName: 'Weather Tool' },
			});
			const { sent, postListTools, postToolCall } = await setupStreamableHttpQueueSession(tool);

			const listResult = await postListTools(0);
			expect(listResult.wasToolCall).toBe(false);
			expect(sent).toHaveLength(1);
			expect(sent[0].id).toBe(0);

			const firstCall = await postToolCall(0);
			expect(firstCall.wasToolCall).toBe(true);
			expect(firstCall.messageId).toBe('0');
			expect(mcpServer.getPendingCallsManager().has(`${sessionId}_0`)).toBe(true);

			mcpServer.handleWorkerResponse(sessionId, '0', [{ weather: 'cloudy' }], tool.name);
			await vi.waitFor(() => expect(sent).toHaveLength(2));
			expect(sent[1].id).toBe(0);
			expect(sent[1].result?.content[0].text).toBe(JSON.stringify([{ weather: 'cloudy' }]));

			const secondCall = await postToolCall(1);
			expect(secondCall.wasToolCall).toBe(true);
			expect(secondCall.messageId).toBe('1');
			expect(mcpServer.getPendingCallsManager().has(`${sessionId}_1`)).toBe(true);

			mcpServer.handleWorkerResponse(sessionId, '1', [{ weather: 'rainy' }], tool.name);
			await vi.waitFor(() => expect(sent).toHaveLength(3));
			expect(sent[2].id).toBe(1);
			expect(sent[2].result?.content[0].text).toBe(JSON.stringify([{ weather: 'rainy' }]));
		});

		it('should apply the credential gate for numeric request ID 0', async () => {
			const tool = createMockTool('get_weather', {
				metadata: { sourceNodeName: 'Weather Tool' },
			});
			const { sent, postToolCall } = await setupStreamableHttpQueueSession(tool);
			const gateResult: CredentialCheckResult = {
				readyToExecute: false,
				credentials: [
					{
						credentialId: 'c1',
						credentialName: 'Slack',
						credentialType: 'slackOAuth2Api',
						resolverId: 'n8n',
						status: 'missing',
						authorizationUrl: 'https://n8n.test/authorize',
					},
				],
			};

			const postResult = await postToolCall(0, gateResult);

			expect(postResult.wasToolCall).toBe(false);
			expect(mcpServer.getPendingCallsManager().has(`${sessionId}_0`)).toBe(false);
			await vi.waitFor(() => expect(sent).toHaveLength(1));
			expect(sent[0].id).toBe(0);
			expect(sent[0].result?.isError).toBe(true);
			expect(sent[0].result?.content[0].text).toContain('https://n8n.test/authorize');
		});

		it('should resolve an SSE direct-mode tool call for numeric request ID 0', async () => {
			const tool = createMockTool('get_weather', { invokeReturn: { weather: 'clear' } });
			const sseSessionId = 'sse-numeric-zero-session';
			const transport = createMockTransport(sseSessionId, 'sse');
			const server = createMockServer();
			const internals = mcpServer as unknown as {
				sessionManager: SessionManager;
				setupHandlers(srv: unknown): void;
			};

			await internals.sessionManager.registerSession(sseSessionId, server, transport, [tool]);
			internals.setupHandlers(server);

			const handler = server.setRequestHandler.mock.calls[1][1] as unknown as (
				request: { params: { name: string; arguments: Record<string, unknown> } },
				extra: { sessionId?: string; requestId?: string | number },
			) => Promise<{ isError?: boolean; content: Array<{ text: string }> }>;
			let handlerResult:
				| Promise<{ isError?: boolean; content: Array<{ text: string }> }>
				| undefined;
			transport.handleRequest.mockImplementation(async () => {
				handlerResult = handler(
					{ params: { name: tool.name, arguments: { city: 'London' } } },
					{ sessionId: sseSessionId, requestId: 0 },
				);
			});

			const postResult = await mcpServer.handlePostMessage(
				createMockRequestWithSessionId(
					sseSessionId,
					createValidToolCallMessage(tool.name, { city: 'London' }, 0),
				),
				createMockResponse(),
				[tool],
			);

			expect(postResult.wasToolCall).toBe(true);
			expect(postResult.messageId).toBe('0');
			expect((await handlerResult)?.isError).toBeUndefined();
			expect((await handlerResult)?.content[0].text).toBe(JSON.stringify({ weather: 'clear' }));
		});
	});

	describe('tool call arguments', () => {
		const sessionId = 'arguments-session';

		type CallToolHandler = (
			request: { params: { name?: string; arguments?: Record<string, unknown> } },
			extra: { sessionId?: string; requestId?: string },
		) => Promise<{ isError?: boolean; content: Array<{ text: string }> }>;

		async function callToolHandlerFor(tool: ReturnType<typeof createMockTool>) {
			const server = createMockServer();
			const internals = mcpServer as unknown as {
				sessionManager: SessionManager;
				setupHandlers(server: unknown): void;
			};

			await internals.sessionManager.registerSession(
				sessionId,
				server,
				createMockTransport(sessionId, 'streamableHttp'),
				[tool],
			);
			internals.setupHandlers(server);

			// [0] = ListTools handler, [1] = CallTool handler
			return server.setRequestHandler.mock.calls[1][1] as unknown as CallToolHandler;
		}

		it('should run the tool with an empty object when the request has no arguments', async () => {
			const tool = createMockTool('list_items', { invokeReturn: { items: [] } });
			const callTool = await callToolHandlerFor(tool);

			const result = await callTool({ params: { name: 'list_items' } }, { sessionId });

			expect(tool.invoke).toHaveBeenCalledWith({});
			expect(result.isError).toBeUndefined();
			expect(result.content[0].text).toBe(JSON.stringify({ items: [] }));
		});

		it('should still reject a request that has no tool name', async () => {
			const tool = createMockTool('list_items');
			const callTool = await callToolHandlerFor(tool);

			await expect(callTool({ params: { arguments: {} } }, { sessionId })).rejects.toThrow(
				'Require a name',
			);
			expect(tool.invoke).not.toHaveBeenCalled();
		});
	});

	describe('handleDeleteRequest', () => {
		it('should return 400 when no sessionId provided', async () => {
			const response = createMockResponse();
			const request = {
				query: {},
				headers: {},
				rawBody: Buffer.from('{}'),
			} as unknown as Parameters<typeof mcpServer.handleDeleteRequest>[0];

			await mcpServer.handleDeleteRequest(request, response);

			expect(response.status).toHaveBeenCalledWith(400);
			expect(response.send).toHaveBeenCalledWith('No sessionId provided');
		});

		it('should return 404 when session not found', async () => {
			const response = createMockResponse();
			const request = createMockRequestWithSessionId('non-existent', '{}');

			await mcpServer.handleDeleteRequest(request, response);

			expect(response.status).toHaveBeenCalledWith(404);
			expect(response.send).toHaveBeenCalledWith('Session not found');
		});
	});

	describe('createServer', () => {
		type ServerFactory = {
			createServer(serverName: string, instructions?: string): Server;
		};

		// Drives a real SDK Server through a stub transport and returns the
		// InitializeResult the client would receive.
		const initialize = async (server: Server) => {
			const sent: Array<{ result?: { instructions?: string; serverInfo?: { name: string } } }> = [];
			const transport = {
				start: vi.fn().mockResolvedValue(undefined),
				send: vi.fn().mockImplementation(async (message: (typeof sent)[number]) => {
					sent.push(message);
				}),
				close: vi.fn().mockResolvedValue(undefined),
				onmessage: undefined as ((message: unknown) => void) | undefined,
			};
			await server.connect(transport as never);
			transport.onmessage?.({
				jsonrpc: '2.0',
				id: 1,
				method: 'initialize',
				params: {
					protocolVersion: '2025-03-26',
					capabilities: {},
					clientInfo: { name: 'test-client', version: '1.0' },
				},
			});
			await vi.waitFor(() => expect(sent).toHaveLength(1));
			return sent[0].result;
		};

		it('should include instructions in the initialize result when provided', async () => {
			const server = (mcpServer as unknown as ServerFactory).createServer(
				'test-server',
				'Call the context tool first.',
			);

			const result = await initialize(server);

			expect(result?.serverInfo?.name).toBe('test-server');
			expect(result?.instructions).toBe('Call the context tool first.');
		});

		it('should omit instructions from the initialize result when not provided', async () => {
			const server = (mcpServer as unknown as ServerFactory).createServer('test-server');

			const result = await initialize(server);

			expect(result?.serverInfo?.name).toBe('test-server');
			expect(result?.instructions).toBeUndefined();
		});
	});

	describe('configuration', () => {
		it('should allow setting custom session store', () => {
			const customStore = new InMemorySessionStore();
			mcpServer.setSessionStore(customStore);

			// Verify the store is used (indirect test)
			expect(mcpServer).toBeDefined();
		});

		it('should allow setting execution strategy', () => {
			const queuedStrategy = new QueuedExecutionStrategy(mcpServer.getPendingCallsManager());
			mcpServer.setExecutionStrategy(queuedStrategy);

			expect(mcpServer.isQueueMode()).toBe(true);
		});

		it('should not be in queue mode by default', () => {
			expect(mcpServer.isQueueMode()).toBe(false);
		});
	});

	describe('idle session eviction', () => {
		const TTL = 1_000;
		const INTERVAL = 500;

		const sessionManagerOf = (server: McpServer) =>
			(server as unknown as { sessionManager: SessionManager }).sessionManager;

		const registerSession = async (
			sessionId: string,
			transportType: 'sse' | 'streamableHttp' = 'streamableHttp',
		) =>
			await sessionManagerOf(mcpServer).registerSession(
				sessionId,
				createMockServer(),
				createMockTransport(sessionId, transportType),
			);

		const touch = (sessionId: string) => sessionManagerOf(mcpServer).touch(sessionId);

		beforeEach(() => {
			vi.useFakeTimers();
			vi.setSystemTime(0);
			// Recreate the singleton with short timings registered under fake timers.
			setEvictionConfig(TTL, INTERVAL);
			(McpServer as unknown as { instance_: McpServer | undefined }).instance_ = undefined;
			mcpServer = McpServer.instance(mockLogger);
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it('should evict a session idle past the ttl', async () => {
			await registerSession('idle-1');
			expect(mcpServer.getTransport('idle-1')).toBeDefined();

			await vi.advanceTimersByTimeAsync(TTL + INTERVAL);

			expect(mcpServer.getTransport('idle-1')).toBeUndefined();
		});

		it('should close the server when evicting a session', async () => {
			await registerSession('idle-3');
			const server = sessionManagerOf(mcpServer).getServer('idle-3');

			await vi.advanceTimersByTimeAsync(TTL + INTERVAL);

			expect(server?.close).toHaveBeenCalled();
		});

		it('should not evict an idle SSE session (cleaned up via connection close instead)', async () => {
			await registerSession('sse-1', 'sse');

			await vi.advanceTimersByTimeAsync(TTL * 2);

			expect(mcpServer.getTransport('sse-1')).toBeDefined();
		});

		it('should not evict a session that keeps being touched', async () => {
			await registerSession('active-1');

			// Stay active across more than a full idle window via periodic touches.
			await vi.advanceTimersByTimeAsync(TTL - INTERVAL);
			touch('active-1');
			await vi.advanceTimersByTimeAsync(TTL - INTERVAL);

			expect(mcpServer.getTransport('active-1')).toBeDefined();
		});

		it('should not evict a session with an in-flight pending response', async () => {
			await registerSession('busy-1');
			mcpServer.storePendingResponse('busy-1', 'msg-1');

			await vi.advanceTimersByTimeAsync(TTL + INTERVAL);
			expect(mcpServer.getTransport('busy-1')).toBeDefined();

			mcpServer.removePendingResponse('busy-1', 'msg-1');
			await vi.advanceTimersByTimeAsync(INTERVAL);
			expect(mcpServer.getTransport('busy-1')).toBeUndefined();
		});

		it('should not evict a session with an in-flight direct-mode tool call', async () => {
			await registerSession('busy-2');
			// Direct mode tracks the running call only via resolveFunctions.
			const resolveFunctions = (
				mcpServer as unknown as { resolveFunctions: Record<string, () => void> }
			).resolveFunctions;
			resolveFunctions['busy-2_msg-1'] = () => {};

			await vi.advanceTimersByTimeAsync(TTL + INTERVAL);
			expect(mcpServer.getTransport('busy-2')).toBeDefined();

			delete resolveFunctions['busy-2_msg-1'];
			await vi.advanceTimersByTimeAsync(INTERVAL);
			expect(mcpServer.getTransport('busy-2')).toBeUndefined();
		});

		it('should evict a session whose only traffic was a handshake (no in-flight tool call)', async () => {
			await registerSession('handshake-1');

			void mcpServer.handlePostMessage(
				createMockRequestWithSessionId('handshake-1', createListToolsMessage()),
				createMockResponse(),
				[],
			);

			await vi.advanceTimersByTimeAsync(TTL + INTERVAL);

			expect(mcpServer.getTransport('handshake-1')).toBeUndefined();
		});

		it('should stop evicting once the sweep is stopped', async () => {
			await registerSession('idle-2');
			mcpServer.stopSweep();

			await vi.advanceTimersByTimeAsync(TTL * 2);

			expect(mcpServer.getTransport('idle-2')).toBeDefined();
		});
	});

	describe('pending response management', () => {
		it('should track and check pending responses', async () => {
			// First register a session with transport
			const sessionId = 'test-session';
			const transport = createMockTransport(sessionId);
			const server = createMockServer();

			// Access private sessionManager to register session
			const sessionManager = (
				mcpServer as unknown as {
					sessionManager: {
						registerSession: (s: string, srv: unknown, tr: unknown) => Promise<void>;
					};
				}
			).sessionManager;
			await sessionManager.registerSession(sessionId, server, transport);

			mcpServer.storePendingResponse(sessionId, 'msg-1');

			expect(mcpServer.hasPendingResponse(sessionId, 'msg-1')).toBe(true);
			expect(mcpServer.hasPendingResponse(sessionId, 'msg-2')).toBe(false);
			expect(mcpServer.pendingResponseCount).toBe(1);
		});

		it('should remove pending responses', async () => {
			const sessionId = 'test-session';
			const transport = createMockTransport(sessionId);
			const server = createMockServer();

			const sessionManager = (
				mcpServer as unknown as {
					sessionManager: {
						registerSession: (s: string, srv: unknown, tr: unknown) => Promise<void>;
					};
				}
			).sessionManager;
			await sessionManager.registerSession(sessionId, server, transport);

			mcpServer.storePendingResponse(sessionId, 'msg-1');
			mcpServer.removePendingResponse(sessionId, 'msg-1');

			expect(mcpServer.hasPendingResponse(sessionId, 'msg-1')).toBe(false);
			expect(mcpServer.pendingResponseCount).toBe(0);
		});

		it('should handle pending response without messageId', async () => {
			const sessionId = 'test-session';
			const transport = createMockTransport(sessionId);
			const server = createMockServer();

			const sessionManager = (
				mcpServer as unknown as {
					sessionManager: {
						registerSession: (s: string, srv: unknown, tr: unknown) => Promise<void>;
					};
				}
			).sessionManager;
			await sessionManager.registerSession(sessionId, server, transport);

			mcpServer.storePendingResponse(sessionId, '');

			expect(mcpServer.hasPendingResponse(sessionId, '')).toBe(true);
		});

		it('should warn when storing pending response without transport', () => {
			mcpServer.storePendingResponse('no-transport-session', 'msg-1');

			expect(mockLogger.warn).toHaveBeenCalledWith(
				expect.stringContaining('Cannot store pending response'),
			);
		});
	});

	describe('getTransport', () => {
		it('should return undefined for unregistered session', () => {
			expect(mcpServer.getTransport('non-existent')).toBeUndefined();
		});

		it('should return transport for registered session', async () => {
			const sessionId = 'test-session';
			const transport = createMockTransport(sessionId);
			const server = createMockServer();

			const sessionManager = (
				mcpServer as unknown as {
					sessionManager: {
						registerSession: (s: string, srv: unknown, tr: unknown) => Promise<void>;
					};
				}
			).sessionManager;
			await sessionManager.registerSession(sessionId, server, transport);

			expect(mcpServer.getTransport(sessionId)).toBe(transport);
		});
	});

	describe('getTools', () => {
		it('should return undefined for session without tools', () => {
			expect(mcpServer.getTools('non-existent')).toBeUndefined();
		});
	});

	describe('getPendingCallsManager', () => {
		it('should return the pending calls manager', () => {
			const manager = mcpServer.getPendingCallsManager();
			expect(manager).toBeDefined();
			expect(typeof manager.waitForResult).toBe('function');
			expect(typeof manager.resolve).toBe('function');
			expect(typeof manager.reject).toBe('function');
		});
	});

	describe('handleWorkerResponse', () => {
		it('should set isError on error results sent via SSE transport', async () => {
			const sessionId = 'test-session';
			const transport = createMockTransport(sessionId, 'sse');
			const server = createMockServer();

			const sessionManager = (
				mcpServer as unknown as {
					sessionManager: {
						registerSession: (
							s: string,
							srv: unknown,
							tr: unknown,
							tools?: unknown[],
						) => Promise<void>;
					};
				}
			).sessionManager;
			await sessionManager.registerSession(sessionId, server, transport, [
				createMockTool('test-tool'),
			]);

			// Set up queue mode so handleWorkerResponse uses SSE fallback path
			const queuedStrategy = new QueuedExecutionStrategy(mcpServer.getPendingCallsManager());
			mcpServer.setExecutionStrategy(queuedStrategy);

			// Worker returns an error result (queue mode error format)
			const errorResult = { error: { message: 'Bad request', name: 'NodeApiError' } };
			mcpServer.handleWorkerResponse(sessionId, 'msg-1', errorResult);

			expect(transport.send).toHaveBeenCalledWith(
				expect.objectContaining({
					jsonrpc: '2.0',
					id: 'msg-1',
					result: expect.objectContaining({
						isError: true,
						content: [{ type: 'text', text: JSON.stringify(errorResult) }],
					}),
				}),
			);
		});

		it('should not set isError on successful results sent via SSE transport', async () => {
			const sessionId = 'test-session';
			const transport = createMockTransport(sessionId, 'sse');
			const server = createMockServer();

			const sessionManager = (
				mcpServer as unknown as {
					sessionManager: {
						registerSession: (
							s: string,
							srv: unknown,
							tr: unknown,
							tools?: unknown[],
						) => Promise<void>;
					};
				}
			).sessionManager;
			await sessionManager.registerSession(sessionId, server, transport, [
				createMockTool('test-tool'),
			]);

			const queuedStrategy = new QueuedExecutionStrategy(mcpServer.getPendingCallsManager());
			mcpServer.setExecutionStrategy(queuedStrategy);

			// Worker returns a successful result
			const successResult = { data: 'value', count: 42 };
			mcpServer.handleWorkerResponse(sessionId, 'msg-1', successResult);

			expect(transport.send).toHaveBeenCalledWith(
				expect.objectContaining({
					jsonrpc: '2.0',
					id: 'msg-1',
					result: expect.objectContaining({
						content: [{ type: 'text', text: JSON.stringify(successResult) }],
					}),
				}),
			);
			// Verify isError is NOT present
			const sentMessage = transport.send.mock.calls[0][0] as unknown as {
				result: { isError?: boolean };
			};
			expect(sentMessage.result.isError).toBeUndefined();
		});

		it('should handle list tools request marker', async () => {
			const sessionId = 'test-session';
			const transport = createMockTransport(sessionId, 'sse');
			const server = createMockServer();

			const sessionManager = (
				mcpServer as unknown as {
					sessionManager: {
						registerSession: (
							s: string,
							srv: unknown,
							tr: unknown,
							tools?: unknown[],
						) => Promise<void>;
					};
				}
			).sessionManager;
			await sessionManager.registerSession(sessionId, server, transport, [
				createMockTool('test-tool'),
			]);

			mcpServer.handleWorkerResponse(sessionId, 'msg-1', { _listToolsRequest: true });

			// Should have attempted to send tools list via transport
			expect(transport.send).toHaveBeenCalled();
		});

		it('should set isError on a proxied MCP Client tool error sent via SSE transport', async () => {
			const sessionId = 'test-session';
			const transport = createMockTransport(sessionId, 'sse');
			const content = [{ type: 'text', text: 'Weather unknown at location' }];

			await (
				mcpServer as unknown as {
					sessionManager: { registerSession: (...a: unknown[]) => Promise<void> };
				}
			).sessionManager.registerSession(sessionId, createMockServer(), transport, [
				createMockTool('fail_tool', { metadata: { isFromToolkit: true } }),
			]);
			mcpServer.setExecutionStrategy(
				new QueuedExecutionStrategy(mcpServer.getPendingCallsManager()),
			);

			mcpServer.handleWorkerResponse(
				sessionId,
				'msg-1',
				JSON.stringify({ isError: true, content }),
				'fail_tool',
			);

			expect(transport.send).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'msg-1', result: { isError: true, content } }),
			);
		});
	});

	describe('credential gate', () => {
		const sessionId = 'gated-session';
		const requestId = 'req-1';
		const callId = `${sessionId}_${requestId}`;

		type CallToolHandler = (
			request: { params: { name: string; arguments: Record<string, unknown> } },
			extra: { sessionId?: string; requestId?: string },
		) => Promise<{ isError?: boolean; content: Array<{ text: string }>; [k: string]: unknown }>;

		// Capture the CallTool handler that setupHandlers registers on the server.
		function getCallToolHandler(
			server: ReturnType<typeof createMockServer> = createMockServer(),
		): CallToolHandler {
			(mcpServer as unknown as { setupHandlers(s: unknown): void }).setupHandlers(server);
			const calls = (server.setRequestHandler as unknown as { mock: { calls: unknown[][] } }).mock
				.calls;
			// [0] = ListTools handler, [1] = CallTool handler
			return calls[1][1] as CallToolHandler;
		}

		// A mock server whose client advertised URL-mode elicitation support.
		function serverWithUrlElicitation(
			elicitResults: Array<{ action: 'accept' | 'decline' | 'cancel' }> | Error = [
				{ action: 'accept' },
			],
		): ReturnType<typeof createMockServer> {
			const server = createMockServer();
			(
				server.getClientCapabilities as unknown as { mockReturnValue: (v: unknown) => void }
			).mockReturnValue({ elicitation: { url: {} } });
			const elicit = server.elicitInput as unknown as {
				mockReset: () => void;
				mockRejectedValue: (e: unknown) => void;
				mockResolvedValueOnce: (v: unknown) => unknown;
			};
			elicit.mockReset();
			if (elicitResults instanceof Error) {
				elicit.mockRejectedValue(elicitResults);
			} else {
				elicitResults.forEach((r) => elicit.mockResolvedValueOnce(r));
			}
			return server;
		}

		async function registerToolSession(tool: ReturnType<typeof createMockTool>): Promise<void> {
			const transport = createMockTransport(sessionId);
			await (
				mcpServer as unknown as {
					sessionManager: {
						registerSession: (
							s: string,
							srv: unknown,
							tr: unknown,
							tools?: unknown[],
						) => Promise<void>;
					};
				}
			).sessionManager.registerSession(sessionId, createMockServer(), transport, [tool]);
		}

		function setPendingGate(result: unknown): void {
			(mcpServer as unknown as { pendingGateResults: Record<string, unknown> }).pendingGateResults[
				callId
			] = result;
		}

		it('short-circuits with auth URLs and does not execute when not ready', async () => {
			const tool = createMockTool('get_weather');
			await registerToolSession(tool);
			setPendingGate({
				readyToExecute: false,
				credentials: [
					{
						credentialId: 'c1',
						credentialName: 'Slack',
						credentialType: 'slackOAuth2Api',
						resolverId: 'n8n',
						status: 'missing',
						authorizationUrl: 'https://n8n.test/authorize',
					},
				],
			});

			const handler = getCallToolHandler();
			const result = await handler(
				{ params: { name: 'get_weather', arguments: {} } },
				{ sessionId, requestId },
			);

			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain('https://n8n.test/authorize');
			expect(tool.invoke).not.toHaveBeenCalled();
		});

		it('executes the tool when the gate result is ready', async () => {
			const tool = createMockTool('get_weather', { invokeReturn: { ok: true } });
			await registerToolSession(tool);
			setPendingGate({ readyToExecute: true, credentials: [] });

			const handler = getCallToolHandler();
			const result = await handler(
				{ params: { name: 'get_weather', arguments: { city: 'X' } } },
				{ sessionId, requestId },
			);

			expect(tool.invoke).toHaveBeenCalledWith({ city: 'X' });
			expect(result.isError).toBeUndefined();
			expect(result.content[0].text).toBe(JSON.stringify({ ok: true }));
		});

		it('executes normally when no gate result is present for the call', async () => {
			const tool = createMockTool('get_weather', { invokeReturn: { ok: true } });
			await registerToolSession(tool);

			const handler = getCallToolHandler();
			const result = await handler(
				{ params: { name: 'get_weather', arguments: {} } },
				{ sessionId, requestId },
			);

			expect(tool.invoke).toHaveBeenCalled();
			expect(result.content[0].text).toBe(JSON.stringify({ ok: true }));
		});

		it('falls back to text (no elicitation) when the client lacks the capability', async () => {
			const tool = createMockTool('get_weather');
			await registerToolSession(tool);
			setPendingGate({
				readyToExecute: false,
				credentials: [
					{
						credentialId: 'c1',
						credentialName: 'Slack',
						credentialType: 'slackOAuth2Api',
						status: 'missing',
						authorizationUrl: 'https://n8n.test/authorize',
					},
				],
			});

			// Default mock server advertises no elicitation capability.
			const server = createMockServer();
			const handler = getCallToolHandler(server);
			const result = await handler(
				{ params: { name: 'get_weather', arguments: {} } },
				{ sessionId, requestId },
			);

			expect(server.elicitInput).not.toHaveBeenCalled();
			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain('https://n8n.test/authorize');
			expect(tool.invoke).not.toHaveBeenCalled();
		});

		it('drives connection through URL elicitation when the client supports it', async () => {
			const tool = createMockTool('get_weather');
			await registerToolSession(tool);
			setPendingGate({
				readyToExecute: false,
				credentials: [
					{
						credentialId: 'c1',
						credentialName: 'Slack',
						credentialType: 'slackOAuth2Api',
						status: 'missing',
						authorizationUrl: 'https://n8n.test/authorize/c1',
					},
				],
			});

			const server = serverWithUrlElicitation([{ action: 'accept' }]);
			const handler = getCallToolHandler(server);
			const result = await handler(
				{ params: { name: 'get_weather', arguments: {} } },
				{ sessionId, requestId },
			);

			expect(server.elicitInput).toHaveBeenCalledTimes(1);
			const elicitParams = (server.elicitInput as unknown as { mock: { calls: unknown[][] } }).mock
				.calls[0][0] as { mode: string; url: string; elicitationId: string };
			expect(elicitParams.mode).toBe('url');
			expect(elicitParams.url).toBe('https://n8n.test/authorize/c1');
			expect(elicitParams.elicitationId).toBeTruthy();
			// The raw URL is not relayed as tool text; the client surfaced it itself.
			expect(result.content[0].text).not.toContain('https://n8n.test/authorize/c1');
			expect(result.content[0].text).toContain('Slack (slackOAuth2Api)');
			expect(result.isError).toBeUndefined();
			expect(tool.invoke).not.toHaveBeenCalled();
		});

		it('elicits once per missing credential', async () => {
			const tool = createMockTool('get_weather');
			await registerToolSession(tool);
			setPendingGate({
				readyToExecute: false,
				credentials: [
					{
						credentialId: 'c1',
						credentialName: 'Slack',
						credentialType: 'slackOAuth2Api',
						status: 'missing',
						authorizationUrl: 'https://n8n.test/authorize/c1',
					},
					{
						credentialId: 'c2',
						credentialName: 'Notion',
						credentialType: 'notionOAuth2Api',
						status: 'missing',
						authorizationUrl: 'https://n8n.test/authorize/c2',
					},
				],
			});

			const server = serverWithUrlElicitation([{ action: 'accept' }, { action: 'accept' }]);
			const handler = getCallToolHandler(server);
			const result = await handler(
				{ params: { name: 'get_weather', arguments: {} } },
				{ sessionId, requestId },
			);

			expect(server.elicitInput).toHaveBeenCalledTimes(2);
			expect(result.isError).toBeUndefined();
			expect(result.content[0].text).toContain('Slack (slackOAuth2Api)');
			expect(result.content[0].text).toContain('Notion (notionOAuth2Api)');
		});

		it('flags an error when the user declines an elicitation', async () => {
			const tool = createMockTool('get_weather');
			await registerToolSession(tool);
			setPendingGate({
				readyToExecute: false,
				credentials: [
					{
						credentialId: 'c1',
						credentialName: 'Slack',
						credentialType: 'slackOAuth2Api',
						status: 'missing',
						authorizationUrl: 'https://n8n.test/authorize/c1',
					},
				],
			});

			const server = serverWithUrlElicitation([{ action: 'decline' }]);
			const handler = getCallToolHandler(server);
			const result = await handler(
				{ params: { name: 'get_weather', arguments: {} } },
				{ sessionId, requestId },
			);

			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain('still need to be connected');
			expect(tool.invoke).not.toHaveBeenCalled();
		});

		it('falls back to text when elicitation throws', async () => {
			const tool = createMockTool('get_weather');
			await registerToolSession(tool);
			setPendingGate({
				readyToExecute: false,
				credentials: [
					{
						credentialId: 'c1',
						credentialName: 'Slack',
						credentialType: 'slackOAuth2Api',
						status: 'missing',
						authorizationUrl: 'https://n8n.test/authorize/c1',
					},
				],
			});

			const server = serverWithUrlElicitation(new Error('client closed'));
			const handler = getCallToolHandler(server);
			const result = await handler(
				{ params: { name: 'get_weather', arguments: {} } },
				{ sessionId, requestId },
			);

			expect(server.elicitInput).toHaveBeenCalled();
			expect(result.isError).toBe(true);
			// Fallback response carries the raw URL.
			expect(result.content[0].text).toContain('https://n8n.test/authorize/c1');
		});

		it('falls back to text when a missing credential has no connection URL', async () => {
			const tool = createMockTool('get_weather');
			await registerToolSession(tool);
			setPendingGate({
				readyToExecute: false,
				credentials: [
					{
						credentialId: 'c1',
						credentialName: 'Slack',
						credentialType: 'slackOAuth2Api',
						status: 'missing',
						authorizationUrl: 'https://n8n.test/authorize/c1',
					},
					{
						credentialId: 'c2',
						credentialName: 'Header Auth',
						credentialType: 'httpHeaderAuth',
						status: 'missing',
					},
				],
			});

			const server = serverWithUrlElicitation([{ action: 'accept' }]);
			const handler = getCallToolHandler(server);
			const result = await handler(
				{ params: { name: 'get_weather', arguments: {} } },
				{ sessionId, requestId },
			);

			// Can't fully drive connection via elicitation, so use the text path.
			expect(server.elicitInput).not.toHaveBeenCalled();
			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain('https://n8n.test/authorize/c1');
			expect(result.content[0].text).toContain('Header Auth (httpHeaderAuth): not connected');
		});
	});
});
