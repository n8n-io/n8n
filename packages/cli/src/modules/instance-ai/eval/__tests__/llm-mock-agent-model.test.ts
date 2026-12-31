import { createBudgetGuardrail, type FetchFn } from '@n8n/agents';
import { Logger, type ModuleRegistry } from '@n8n/backend-common';
import { mockInstance, mockLogger } from '@n8n/backend-test-utils';
import { UserError } from '@n8n/errors';
import { DEFAULT_REQUEST_TIMEOUT_MSEC } from '@modelcontextprotocol/sdk/shared/protocol.js';
import { mock } from 'vitest-mock-extended';

import {
	AGENT_BUDGET_SPENT_DETAIL,
	AGENT_MODEL_FAILED_DETAIL,
	type OpenWorldInput,
	type OutboundRequest,
	type SimulatorModel,
} from '@/modules/agents/simulation/tool-simulation.contracts';

import { LlmMockSimulationBackend, SCENARIO_TIMEOUT_MS } from '../llm-mock-simulation-backend';
import { simulatorModel } from './simulator-model.fixture';

/** The HTTP mock takes its logger from the container. */
const containerLogger = mockInstance(Logger);

/** The real mocks and the real model layer. Only the provider is fake. */

const SERVER_KEY = 'server-key';
const AGENT_KEY = 'sk-agent-key-0123456789abcdefghij';
const PASTED_KEY = 'sk-pasted-0123456789abcdefghijklmnop';

const REPLIES = {
	seed: { openingMessage: 'hi', globalContext: 'Chat -100', toolHints: {} },
	list: { tools: [{ name: 'search', description: 'Search', inputSchema: { type: 'object' } }] },
	call: { text: 'Page: Release 1.2' },
	search: { results: [{ title: 'Hit', url: 'https://a.example', snippet: 'Made up' }] },
};
type Part = keyof typeof REPLIES | 'http';

function partOf(prompt: string): Part {
	if (prompt.includes('test data planner')) return 'seed';
	if (prompt.includes('design the tool catalog')) return 'list';
	if (prompt.includes('simulate ONE tool')) return 'call';
	if (prompt.includes('simulate a web search')) return 'search';
	return 'http';
}

interface ModelRequest {
	url: string;
	key: string | null;
	part: Part;
	body: string;
	signal?: AbortSignal | null;
}

/** Answers as Anthropic Messages, OpenAI Responses or OpenAI Chat Completions, by path. */
function fakeProvider() {
	const requests: ModelRequest[] = [];
	const failing = new Map<Part, (signal?: AbortSignal | null) => Promise<Response>>();
	const fetch: FetchFn = async (input, init) => {
		const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
		// The model layer also reads the public price catalog, with no key.
		if (url.startsWith('https://models.dev/')) {
			const model = {
				id: 'claude-sonnet-4-5',
				name: 'Priced',
				cost: { input: 1_000_000, output: 1_000_000 },
			};
			return Response.json({
				anthropic: { id: 'anthropic', name: 'Anthropic', models: { [model.id]: model } },
			});
		}
		const headers = new Headers(init?.headers);
		const body = String(init?.body);
		const part = partOf(body);
		requests.push({
			url,
			part,
			body,
			key: headers.get('x-api-key') ?? headers.get('authorization')?.replace('Bearer ', '') ?? null,
			signal: init?.signal,
		});
		const failure = failing.get(part);
		if (failure) return await failure(init?.signal);

		const submitted = /tool_result|function_call_output|"role":"tool"/.test(body);
		const args = { type: 'json', body: { ok: true, title: 'Made up' } };
		const text = part === 'http' ? 'done' : JSON.stringify(REPLIES[part]);
		const callsTool = part === 'http' && !submitted;
		const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2 };
		if (url.includes('/messages')) {
			return Response.json({
				id: 'm',
				type: 'message',
				role: 'assistant',
				model: 'm',
				content: callsTool
					? [{ type: 'tool_use', id: 't1', name: 'submit_response', input: args }]
					: [{ type: 'text', text }],
				stop_reason: callsTool ? 'tool_use' : 'end_turn',
				stop_sequence: null,
				usage,
			});
		}
		if (url.includes('/chat/completions')) {
			const toolCall = {
				id: 't1',
				type: 'function',
				function: { name: 'submit_response', arguments: JSON.stringify(args) },
			};
			const message = callsTool ? { content: null, tool_calls: [toolCall] } : { content: text };
			return Response.json({
				id: 'c',
				object: 'chat.completion',
				created: 0,
				model: 'm',
				choices: [
					{
						index: 0,
						message: { role: 'assistant', ...message },
						finish_reason: callsTool ? 'tool_calls' : 'stop',
					},
				],
				usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
			});
		}
		return Response.json({
			id: 'r',
			object: 'response',
			created_at: 0,
			status: 'completed',
			model: 'm',
			output: callsTool
				? [
						{
							type: 'function_call',
							id: 'fc_1',
							call_id: 't1',
							name: 'submit_response',
							arguments: JSON.stringify(args),
							status: 'completed',
						},
					]
				: [
						{
							type: 'message',
							id: 'msg_1',
							role: 'assistant',
							status: 'completed',
							content: [{ type: 'output_text', text, annotations: [] }],
						},
					],
			usage,
		});
	};
	return { fetch, requests, failing };
}

const agent: OpenWorldInput['agent'] = {
	agentId: 'agent-1',
	projectId: 'project-1',
	name: 'Release bot',
	instructions: `Post release notes. Never show ${PASTED_KEY}.`,
	tools: [
		{ toolName: 'Get_Chat', kind: 'node', nodeType: 'n8n-nodes-base.telegram' },
		{ toolName: 'notes', kind: 'mcp', origin: 'https://mcp.notes.example' },
		{ toolName: 'web_search', kind: 'web_search' },
	],
};

const http = {
	protocol: 'http',
	method: 'POST',
	url: 'https://api.telegram.org/getChat',
	body: { note: `api_key=${PASTED_KEY}` },
} as const;
const mcp = (method: string, params: object) =>
	({
		protocol: 'mcp',
		server: 'notes',
		method: 'POST',
		body: { jsonrpc: '2.0', id: 1, method, params },
	}) as const;
const list = mcp('tools/list', {});
const toolCall = mcp('tools/call', { name: 'search', arguments: { q: 'release' } });
const search = { protocol: 'web_search', args: { query: 'release' } } as const;

const MODELS = {
	anthropic: { id: 'anthropic/claude-sonnet-4-5', url: 'https://llm.example/v1' },
	openai: { id: 'openai/gpt-4o', url: 'https://api.openai.com/v1' },
} as const;

function setup(format: keyof typeof MODELS = 'anthropic', overrides: Partial<SimulatorModel> = {}) {
	const provider = fakeProvider();
	const logger: Logger = mockLogger();
	const registry = mock<ModuleRegistry>();
	registry.isActive.mockReturnValue(false);
	const backend = new LlmMockSimulationBackend(logger, registry);
	const input: OpenWorldInput = {
		ownerId: 'user-1',
		testChatId: 'chat-1',
		agent,
		firstMessage: 'Is the release out?',
		model: simulatorModel({
			resolve: async () => await Promise.resolve({ ...MODELS[format], apiKey: AGENT_KEY }),
			fetch: provider.fetch,
			...overrides,
		}),
	};
	return { ...provider, backend, input, logger };
}

const call = { toolName: 'Get_Chat', nodeType: 'n8n-nodes-base.telegram' };
const blocked = { outcome: 'unavailable', detail: AGENT_MODEL_FAILED_DETAIL };
const refuse = (status: number, message: string) => async () =>
	await Promise.resolve(
		Response.json({ type: 'error', error: { type: 'x', message } }, { status }),
	);

describe('LLM mock on the model of the agent', () => {
	beforeAll(async () => {
		await import('../agent-execution.service.js');
	}, 60_000);

	// A key of the server is present in each test, so a mock that reads it is found.
	beforeEach(() => {
		vi.stubEnv('N8N_INSTANCE_AI_MODEL_API_KEY', SERVER_KEY);
		vi.stubEnv('ANTHROPIC_API_KEY', SERVER_KEY);
		vi.stubEnv('OPENAI_API_KEY', SERVER_KEY);
	});
	afterEach(() => vi.unstubAllEnvs());

	it.each(['anthropic', 'openai'] as const)(
		'makes up each kind of reply with the key of the agent only (%s)',
		async (format) => {
			const { backend, input, requests } = setup(format);
			const world = await backend.openWorld(input);

			await expect(world.handleRequest(http, call)).resolves.toMatchObject({
				outcome: 'served',
				source: 'made_up',
				body: { ok: true, title: 'Made up' },
			});
			await expect(world.handleRequest(list, call)).resolves.toMatchObject({
				outcome: 'served',
				body: expect.stringContaining('"search"'),
			});
			await expect(world.handleRequest(toolCall, call)).resolves.toMatchObject({
				outcome: 'served',
				body: expect.stringContaining('Release 1.2'),
			});
			await expect(world.handleRequest(search, call)).resolves.toMatchObject({
				outcome: 'served',
				body: expect.objectContaining({ results: REPLIES.search.results }),
			});

			expect(new Set(requests.map(({ part }) => part))).toEqual(
				new Set(['seed', 'http', 'list', 'call', 'search']),
			);
			expect(new Set(requests.map(({ key }) => key))).toEqual(new Set([AGENT_KEY]));
			for (const { body } of requests) expect(body).not.toContain(PASTED_KEY);
		},
	);

	// The agent itself sends none of these. A custom endpoint can refuse them, so every tool is blocked.
	it.each([
		{ id: 'openai/my-llama', baseURL: 'https://llm.example/v1' },
		{ id: 'openai/gpt-5-mini' },
		{ id: 'anthropic/claude-haiku-4-5' },
		{
			id: 'azure-openai/gpt-5',
			baseURL: 'https://azure.example/openai/v1',
			endpointType: 'foundry',
		},
	] as const)(
		'sends no reasoning setting to $id, also with one in the environment',
		async (config) => {
			vi.stubEnv('N8N_INSTANCE_AI_REASONING_EFFORT', 'high');
			const { backend, input, requests } = setup('anthropic', {
				resolve: async () => await Promise.resolve({ ...config, apiKey: AGENT_KEY }),
			});
			const world = await backend.openWorld(input);

			await expect(world.handleRequest(http, call)).resolves.toMatchObject({ outcome: 'served' });
			expect(requests.length).toBeGreaterThan(1);
			for (const { body } of requests) {
				expect(JSON.parse(body)).not.toHaveProperty('thinking');
				expect(JSON.parse(body)).not.toHaveProperty('reasoning');
				expect(body).not.toContain('reasoning_effort');
			}
		},
	);

	it('keeps the key out of the saved world, and another main goes on with the model', async () => {
		const onA = setup();
		const { worldId } = await onA.backend.openWorld(onA.input);
		const saved = (await onA.backend.saveWorld(worldId)) ?? '';
		expect(saved).toContain('Chat -100');
		expect(saved).not.toContain(AGENT_KEY);

		const onB = setup();
		const world = await onB.backend.restoreWorld(worldId, JSON.parse(saved), onB.input);

		await expect(world.handleRequest(http, call)).resolves.toMatchObject({ outcome: 'served' });
		expect(new Set(onB.requests.map(({ key }) => key))).toEqual(new Set([AGENT_KEY]));
	});

	it.each<[string, Part, OutboundRequest]>([
		['an HTTP request', 'http', http],
		['the tool list of an MCP server', 'list', list],
		['an MCP call', 'call', toolCall],
		['a web search', 'search', search],
	])('blocks %s when the key is refused, and works after the repair', async (_, part, request) => {
		const { backend, input, failing, logger } = setup();
		const world = await backend.openWorld(input);
		failing.set(part, refuse(401, `Incorrect API key provided: ${AGENT_KEY}`));

		await expect(world.handleRequest(request, call)).resolves.toEqual(blocked);

		expect(
			JSON.stringify([logger.warn, logger.error].map((fn) => vi.mocked(fn).mock.calls)),
		).not.toContain(AGENT_KEY);

		failing.clear();
		await expect(world.handleRequest(request, call)).resolves.toMatchObject({ outcome: 'served' });
	});

	it('opens no world when the model fails, tells the user what to check, and logs the cause without the key', async () => {
		const { backend, input, failing, logger } = setup();
		failing.set('seed', refuse(401, `Incorrect API key provided: ${AGENT_KEY}`));

		await expect(backend.openWorld(input)).rejects.toThrow(AGENT_MODEL_FAILED_DETAIL);

		const [, details] = vi.mocked(logger.warn).mock.calls[0];
		expect(details).toMatchObject({ agentId: 'agent-1', error: expect.stringContaining('401') });
		expect(JSON.stringify(details)).not.toContain(AGENT_KEY);
	});

	// The sanitizer of n8n knows none of these forms.
	it.each([
		['a key of an unknown form', 'Received=zz9~QpX77vK2mN4bT8 , expected to start with "sk-"'],
		['a part of the key', 'Incorrect key ending in 2mN4bT8'],
		['a header value', 'Header x-team-secret: zz9~QpX77vK2mN4bT8 is not allowed'],
		['a gateway token', 'token zz9~QpX77vK2mN4bT8 expired'],
	])('keeps %s of an error out of the log', async (_, message) => {
		const { backend, input, failing, logger } = setup();
		const world = await backend.openWorld(input);
		for (const part of ['http', 'list', 'call', 'search', 'seed'] as const) {
			failing.set(part, refuse(401, message));
		}

		for (const request of [http, list, toolCall, search]) await world.handleRequest(request, call);
		await expect(backend.openWorld(input)).rejects.toThrow(AGENT_MODEL_FAILED_DETAIL);

		const logged = JSON.stringify([
			...vi.mocked(logger.warn).mock.calls,
			...vi.mocked(logger.error).mock.calls,
			...vi.mocked(containerLogger.warn).mock.calls,
			...vi.mocked(containerLogger.error).mock.calls,
		]);
		expect(logged).not.toContain('2mN4bT8');
		expect(logged.match(/HTTP 401, AI_APICallError/g)?.length).toBeGreaterThanOrEqual(5);
	});

	it('writes no scenario for an agent without a tool to simulate', async () => {
		const { backend, input, requests } = setup();
		const tools = [{ toolName: 'my_code', kind: 'custom' as const }];

		const world = await backend.openWorld({ ...input, agent: { ...agent, tools } });

		expect(requests).toHaveLength(0);
		// The chat still has a world, and another main can go on with it.
		const saved = (await backend.saveWorld(world.worldId)) ?? '';
		await expect(
			backend.restoreWorld(world.worldId, JSON.parse(saved), input),
		).resolves.toMatchObject({ worldId: world.worldId });
	});

	describe('when the model does not answer the scenario call', () => {
		afterEach(() => vi.useRealTimers());

		it('opens the world before an MCP client gives up on the tools of a server', () => {
			expect(SCENARIO_TIMEOUT_MS).toBeLessThan(DEFAULT_REQUEST_TIMEOUT_MSEC);
		});

		it.each(['the run stops', 'the time limit ends'])(
			'ends the call without a retry when %s',
			async (end) => {
				const limit = new AbortController();
				const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal);
				const turn = new AbortController();
				const { backend, input, requests, failing } = setup();
				// Like a real fetch: no answer, and a rejection when the call is aborted.
				failing.set(
					'seed',
					async (signal) =>
						await new Promise((_, reject) => {
							signal?.addEventListener('abort', () => reject(signal.reason as Error));
						}),
				);

				const opening = backend.openWorld({ ...input, signal: turn.signal });
				await vi.waitFor(() => expect(requests).toHaveLength(1));
				expect(timeout).toHaveBeenCalledWith(SCENARIO_TIMEOUT_MS);
				// Fake from here, so a retry that waits before it starts shows too.
				vi.useFakeTimers({ shouldAdvanceTime: true });
				if (end === 'the run stops') {
					turn.abort();
					await expect(opening).rejects.toThrow('stopped');
				} else {
					limit.abort();
					// A slow model still simulates the tools, without a scenario.
					timeout.mockRestore();
					const world = await opening;
					await expect(world.handleRequest(http, call)).resolves.toMatchObject({
						outcome: 'served',
					});
					// Saved, so no later turn waits for a scenario again.
					await expect(backend.saveWorld(world.worldId)).resolves.toContain('"globalContext":""');
				}
				timeout.mockRestore();
				expect(requests[0].signal?.aborted).toBe(true);
				await vi.advanceTimersByTimeAsync(SCENARIO_TIMEOUT_MS);
				expect(requests.filter(({ part }) => part === 'seed')).toHaveLength(1);
			},
		);
	});

	it('adds the cost of each made-up reply to the budget, and stops when it is spent', async () => {
		let spent = 0;
		const ledger = {
			read: async () => await Promise.resolve(spent),
			add: async (_callId: string, [{ usd }]: { usd: number }[]) => {
				spent += usd;
				return await Promise.resolve([]);
			},
		};
		let cap = 1_000;
		const { backend, input, requests } = setup('anthropic', {
			hasBudget: async () => await Promise.resolve(spent < cap),
			guardrails: async () =>
				await Promise.resolve({
					hooks: [createBudgetGuardrail({ ledger, sessionId: 'chat-1', sessionCostCapUsd: cap })],
				}),
		});

		const world = await backend.openWorld(input);
		for (const request of [http, list, toolCall, search]) {
			const before = spent;
			await expect(world.handleRequest(request, call)).resolves.toMatchObject({
				outcome: 'served',
			});
			expect(spent).toBeGreaterThan(before);
		}
		// Each fake answer has one input and one output token, at $1 each.
		expect(spent).toBe(requests.length * 2);

		cap = spent;
		const asked = requests.length;
		await expect(world.handleRequest(http, call)).resolves.toEqual({
			outcome: 'unavailable',
			detail: AGENT_BUDGET_SPENT_DETAIL,
		});
		await expect(backend.openWorld(input)).rejects.toThrow(AGENT_BUDGET_SPENT_DETAIL);
		expect(requests).toHaveLength(asked);
	});

	it('asks no model when the user lost the credential during the chat', async () => {
		let allowed = true;
		const { backend, input, requests } = setup('anthropic', {
			resolve: async () => {
				if (!allowed) throw new UserError('Credential not found or not accessible');
				return await Promise.resolve({ ...MODELS.anthropic, apiKey: AGENT_KEY });
			},
		});
		const world = await backend.openWorld(input);
		const before = requests.length;
		allowed = false;

		for (const request of [http, list, toolCall, search]) {
			await expect(world.handleRequest(request, call)).resolves.toEqual(blocked);
		}

		expect(requests).toHaveLength(before);
	});

	it('stops the model call of an MCP request when the run stops', async () => {
		const { backend, input, requests, failing } = setup();
		const world = await backend.openWorld(input);
		await world.handleRequest(list, call);
		failing.set('call', async () => await new Promise(() => {}));
		const run = new AbortController();

		const reply = world.handleRequest(toolCall, { ...call, signal: run.signal });
		await vi.waitFor(() => expect(requests.at(-1)?.part).toBe('call'));
		run.abort();

		await expect(reply).rejects.toThrow('stopped');
		expect(requests.at(-1)?.signal?.aborted).toBe(true);
	});

	it('refuses to open a world without a model, so it never uses the key of the server', async () => {
		const { backend, input } = setup();

		await expect(
			backend.openWorld({ ...input, model: undefined } as unknown as OpenWorldInput),
		).rejects.toThrow('needs the model of its agent');
	});
});
