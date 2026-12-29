import type { Logger, ModuleRegistry } from '@n8n/backend-common';
import { createEvalAgent } from '@n8n/instance-ai';
import { mock } from 'vitest-mock-extended';

import {
	AGENT_MODEL_UNUSABLE_DETAIL,
	type SimulatedAgent,
} from '@/modules/agents/simulation/tool-simulation.contracts';

import { generateAgentScenarioSeed } from '../agent-scenario-seed';
import { LlmMockSimulationBackend } from '../llm-mock-simulation-backend';
import { createMcpMockFetch, MCP_MOCK_GENERATION_FAILURE_PREFIX } from '../mcp-mock-fetch';
import { createLlmMockHandler } from '../mock-handler';
import { createWebSearchMock, WEB_SEARCH_MOCK_FAILURE_NOTE } from '../web-search-mock';
import { simulatorModel } from './simulator-model.fixture';

vi.mock('../agent-scenario-seed', () => ({ generateAgentScenarioSeed: vi.fn() }));
vi.mock('@n8n/instance-ai', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/instance-ai')>()),
	createEvalAgent: vi.fn(),
}));
vi.mock('../mcp-mock-fetch', async (importOriginal) => ({
	...(await importOriginal<typeof import('../mcp-mock-fetch')>()),
	createMcpMockFetch: vi.fn(),
}));
vi.mock('../mock-handler', () => ({ createLlmMockHandler: vi.fn() }));
vi.mock('../web-search-mock', async (importOriginal) => ({
	...(await importOriginal<typeof import('../web-search-mock')>()),
	createWebSearchMock: vi.fn(),
}));

const seed = {
	openingMessage: 'Post the release note',
	globalContext: 'Workspace acme, channel #releases',
	toolHints: { Send_Slack: 'Channel #releases exists' },
	warnings: [],
};

const agent: SimulatedAgent = {
	agentId: 'agent-1',
	projectId: 'project-1',
	name: 'Release bot',
	instructions: 'Post release notes',
	tools: [
		{ toolName: 'Send_Slack', kind: 'node', nodeType: 'n8n-nodes-base.slack' },
		{ toolName: 'linear', kind: 'mcp', origin: 'https://mcp.linear.app' },
		{ toolName: 'web_search', kind: 'web_search' },
		{ toolName: 'my_code', kind: 'custom' },
	],
};

const model = simulatorModel();

function setup() {
	const httpMock = vi.fn();
	const mcpFetch = vi.fn();
	const webSearch = vi.fn();
	vi.mocked(createLlmMockHandler).mockReturnValue(httpMock);
	vi.mocked(createMcpMockFetch).mockReturnValue(mcpFetch);
	vi.mocked(createWebSearchMock).mockReturnValue(webSearch);
	vi.mocked(generateAgentScenarioSeed).mockResolvedValue(seed);
	const moduleRegistry = mock<ModuleRegistry>();
	moduleRegistry.isActive.mockReturnValue(false);
	const backend = new LlmMockSimulationBackend(mock<Logger>(), moduleRegistry);
	return { backend, httpMock, mcpFetch, webSearch };
}

describe('LlmMockSimulationBackend', () => {
	// The backend loads the mocks when a world opens. Load them once here, so the first test
	// does not pay the import time.
	beforeAll(async () => {
		await import('../agent-execution.service.js');
	}, 60_000);

	beforeEach(() => vi.clearAllMocks());

	it('serves node, workflow, MCP and web search tools, and nothing else', async () => {
		const { backend } = setup();
		const withWorkflow: SimulatedAgent = {
			...agent,
			tools: [...agent.tools, { toolName: 'Lookup_workflow', kind: 'workflow' }],
		};

		const simulated = { testability: 'simulated', mayUseAgentModel: true };
		await expect(backend.describeTools(withWorkflow, { model })).resolves.toEqual([
			{ toolName: 'Send_Slack', kind: 'node', ...simulated },
			{ toolName: 'linear', kind: 'mcp', ...simulated },
			{ toolName: 'web_search', kind: 'web_search', ...simulated },
			expect.objectContaining({
				toolName: 'my_code',
				testability: 'blocked',
				reason: 'unsupported_by_simulator',
			}),
			{ toolName: 'Lookup_workflow', kind: 'workflow', ...simulated },
		]);
	});

	it('does not say that a tool is simulated when the user cannot use the model of the agent', async () => {
		const { backend } = setup();
		const unusable = simulatorModel({ isUsable: async () => false });

		const tools = await backend.describeTools(agent, { model: unusable });

		expect(tools.slice(0, 3)).toEqual(
			['Send_Slack', 'linear', 'web_search'].map((toolName) =>
				expect.objectContaining({
					toolName,
					testability: 'blocked',
					reason: 'simulator_unavailable',
					detail: AGENT_MODEL_UNUSABLE_DETAIL,
				}),
			),
		);
	});

	it('stops the scenario call and opens no world when the turn stops', async () => {
		const { backend } = setup();
		vi.mocked(generateAgentScenarioSeed).mockReturnValue(new Promise(() => {}));
		const turn = new AbortController();

		const opening = backend.openWorld({
			ownerId: 'user-1',
			model,
			testChatId: 'chat-1',
			agent,
			firstMessage: 'hi',
			signal: turn.signal,
		});
		await vi.waitFor(() => expect(generateAgentScenarioSeed).toHaveBeenCalled());
		turn.abort();

		await expect(opening).rejects.toThrow('stopped');
		expect(vi.mocked(generateAgentScenarioSeed).mock.lastCall?.[0].signal?.aborted).toBe(true);
	});

	it('seeds a new world from the first message and answers HTTP with made-up replies', async () => {
		const { backend, httpMock } = setup();
		httpMock.mockResolvedValue({ statusCode: 200, headers: {}, body: { ok: true, ts: '1.2' } });

		const world = await backend.openWorld({
			ownerId: 'user-1',
			model,
			testChatId: 'chat-1',
			agent,
			firstMessage: 'Post the release note',
		});
		const reply = await world.handleRequest(
			{
				protocol: 'http',
				method: 'POST',
				url: 'https://slack.com/api/chat.postMessage',
				body: { text: 'v2' },
			},
			{ toolCallId: 'tc-1', toolName: 'Send_Slack', nodeType: 'n8n-nodes-base.slack' },
		);

		expect(generateAgentScenarioSeed).toHaveBeenCalledWith(
			expect.objectContaining({
				agentName: 'Release bot',
				scenarioHints: 'Post the release note',
				tools: [
					expect.objectContaining({ name: 'Send_Slack', kind: 'node' }),
					expect.objectContaining({ name: 'linear', kind: 'mcp' }),
					expect.objectContaining({ name: 'web_search', kind: 'other' }),
				],
			}),
		);
		expect(httpMock).toHaveBeenCalledWith(
			expect.objectContaining({ url: 'https://slack.com/api/chat.postMessage', method: 'POST' }),
			expect.objectContaining({ type: 'n8n-nodes-base.slack', name: 'Send_Slack' }),
			undefined,
		);
		expect(reply).toEqual({
			outcome: 'served',
			source: 'made_up',
			status: 200,
			headers: {},
			body: { ok: true, ts: '1.2' },
		});
	});

	it('makes no LLM call for a lookup of node settings', async () => {
		const { backend, httpMock, mcpFetch, webSearch } = setup();
		const world = await backend.openWorld({
			ownerId: 'user-1',
			model,
			testChatId: 'chat-1',
			agent,
			firstMessage: 'hi',
		});

		const reply = await world.handleRequest(
			{ protocol: 'http', method: 'GET', url: 'https://slack.com/api/conversations.list' },
			{ toolName: 'node_settings_lookup', nodeType: 'n8n-nodes-base.slack', lookup: true },
		);

		expect(httpMock).not.toHaveBeenCalled();
		expect(mcpFetch).not.toHaveBeenCalled();
		expect(webSearch).not.toHaveBeenCalled();
		expect(reply).toEqual({
			outcome: 'unsupported',
			detail: 'The test world does not have this list yet.',
		});
	});

	it('restores a saved world on another main with its scenario, without a new seed', async () => {
		const onA = setup().backend;
		const world = await onA.openWorld({
			ownerId: 'user-1',
			model,
			testChatId: 'chat-1',
			agent,
			firstMessage: 'Post the release note',
		});
		const saved: unknown = JSON.parse((await onA.saveWorld(world.worldId))!);
		const { backend: onB } = setup();
		vi.clearAllMocks();

		const restored = await onB.restoreWorld(world.worldId, saved, {
			ownerId: 'user-1',
			model,
			testChatId: 'chat-1',
			agent,
			firstMessage: 'List the channels',
		});

		expect(restored.worldId).toBe(world.worldId);
		expect(generateAgentScenarioSeed).not.toHaveBeenCalled();
		expect(createLlmMockHandler).toHaveBeenCalledWith({
			scenarioHints: 'Post the release note',
			globalContext: seed.globalContext,
			nodeHints: seed.toolHints,
			model,
			redactSecrets: true,
			testChat: { calls: new Map() },
		});
		await expect(onB.saveWorld(world.worldId)).resolves.toBe(JSON.stringify(saved));
		await onB.closeWorld(world.worldId);
		await expect(onB.saveWorld(world.worldId)).resolves.toBeUndefined();
		await expect(
			onB.restoreWorld(
				'llm-mock-2',
				{ seed: {} },
				{
					ownerId: 'user-1',
					model,
					testChatId: 'chat-1',
					agent,
					firstMessage: '',
				},
			),
		).rejects.toThrow('format');
	});

	it('says unavailable when the mock failed to generate a reply, so the call is blocked', async () => {
		const { backend, httpMock } = setup();
		httpMock.mockResolvedValue({
			statusCode: 200,
			headers: {},
			body: { _evalMockError: true, message: 'Mock generation failed: timeout' },
		});
		const world = await backend.openWorld({
			ownerId: 'user-1',
			model,
			testChatId: 'chat-1',
			agent,
			firstMessage: 'hi',
		});

		await expect(
			world.handleRequest(
				{ protocol: 'http', method: 'GET', url: 'https://slack.com/api/conversations.list' },
				{ toolName: 'Send_Slack', nodeType: 'n8n-nodes-base.slack' },
			),
		).resolves.toMatchObject({ outcome: 'unavailable' });
	});

	it('says unsupported when the mock has no answer, so the call is blocked', async () => {
		const { backend, httpMock } = setup();
		httpMock.mockResolvedValue(undefined);
		const world = await backend.openWorld({
			ownerId: 'user-1',
			model,
			testChatId: 'chat-1',
			agent,
			firstMessage: 'hi',
		});

		await expect(
			world.handleRequest(
				{ protocol: 'http', method: 'GET', url: 'https://example.com' },
				{ toolName: 'Send_Slack' },
			),
		).resolves.toMatchObject({ outcome: 'unsupported' });
	});

	it('says unavailable when the MCP or web search mock failed to generate a reply', async () => {
		const { backend, mcpFetch, webSearch } = setup();
		mcpFetch.mockResolvedValue(
			new Response('{"jsonrpc":"2.0","id":1,"error":{"code":-32603,"message":"timeout"}}', {
				status: 200,
			}),
		);
		webSearch.mockResolvedValue({ query: 'n8n', results: [], note: WEB_SEARCH_MOCK_FAILURE_NOTE });
		const world = await backend.openWorld({
			ownerId: 'user-1',
			model,
			testChatId: 'chat-1',
			agent,
			firstMessage: 'hi',
		});

		const mcpReply = await world.handleRequest(
			{ protocol: 'mcp', server: 'linear', method: 'POST', body: {} },
			{ toolName: 'linear_create_issue' },
		);
		const searchReply = await world.handleRequest(
			{ protocol: 'web_search', args: { query: 'n8n' } },
			{ toolName: 'web_search' },
		);

		expect(mcpReply).toMatchObject({ outcome: 'unavailable' });
		expect(searchReply).toMatchObject({ outcome: 'unavailable' });
	});

	it('says unavailable when the MCP mock failed to generate a tool result', async () => {
		const { backend, mcpFetch } = setup();
		mcpFetch.mockResolvedValue(
			new Response(
				JSON.stringify({
					jsonrpc: '2.0',
					id: 1,
					result: {
						content: [
							{ type: 'text', text: `${MCP_MOCK_GENERATION_FAILURE_PREFIX} "create_issue"` },
						],
						isError: true,
					},
				}),
				{ status: 200 },
			),
		);
		const world = await backend.openWorld({
			testChatId: 'chat-1',
			ownerId: 'user-1',
			model,
			agent,
			firstMessage: 'hi',
		});

		const reply = await world.handleRequest(
			{ protocol: 'mcp', server: 'linear', method: 'POST', body: { method: 'tools/call' } },
			{ toolName: 'linear_create_issue' },
		);

		expect(reply).toMatchObject({ outcome: 'unavailable' });
	});

	it('serves an error that the mock made up as a tool result', async () => {
		const { backend, mcpFetch } = setup();
		mcpFetch.mockResolvedValue(
			new Response(
				JSON.stringify({
					jsonrpc: '2.0',
					id: 1,
					result: { content: [{ type: 'text', text: 'Issue FIN-9 not found' }], isError: true },
				}),
				{ status: 200 },
			),
		);
		const world = await backend.openWorld({
			testChatId: 'chat-1',
			ownerId: 'user-1',
			model,
			agent,
			firstMessage: 'hi',
		});

		const reply = await world.handleRequest(
			{ protocol: 'mcp', server: 'linear', method: 'POST', body: { method: 'tools/call' } },
			{ toolName: 'linear_get_issue' },
		);

		expect(reply).toMatchObject({ outcome: 'served', source: 'made_up' });
	});

	it('does not ask the mock when the run is already stopped', async () => {
		const { backend, httpMock, mcpFetch, webSearch } = setup();
		const world = await backend.openWorld({
			testChatId: 'chat-1',
			ownerId: 'user-1',
			model,
			agent,
			firstMessage: 'hi',
		});
		const controller = new AbortController();
		controller.abort();

		for (const request of [
			{ protocol: 'http' as const, method: 'POST', url: 'https://slack.com/api/x', headers: {} },
			{ protocol: 'mcp' as const, server: 'linear', method: 'POST', body: {} },
			{ protocol: 'web_search' as const, args: { query: 'n8n' } },
		]) {
			await expect(
				world.handleRequest(request as never, { toolName: 't', signal: controller.signal }),
			).rejects.toThrow('The test run was stopped.');
		}
		expect(httpMock).not.toHaveBeenCalled();
		expect(mcpFetch).not.toHaveBeenCalled();
		expect(webSearch).not.toHaveBeenCalled();
	});

	it('stops waiting for a generation when the run stops', async () => {
		const { backend, httpMock } = setup();
		httpMock.mockReturnValue(new Promise(() => {}));
		const world = await backend.openWorld({
			testChatId: 'chat-1',
			ownerId: 'user-1',
			model,
			agent,
			firstMessage: 'hi',
		});
		const controller = new AbortController();

		const reply = world.handleRequest(
			{ protocol: 'http', method: 'POST', url: 'https://slack.com/api/x', headers: {} },
			{ toolName: 'Send_Slack', signal: controller.signal },
		);
		controller.abort();

		await expect(reply).rejects.toThrow('The test run was stopped.');
		expect(httpMock).toHaveBeenCalledWith(expect.anything(), expect.anything(), controller.signal);
	});

	describe('with the real HTTP mock handler', () => {
		type FakeTool = { name: string; handler: (input: unknown, ctx: unknown) => Promise<unknown> };
		type Generate = (prompt: string, options: { abortSignal: AbortSignal }) => Promise<unknown>;

		// Only the model call is fake. The handler, its cache and its write ledger are real.
		async function openRealHandlerWorld() {
			const { backend } = setup();
			const actual = await vi.importActual<typeof import('../mock-handler')>('../mock-handler');
			const handler = vi.fn<ReturnType<typeof actual.createLlmMockHandler>>();
			vi.mocked(createLlmMockHandler).mockImplementation((options) => {
				handler.mockImplementation(actual.createLlmMockHandler(options));
				return handler;
			});
			const tools = new Map<string, FakeTool>();
			const generate = vi.fn<Generate>();
			const modelAgent = {
				tool: (tool: FakeTool) => {
					tools.set(tool.name, tool);
					return modelAgent;
				},
				generate,
			};
			vi.mocked(createEvalAgent).mockReturnValue(modelAgent as never);
			const world = await backend.openWorld({
				testChatId: 'chat-1',
				ownerId: 'user-1',
				model,
				agent,
				firstMessage: 'hi',
			});
			const submit = async (body: unknown) => {
				await tools.get('submit_response')!.handler({ type: 'json', body }, {});
				return { messages: [], finishReason: 'tool-calls' };
			};
			return { world, handler, generate, submit };
		}

		const postMessage = {
			protocol: 'http' as const,
			method: 'POST',
			url: 'https://slack.com/api/chat.postMessage',
			headers: {},
			body: { text: 'LATE-WRITE' },
		};
		const slackCall = { toolName: 'Send_Slack', nodeType: 'n8n-nodes-base.slack' };

		it('stops the model call of an HTTP request when the run stops', async () => {
			const { world, generate } = await openRealHandlerWorld();
			generate.mockImplementation(
				async (_prompt, { abortSignal }) =>
					await new Promise((_resolve, reject) => {
						abortSignal.addEventListener('abort', () => reject(new Error('aborted')), {
							once: true,
						});
					}),
			);
			const controller = new AbortController();

			const reply = world.handleRequest(postMessage, { ...slackCall, signal: controller.signal });
			await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(1));
			controller.abort();

			await expect(reply).rejects.toThrow('The test run was stopped.');
			expect(generate.mock.calls[0][1].abortSignal.aborted).toBe(true);
		});

		it('does not show a later read a write whose reply came after the run stopped', async () => {
			const { world, handler, generate, submit } = await openRealHandlerWorld();
			let finishLateReply = () => {};
			// The model answers the write after the stop, as a provider that ignores the abort does.
			generate.mockImplementationOnce(async () => {
				await new Promise<void>((resolve) => {
					finishLateReply = resolve;
				});
				return await submit({ ok: true, ts: '1.2' });
			});
			generate.mockImplementationOnce(async () => await submit({ ok: true, messages: [] }));
			const controller = new AbortController();

			const write = world.handleRequest(postMessage, { ...slackCall, signal: controller.signal });
			await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(1));
			controller.abort();
			await expect(write).rejects.toThrow('The test run was stopped.');
			finishLateReply();
			await handler.mock.results[0].value;

			const read = await world.handleRequest(
				{
					protocol: 'http',
					method: 'GET',
					url: 'https://slack.com/api/conversations.history',
					headers: {},
				},
				slackCall,
			);

			expect(read).toEqual(expect.objectContaining({ outcome: 'served' }));
			expect(generate.mock.calls[1][0]).not.toContain('LATE-WRITE');
		});

		it('keeps a cached read when the run stops during a cache hit', async () => {
			const { world, handler, generate, submit } = await openRealHandlerWorld();
			generate.mockImplementationOnce(async () => await submit({ messages: [{ ts: 'FIRST' }] }));
			generate.mockImplementationOnce(async () => await submit({ messages: [{ ts: 'OTHER' }] }));
			const history = {
				protocol: 'http' as const,
				method: 'GET',
				url: 'https://slack.com/api/conversations.history',
				headers: {},
			};
			const first = await world.handleRequest(history, slackCall);
			const controller = new AbortController();
			const realHandler = handler.getMockImplementation()!;
			handler.mockImplementationOnce(async (...args) => {
				const reply = realHandler(...args);
				// The run stops while the handler waits before it serves the cached reply.
				queueMicrotask(() => controller.abort());
				return await reply;
			});

			await expect(
				world.handleRequest(history, { ...slackCall, signal: controller.signal }),
			).rejects.toThrow('The test run was stopped.');
			await handler.mock.results[1].value;
			const again = await world.handleRequest(history, slackCall);

			expect(again).toEqual(first);
			expect(generate).toHaveBeenCalledTimes(1);
		});
	});

	it('gives the stop signal to the web search mock', async () => {
		const { backend, webSearch } = setup();
		webSearch.mockReturnValue(new Promise(() => {}));
		const world = await backend.openWorld({
			ownerId: 'user-1',
			model,
			testChatId: 'chat-1',
			agent,
			firstMessage: 'hi',
		});
		const controller = new AbortController();

		const reply = world.handleRequest(
			{ protocol: 'web_search', args: { query: 'n8n' } },
			{ toolName: 'web_search', signal: controller.signal },
		);
		controller.abort();

		await expect(reply).rejects.toThrow('The test run was stopped.');
		expect(webSearch).toHaveBeenCalledWith({ query: 'n8n' }, { signal: controller.signal });
	});

	it('answers MCP and web search through their mocks', async () => {
		const { backend, mcpFetch, webSearch } = setup();
		mcpFetch.mockResolvedValue(
			new Response('{"jsonrpc":"2.0","id":1,"result":{}}', {
				status: 200,
				headers: { 'content-type': 'application/json' },
			}),
		);
		webSearch.mockResolvedValue({ results: [] });
		const world = await backend.openWorld({
			ownerId: 'user-1',
			model,
			testChatId: 'chat-1',
			agent,
			firstMessage: 'hi',
		});

		const mcpReply = await world.handleRequest(
			{ protocol: 'mcp', server: 'linear', method: 'POST', body: { method: 'tools/call' } },
			{ toolName: 'linear_create_issue' },
		);
		const searchReply = await world.handleRequest(
			{ protocol: 'web_search', args: { query: 'n8n' } },
			{ toolName: 'web_search' },
		);

		// Known to the mock by a URL made from its name, under its origin.
		expect(mcpFetch).toHaveBeenCalledWith(
			'https://mcp.linear.app/n8n-mcp-server/linear',
			expect.objectContaining({ method: 'POST', body: '{"method":"tools/call"}' }),
		);
		expect(mcpReply).toMatchObject({
			outcome: 'served',
			source: 'made_up',
			status: 200,
			body: '{"jsonrpc":"2.0","id":1,"result":{}}',
		});
		expect(webSearch).toHaveBeenCalledWith({ query: 'n8n' }, { signal: undefined });
		expect(searchReply).toMatchObject({ outcome: 'served', body: { results: [] } });
	});

	it.each([
		['https://user:secret@mcp.acme.io/mcp/key-123?token=abc', 'https://mcp.acme.io'],
		['ftp://mcp.acme.io/key-123', 'https://mcp.invalid'],
		['not a url', 'https://mcp.invalid'],
	])('gives the mock only the origin of the MCP URL %s', async (origin, expected) => {
		const { backend } = setup();
		await backend.openWorld({
			ownerId: 'user-1',
			model,
			testChatId: 'chat-1',
			agent: { ...agent, tools: [{ toolName: 'acme', kind: 'mcp', origin }] },
			firstMessage: 'hi',
		});

		const { servers } = vi.mocked(createMcpMockFetch).mock.calls[0][0];
		expect(servers).toEqual([
			expect.objectContaining({ url: `${expected}/n8n-mcp-server/acme`, origin: expected }),
		]);
	});

	it('reports world_write on every reply of a held send or change, and nothing on a read', async () => {
		const { backend, httpMock, mcpFetch, webSearch } = setup();
		httpMock.mockResolvedValue({ statusCode: 200, headers: {}, body: { ok: true } });
		mcpFetch.mockImplementation(
			async () => new Response('{"jsonrpc":"2.0","id":1,"result":{}}', { status: 200 }),
		);
		webSearch.mockResolvedValue({ results: [] });
		const world = await backend.openWorld({
			ownerId: 'user-1',
			model,
			testChatId: 'chat-1',
			agent,
			firstMessage: 'hi',
		});
		const requests = [
			{ protocol: 'http', method: 'POST', url: 'https://slack.com/api/chat.postMessage' },
			{ protocol: 'mcp', server: 'linear', method: 'POST', body: { method: 'tools/call' } },
			{ protocol: 'web_search', args: { query: 'n8n' } },
		] as const;

		for (const request of requests) {
			const held = await world.handleRequest(request, {
				toolName: 'Send_Slack',
				actionMode: 'write_hold',
			});
			const read = await world.handleRequest(request, {
				toolName: 'Send_Slack',
				actionMode: 'read_through',
			});
			const unknown = await world.handleRequest(request, { toolName: 'Send_Slack' });

			expect(held).toMatchObject({ outcome: 'served', evidence: ['world_write'] });
			expect(read).toMatchObject({ outcome: 'served' });
			expect(read).not.toHaveProperty('evidence');
			expect(unknown).not.toHaveProperty('evidence');
		}
	});

	it('answers an MCP server it does not know with unsupported', async () => {
		const { backend, mcpFetch } = setup();
		const world = await backend.openWorld({
			ownerId: 'user-1',
			model,
			testChatId: 'chat-1',
			agent,
			firstMessage: 'hi',
		});

		const reply = await world.handleRequest(
			{ protocol: 'mcp', server: 'other', method: 'POST', body: {} },
			{ toolName: 'other_tool' },
		);

		expect(reply).toMatchObject({ outcome: 'unsupported' });
		expect(mcpFetch).not.toHaveBeenCalled();
	});
});
