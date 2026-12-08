import type { ToolTestCapability } from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { TelemetryProxy } from '@n8n/backend-services';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { mock } from 'vitest-mock-extended';

import {
	type AgentSimulationGym,
	AgentSimulationGymProvider,
	type AgentSimulationGymTenant,
	type GymRequest,
	type GymResponse,
} from '../gym/agent-simulation-gym';
import { GYM_CALL_TIMEOUT_MS, GymSimulationBackend } from '../gym/gym-simulation-backend';
import { SimulationBackendRegistry } from '../simulation-backend-registry';
import {
	type OpenWorldInput,
	type OutboundRequest,
	type SimulatedAgent,
	type SimulatedReply,
	type SimulationBackend,
	type SimulationWorld,
	SimulatorUnavailableError,
	type ToolCallContext,
} from '../tool-simulation.contracts';

const VENDORS_BY_NODE: Record<string, string> = { 'n8n-nodes-base.slackTool': 'slack' };
const VENDORS_BY_HOST: Record<string, string> = { 'slack.com': 'slack' };

/** A tenant that keeps Slack messages, so a later read sees an earlier write. */
function fakeTenant(id: string): AgentSimulationGymTenant & { closed: boolean } {
	const messages: string[] = [];
	return {
		id,
		closed: false,
		async handle(vendor: string, request: GymRequest): Promise<GymResponse | undefined> {
			if (vendor !== 'slack') return undefined;
			const path = new URL(request.url).pathname;
			if (path === '/api/chat.postMessage') {
				messages.push((request.body as { text: string }).text);
				return { statusCode: 200, headers: { 'set-cookie': ['a=1', 'b=2'] }, body: { ok: true } };
			}
			if (path === '/api/conversations.history') {
				return { statusCode: 200, headers: {}, body: { messages } };
			}
			if (path === '/api/full') return { statusCode: 507, headers: {}, body: {} };
			if (path === '/api/other-auth') return { statusCode: 401, headers: {}, body: {} };
			if (path.startsWith('/_gym/')) return undefined;
			if (path === '/api/too-large') return { statusCode: 413, headers: {}, body: {} };
			if (path === '/api/broken') throw new Error('engine crashed');
			return { statusCode: 501, headers: {}, body: {} };
		},
		async signingSecret(vendor: string) {
			return vendor === 'slack' ? `signing-secret-of-${id}` : undefined;
		},
		async close() {
			this.closed = true;
		},
	};
}

/** The LLM mock: it makes up a reply for every node, workflow, MCP and web search call. */
function fakeLlmMock() {
	const world = {
		worldId: 'llm-mock-world-1',
		backend: 'llm-mock' as const,
		handleRequest: vi.fn(
			async (_request: OutboundRequest, _call: ToolCallContext): Promise<SimulatedReply> => ({
				outcome: 'served',
				source: 'made_up',
				status: 200,
				body: { made: 'up' },
			}),
		),
	};
	const backend = {
		id: 'llm-mock' as const,
		describeTools: vi.fn(async (simulated: SimulatedAgent) =>
			simulated.tools.map(
				(tool): ToolTestCapability => ({
					toolName: tool.toolName,
					kind: tool.kind,
					testability: 'simulated',
				}),
			),
		),
		openWorld: vi.fn(async (_input: OpenWorldInput): Promise<SimulationWorld> => world),
		closeWorld: vi.fn(async (_worldId: string) => {}),
	};
	return { backend, world };
}

function setup({
	bound = true,
	loads = true,
	fallback,
}: { bound?: boolean; loads?: boolean; fallback?: SimulationBackend } = {}) {
	const tenants: ReturnType<typeof fakeTenant>[] = [];
	const gym: AgentSimulationGym = {
		ready: vi.fn(async () => {
			if (!loads) throw new Error('Unable to locate aigym.node');
		}),
		vendorForNodeType: vi.fn(async (nodeType: string) => VENDORS_BY_NODE[nodeType]),
		vendorForHost: vi.fn(async (host: string) => VENDORS_BY_HOST[host]),
		openTenant: vi.fn(async (id: string) => {
			const tenant = fakeTenant(id);
			tenants.push(tenant);
			return tenant;
		}),
	};
	const provider = new AgentSimulationGymProvider();
	if (bound) provider.bind(gym);
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	const registry = new SimulationBackendRegistry();
	if (fallback) registry.registerFallback(fallback);
	const telemetry = mock<TelemetryProxy>();
	return {
		backend: new GymSimulationBackend(provider, logger, registry, telemetry),
		gym,
		tenants,
		telemetry,
		logger,
	};
}

const agent: SimulatedAgent = {
	agentId: 'agent-1',
	projectId: 'project-1',
	name: 'Support bot',
	instructions: '',
	tools: [
		{ toolName: 'Send Slack', kind: 'node', nodeType: 'n8n-nodes-base.slackTool' },
		{ toolName: 'Send Email', kind: 'node', nodeType: 'n8n-nodes-base.emailSendTool' },
		{ toolName: 'Call API', kind: 'node', nodeType: 'n8n-nodes-base.httpRequestTool' },
		{ toolName: 'Create ticket', kind: 'workflow' },
		{ toolName: 'linear', kind: 'mcp', origin: 'https://mcp.linear.app' },
		{ toolName: 'web_search', kind: 'web_search' },
	],
};

const openInput = { ownerId: 'user-1', testChatId: 'chat-1', agent, firstMessage: 'hi' };
const call = { toolName: 'Send Slack' };
const writeCall = { toolName: 'Send Slack', actionMode: 'write_hold' } as const;
const readCall = { toolName: 'Read Slack', actionMode: 'read_through' } as const;

const post = (text: string): OutboundRequest => ({
	protocol: 'http',
	method: 'POST',
	url: 'https://slack.com/api/chat.postMessage',
	body: { text },
});
const get = (path: string, host = 'slack.com'): OutboundRequest => ({
	protocol: 'http',
	method: 'GET',
	url: `https://${host}${path}`,
});

describe('GymSimulationBackend', () => {
	it('marks a tool simulated only when the Gym serves it', async () => {
		const { backend } = setup();

		const capabilities = await backend.describeTools(agent);

		expect(capabilities).toEqual([
			{ toolName: 'Send Slack', kind: 'node', testability: 'simulated' },
			{
				toolName: 'Send Email',
				kind: 'node',
				testability: 'blocked',
				reason: 'unsupported_by_simulator',
				detail: 'The test world does not have n8n-nodes-base.emailSendTool yet.',
			},
			{ toolName: 'Call API', kind: 'node', testability: 'simulated' },
			{ toolName: 'Create ticket', kind: 'workflow', testability: 'simulated' },
			{
				toolName: 'linear',
				kind: 'mcp',
				testability: 'blocked',
				reason: 'unsupported_by_simulator',
				detail: 'The test world does not have MCP servers yet.',
			},
			{
				toolName: 'web_search',
				kind: 'web_search',
				testability: 'blocked',
				reason: 'unsupported_by_simulator',
				detail: 'The test world does not have web search yet.',
			},
		]);
	});

	it('serves a later read from an earlier write in the same world', async () => {
		const { backend } = setup();
		const world = await backend.openWorld(openInput);

		const written = await world.handleRequest(post('Deploy done'), writeCall);
		const read = await world.handleRequest(get('/api/conversations.history'), readCall);

		expect(written).toEqual({
			outcome: 'served',
			source: 'world_state',
			evidence: ['world_write'],
			status: 200,
			headers: { 'set-cookie': ['a=1', 'b=2'] },
			body: { ok: true },
		});
		expect(read).toMatchObject({
			outcome: 'served',
			evidence: ['world_read'],
			body: { messages: ['Deploy done'] },
		});
	});

	it.each([
		{ method: 'POST', toolCall: readCall, evidence: 'world_read' },
		{ method: 'GET', toolCall: readCall, evidence: 'world_read' },
		{ method: 'GET', toolCall: writeCall, evidence: 'world_write' },
		{ method: 'DELETE', toolCall: writeCall, evidence: 'world_write' },
	])(
		'marks a $method request in a $toolCall.actionMode call as $evidence',
		async ({ method, toolCall, evidence }) => {
			const { backend } = setup();
			const world = await backend.openWorld(openInput);

			const reply = await world.handleRequest(
				{ protocol: 'http', method, url: 'https://slack.com/api/conversations.history' },
				toolCall,
			);

			expect(reply).toMatchObject({ outcome: 'served', evidence: [evidence] });
		},
	);

	it('tells the Gym which node sends the request, so the Gym can select the vendor', async () => {
		const { backend, gym } = setup();
		const world = await backend.openWorld(openInput);

		await world.handleRequest(post('from the Slack node'), {
			...call,
			nodeType: 'n8n-nodes-base.slack',
		});

		expect(gym.vendorForHost).toHaveBeenCalledWith('slack.com', 'n8n-nodes-base.slack');
	});

	it('keeps each set-cookie value apart instead of joining them into one cookie', async () => {
		const { backend } = setup();
		const world = await backend.openWorld(openInput);

		const reply = await world.handleRequest(post('with cookies'), call);

		expect(reply).toMatchObject({ headers: { 'set-cookie': ['a=1', 'b=2'] } });
	});

	it('gives each world its own tenant, so a new test chat starts empty', async () => {
		const { backend, tenants } = setup();
		const first = await backend.openWorld(openInput);
		await first.handleRequest(post('only in the first chat'), call);

		const second = await backend.openWorld({ ...openInput, testChatId: 'chat-2' });
		const read = await second.handleRequest(get('/api/conversations.history'), call);

		expect(read).toMatchObject({ body: { messages: [] } });
		expect(tenants).toHaveLength(2);
		expect(tenants[0].id).toMatch(/^agent-test-chat-1-/);
		expect(first.worldId).not.toBe(second.worldId);
	});

	it('opens a new tenant when the same test chat opens a world again', async () => {
		const { backend } = setup();

		const before = await backend.openWorld(openInput);
		const after = await backend.openWorld(openInput);

		expect(after.worldId).not.toBe(before.worldId);
	});

	it.each([
		['a host the Gym does not have', get('/v1/charges', 'api.stripe.com'), 'unsupported'],
		['a route the Gym answers with 501', get('/api/unknown.method'), 'unsupported'],
		['a full tenant', get('/api/full'), 'unavailable'],
		['a failing engine', get('/api/broken'), 'unavailable'],
		['an MCP request', { protocol: 'mcp', server: 'linear', method: 'POST' }, 'unsupported'],
		['a web search', { protocol: 'web_search', args: { query: 'n8n' } }, 'unsupported'],
		[
			'a URL that does not parse',
			{ protocol: 'http', method: 'GET', url: 'not a url' },
			'unsupported',
		],
		[
			'a URL that is not HTTP',
			{ protocol: 'http', method: 'GET', url: 'ftp://slack.com/api/conversations.history' },
			'unsupported',
		],
	] as [string, OutboundRequest, string][])(
		'blocks %s when the instance has no LLM mock',
		async (_name, request, outcome) => {
			const { backend } = setup();
			const world = await backend.openWorld(openInput);

			const reply = await world.handleRequest(request, call);

			expect(reply.outcome).toBe(outcome);
		},
	);

	it.each([
		['a full tenant (507)', '/api/full', 'The test world is full.'],
		[
			'a request that is too large (413)',
			'/api/too-large',
			'The request is too large for the test world.',
		],
	])('reports %s as unavailable with its own reason', async (_name, path, detail) => {
		const { backend } = setup();
		const world = await backend.openWorld(openInput);

		const reply = await world.handleRequest(get(path), call);

		expect(reply).toEqual({ outcome: 'unavailable', detail });
	});

	it('closes the tenant of a world once', async () => {
		const { backend, tenants } = setup();
		const world = await backend.openWorld(openInput);

		await backend.closeWorld(world.worldId);
		await backend.closeWorld(world.worldId);

		expect(tenants[0].closed).toBe(true);
	});

	it('does not ask the tenant of a world that is closed', async () => {
		const { backend, gym, tenants } = setup();
		const world = await backend.openWorld(openInput);
		const handle = vi.spyOn(tenants[0], 'handle');
		await backend.closeWorld(world.worldId);

		const reply = await world.handleRequest(post('after close'), call);

		expect(reply).toEqual({ outcome: 'unavailable', detail: 'The test world is closed.' });
		expect(gym.vendorForHost).not.toHaveBeenCalled();
		expect(handle).not.toHaveBeenCalled();
	});

	it('does not ask the tenant when the world closes while the Gym finds the vendor', async () => {
		const { backend, gym, tenants } = setup();
		const world = await backend.openWorld(openInput);
		const handle = vi.spyOn(tenants[0], 'handle');
		vi.mocked(gym.vendorForHost).mockImplementation(async () => {
			await backend.closeWorld(world.worldId);
			return 'slack';
		});

		const reply = await world.handleRequest(post('closed mid-lookup'), call);

		expect(reply).toEqual({ outcome: 'unavailable', detail: 'The test world is closed.' });
		expect(handle).not.toHaveBeenCalled();
	});

	it('reports a closed world, not a missing host, when the world closes during the lookup', async () => {
		const { backend, gym } = setup();
		const world = await backend.openWorld(openInput);
		vi.mocked(gym.vendorForHost).mockImplementation(async () => {
			await backend.closeWorld(world.worldId);
			return undefined;
		});

		const reply = await world.handleRequest(get('/api/x', 'unknown.example'), call);

		expect(reply).toEqual({ outcome: 'unavailable', detail: 'The test world is closed.' });
	});

	it('does not serve a reply when the world closes while the tenant answers', async () => {
		const { backend, tenants } = setup();
		const world = await backend.openWorld(openInput);
		vi.spyOn(tenants[0], 'handle').mockImplementation(async () => {
			await backend.closeWorld(world.worldId);
			return { statusCode: 200, headers: {}, body: { ok: true } };
		});

		const reply = await world.handleRequest(post('closed mid-request'), call);

		expect(reply).toEqual({ outcome: 'unavailable', detail: 'The test world is closed.' });
	});

	it('reports a closed world, not a failure, when the tenant fails after the world closes', async () => {
		const { backend, tenants } = setup();
		const world = await backend.openWorld(openInput);
		vi.spyOn(tenants[0], 'handle').mockImplementation(async () => {
			await backend.closeWorld(world.worldId);
			throw new Error('tenant freed');
		});

		const reply = await world.handleRequest(post('failed after close'), call);

		expect(reply).toEqual({ outcome: 'unavailable', detail: 'The test world is closed.' });
	});

	it('fails to open a world when the Gym cannot open a tenant', async () => {
		const { backend, gym } = setup();
		vi.mocked(gym.openTenant).mockRejectedValue(new Error('no free tenant slot'));

		await expect(backend.openWorld(openInput)).rejects.toThrow('no free tenant slot');
	});

	describe('when the test run stops', () => {
		it('stops waiting for a pending reply and passes the signal to the tenant', async () => {
			const { backend, tenants } = setup();
			const world = await backend.openWorld(openInput);
			const handle = vi.spyOn(tenants[0], 'handle').mockReturnValue(new Promise(() => {}));
			const controller = new AbortController();

			const reply = world.handleRequest(post('never answered'), {
				...call,
				signal: controller.signal,
			});
			await vi.waitFor(() => expect(handle).toHaveBeenCalled());
			controller.abort();

			await expect(reply).rejects.toThrow('The test run was stopped.');
			const passed = handle.mock.calls[0][2]?.signal;
			expect(passed?.aborted).toBe(true);
		});

		it('does not ask the Gym when the run already stopped', async () => {
			const { backend, gym, tenants } = setup();
			const world = await backend.openWorld(openInput);
			const handle = vi.spyOn(tenants[0], 'handle');
			const controller = new AbortController();
			controller.abort();

			await expect(
				world.handleRequest(post('too late'), { ...call, signal: controller.signal }),
			).rejects.toThrow('The test run was stopped.');
			expect(gym.vendorForHost).not.toHaveBeenCalled();
			expect(handle).not.toHaveBeenCalled();
		});

		it('does not ask the tenant when the run stops while the Gym finds the vendor', async () => {
			const { backend, gym, tenants } = setup();
			const world = await backend.openWorld(openInput);
			const handle = vi.spyOn(tenants[0], 'handle').mockReturnValue(new Promise(() => {}));
			const controller = new AbortController();
			vi.mocked(gym.vendorForHost).mockImplementation(async () => {
				controller.abort();
				return 'slack';
			});

			await expect(
				world.handleRequest(post('stopped mid-lookup'), { ...call, signal: controller.signal }),
			).rejects.toThrow('The test run was stopped.');
			expect(handle).not.toHaveBeenCalled();
		});
	});

	describe('when the Gym does not answer in time', () => {
		const timedOut = {
			outcome: 'unavailable',
			detail: `The test world did not answer within ${GYM_CALL_TIMEOUT_MS / 1000} seconds.`,
		};

		beforeEach(() => {
			vi.useFakeTimers();
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it('reports the world as unavailable when the tenant never answers', async () => {
			const { backend, tenants } = setup();
			const world = await backend.openWorld(openInput);
			const handle = vi.spyOn(tenants[0], 'handle').mockReturnValue(new Promise(() => {}));

			const reply = world.handleRequest(post('never answered'), call);
			await vi.advanceTimersByTimeAsync(GYM_CALL_TIMEOUT_MS);

			await expect(reply).resolves.toEqual(timedOut);
			// The tenant gets an aborted signal, so the Gym can drop the work.
			expect(handle.mock.calls[0][2]?.signal?.aborted).toBe(true);
		});

		it('reports the world as unavailable when the vendor lookup never settles', async () => {
			const { backend, gym, tenants } = setup();
			const world = await backend.openWorld(openInput);
			const handle = vi.spyOn(tenants[0], 'handle');
			vi.mocked(gym.vendorForHost).mockReturnValue(new Promise(() => {}));

			const reply = world.handleRequest(post('lookup hangs'), call);
			await vi.advanceTimersByTimeAsync(GYM_CALL_TIMEOUT_MS);

			await expect(reply).resolves.toEqual(timedOut);
			expect(handle).not.toHaveBeenCalled();
		});

		it('closes the world when the tenant never finishes its close', async () => {
			const { backend, gym, tenants } = setup();
			const world = await backend.openWorld(openInput);
			vi.spyOn(tenants[0], 'close').mockReturnValue(new Promise(() => {}));

			const closed = backend.closeWorld(world.worldId);
			const settled = expect(closed).rejects.toThrow('The test world did not answer in time.');
			await vi.advanceTimersByTimeAsync(GYM_CALL_TIMEOUT_MS);

			await settled;
			expect(vi.getTimerCount()).toBe(0);
			await expect(world.handleRequest(post('after close'), call)).resolves.toEqual({
				outcome: 'unavailable',
				detail: 'The test world is closed.',
			});
			expect(gym.vendorForHost).not.toHaveBeenCalled();
		});

		it('waits for a slow reply that comes before the deadline', async () => {
			const { backend, tenants } = setup();
			const world = await backend.openWorld(openInput);
			vi.spyOn(tenants[0], 'handle').mockImplementation(
				async () =>
					await new Promise((resolve) =>
						setTimeout(
							() => resolve({ statusCode: 200, headers: {}, body: { ok: true } }),
							GYM_CALL_TIMEOUT_MS - 1,
						),
					),
			);

			const reply = world.handleRequest(post('slow'), call);
			await vi.advanceTimersByTimeAsync(GYM_CALL_TIMEOUT_MS - 1);

			await expect(reply).resolves.toMatchObject({ outcome: 'served' });
			expect(vi.getTimerCount()).toBe(0);
		});

		it('still reports a stopped run when the run stops before the deadline', async () => {
			const { backend, tenants } = setup();
			const world = await backend.openWorld(openInput);
			const handle = vi.spyOn(tenants[0], 'handle').mockReturnValue(new Promise(() => {}));
			const controller = new AbortController();

			const reply = world.handleRequest(post('stopped'), { ...call, signal: controller.signal });
			const settled = expect(reply).rejects.toThrow('The test run was stopped.');
			await vi.waitFor(() => expect(handle).toHaveBeenCalled());
			controller.abort();

			await settled;
			expect(vi.getTimerCount()).toBe(0);
		});

		it('reports a closed world when the world closes before the deadline', async () => {
			const { backend, tenants } = setup();
			const world = await backend.openWorld(openInput);
			vi.spyOn(tenants[0], 'handle').mockReturnValue(new Promise(() => {}));

			const reply = world.handleRequest(post('closed while waiting'), call);
			await backend.closeWorld(world.worldId);
			await vi.advanceTimersByTimeAsync(GYM_CALL_TIMEOUT_MS);

			await expect(reply).resolves.toEqual({
				outcome: 'unavailable',
				detail: 'The test world is closed.',
			});
		});
	});

	describe('before a module binds the Gym', () => {
		it('reports every tool as blocked because the simulator is unavailable', async () => {
			const { backend } = setup({ bound: false });

			const capabilities = await backend.describeTools(agent);

			expect(capabilities).toHaveLength(agent.tools.length);
			for (const capability of capabilities) {
				expect(capability).toMatchObject({
					testability: 'blocked',
					reason: 'simulator_unavailable',
				});
			}
		});

		it('fails to open a world, so the test run blocks every simulated call', async () => {
			const { backend } = setup({ bound: false });

			await expect(backend.openWorld(openInput)).rejects.toThrow(
				'No module provides the test world.',
			);
		});
	});

	describe('when the Gym does not load', () => {
		const detail = 'The test world did not load on this instance. The server log shows the cause.';

		it('reports every tool as blocked because the simulator is unavailable', async () => {
			const { backend, gym } = setup({ loads: false });

			const capabilities = await backend.describeTools(agent);

			expect(capabilities).toEqual(
				agent.tools.map((tool) => ({
					toolName: tool.toolName,
					kind: tool.kind,
					testability: 'blocked',
					reason: 'simulator_unavailable',
					detail,
				})),
			);
			expect(gym.vendorForNodeType).not.toHaveBeenCalled();
		});

		it('fails to open a world with a detail for the user and opens no tenant', async () => {
			const { backend, gym } = setup({ loads: false });

			const opening = backend.openWorld(openInput);

			await expect(opening).rejects.toThrow(SimulatorUnavailableError);
			await expect(opening).rejects.toThrow(detail);
			expect(gym.openTenant).not.toHaveBeenCalled();
		});
	});

	describe('with the LLM mock as the fallback', () => {
		const fallbackOf = (reply: SimulatedReply) =>
			reply.outcome === 'served' ? reply.fallbackReason : undefined;

		it('marks the tools the Gym does not have as simulated by the LLM mock', async () => {
			const llmMock = fakeLlmMock();
			const { backend } = setup({ fallback: llmMock.backend });

			const capabilities = await backend.describeTools(agent);

			expect(capabilities.every((tool) => tool.testability === 'simulated')).toBe(true);
			// The LLM mock is asked only about the tools the Gym does not have.
			expect(llmMock.backend.describeTools).toHaveBeenCalledWith(
				expect.objectContaining({
					tools: [
						expect.objectContaining({ toolName: 'Send Email' }),
						expect.objectContaining({ toolName: 'linear' }),
						expect.objectContaining({ toolName: 'web_search' }),
					],
				}),
			);
		});

		it('keeps the Gym capabilities when the LLM mock fails to describe its tools', async () => {
			const llmMock = fakeLlmMock();
			llmMock.backend.describeTools.mockRejectedValue(new Error('mock crashed'));
			const { backend } = setup({ fallback: llmMock.backend });

			const capabilities = await backend.describeTools(agent);

			expect(capabilities).toContainEqual(
				expect.objectContaining({ toolName: 'Send Email', reason: 'unsupported_by_simulator' }),
			);
		});

		it.each([
			{
				name: 'a host the Gym does not have',
				request: get('/v1/charges', 'api.stripe.com'),
				nodeType: 'n8n-nodes-base.httpRequestTool',
				reason: 'gym_unknown_host',
				vendor: undefined,
			},
			{
				name: 'a node the Gym does not have',
				request: get('/v3/mail/send', 'api.sendgrid.com'),
				nodeType: 'n8n-nodes-base.sendGridTool',
				reason: 'gym_unsupported_tool',
				vendor: undefined,
			},
			{
				name: 'a route the Gym answers with 501',
				request: get('/api/unknown.method'),
				nodeType: 'n8n-nodes-base.slackTool',
				reason: 'gym_unsupported_tool',
				vendor: 'slack',
			},
			{
				name: 'an auth scheme the Gym does not accept (401)',
				request: get('/api/other-auth'),
				nodeType: 'n8n-nodes-base.slackTool',
				reason: 'gym_auth_unsupported',
				vendor: 'slack',
			},
			{
				name: 'an MCP request',
				request: { protocol: 'mcp', server: 'linear', method: 'POST' },
				nodeType: undefined,
				reason: 'gym_unsupported_tool',
				vendor: undefined,
			},
			{
				name: 'a web search',
				request: { protocol: 'web_search', args: { query: 'n8n' } },
				nodeType: undefined,
				reason: 'gym_unsupported_tool',
				vendor: undefined,
			},
		] as Array<{
			name: string;
			request: OutboundRequest;
			nodeType?: string;
			reason: string;
			vendor?: string;
		}>)(
			'makes up the reply for $name, labelled with the reason $reason',
			async ({ request, nodeType, reason, vendor }) => {
				const llmMock = fakeLlmMock();
				const { backend, telemetry } = setup({ fallback: llmMock.backend });
				const world = await backend.openWorld(openInput);
				const toolCall = { ...writeCall, ...(nodeType ? { nodeType } : {}) };

				const reply = await world.handleRequest(request, toolCall);

				expect(reply).toEqual({
					outcome: 'served',
					source: 'made_up',
					fallbackReason: reason,
					status: 200,
					body: { made: 'up' },
				});
				expect(llmMock.world.handleRequest).toHaveBeenCalledWith(request, toolCall);
				expect(telemetry.track).toHaveBeenCalledTimes(1);
				expect(telemetry.track).toHaveBeenCalledWith(
					TELEMETRY_EVENT.AGENTS.AGENT_TEST_REQUEST_SIMULATED,
					{
						agent_id: 'agent-1',
						user_id: 'user-1',
						served_by: 'llm_mock',
						fallback_reason: reason,
						...(vendor ? { vendor } : {}),
						...(nodeType ? { node_type: nodeType } : {}),
						protocol: request.protocol,
					},
				);
			},
		);

		it('opens one LLM mock world for a test chat, from the same agent and first message', async () => {
			const llmMock = fakeLlmMock();
			const { backend } = setup({ fallback: llmMock.backend });
			const world = await backend.openWorld(openInput);

			await world.handleRequest(get('/api/unknown.method'), call);
			await world.handleRequest(get('/v1/charges', 'api.stripe.com'), call);

			expect(llmMock.backend.openWorld).toHaveBeenCalledTimes(1);
			expect(llmMock.backend.openWorld).toHaveBeenCalledWith(openInput);
		});

		it('does not open the LLM mock world while the Gym serves every call', async () => {
			const llmMock = fakeLlmMock();
			const { backend, telemetry } = setup({ fallback: llmMock.backend });
			const world = await backend.openWorld(openInput);

			const reply = await world.handleRequest(post('Deploy done'), {
				...writeCall,
				nodeType: 'n8n-nodes-base.slackTool',
			});

			expect(reply).toMatchObject({ outcome: 'served', source: 'world_state' });
			expect(fallbackOf(reply)).toBeUndefined();
			expect(llmMock.backend.openWorld).not.toHaveBeenCalled();
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.AGENT_TEST_REQUEST_SIMULATED,
				{
					agent_id: 'agent-1',
					user_id: 'user-1',
					served_by: 'gym',
					vendor: 'slack',
					node_type: 'n8n-nodes-base.slackTool',
					protocol: 'http',
				},
			);
		});

		it.each([
			['a full tenant', get('/api/full'), 'unavailable'],
			['a failing engine', get('/api/broken'), 'unavailable'],
			['a route of the Gym itself', get('/_gym/v1/tenants'), 'unsupported'],
			[
				'a URL that does not parse',
				{ protocol: 'http', method: 'GET', url: 'nope' },
				'unsupported',
			],
		] as Array<[string, OutboundRequest, string]>)(
			'still blocks %s, because the Gym has the call',
			async (_name, request, outcome) => {
				const llmMock = fakeLlmMock();
				const { backend } = setup({ fallback: llmMock.backend });
				const world = await backend.openWorld(openInput);

				const reply = await world.handleRequest(request, call);

				expect(reply.outcome).toBe(outcome);
				expect(llmMock.world.handleRequest).not.toHaveBeenCalled();
			},
		);

		it('blocks the call when the LLM mock world does not open, and tries again later', async () => {
			const llmMock = fakeLlmMock();
			llmMock.backend.openWorld.mockRejectedValueOnce(new Error('no model credential'));
			const { backend } = setup({ fallback: llmMock.backend });
			const world = await backend.openWorld(openInput);

			const first = await world.handleRequest(get('/api/unknown.method'), call);
			const second = await world.handleRequest(get('/api/unknown.method'), call);

			expect(first).toEqual({ outcome: 'unavailable', detail: 'The LLM mock could not start.' });
			expect(second).toMatchObject({ outcome: 'served', fallbackReason: 'gym_unsupported_tool' });
			expect(llmMock.backend.openWorld).toHaveBeenCalledTimes(2);
		});

		it('passes on a reply that the LLM mock could not make up, without a fallback reason', async () => {
			const llmMock = fakeLlmMock();
			llmMock.world.handleRequest.mockResolvedValue({ outcome: 'unavailable', detail: 'busy' });
			const { backend, telemetry } = setup({ fallback: llmMock.backend });
			const world = await backend.openWorld(openInput);

			const reply = await world.handleRequest(get('/api/unknown.method'), call);

			expect(reply).toEqual({ outcome: 'unavailable', detail: 'busy' });
			expect(telemetry.track).not.toHaveBeenCalled();
		});

		it('closes the LLM mock world with the tenant', async () => {
			const llmMock = fakeLlmMock();
			const { backend, tenants } = setup({ fallback: llmMock.backend });
			const world = await backend.openWorld(openInput);
			await world.handleRequest(get('/api/unknown.method'), call);

			await backend.closeWorld(world.worldId);

			expect(tenants[0].closed).toBe(true);
			await vi.waitFor(() =>
				expect(llmMock.backend.closeWorld).toHaveBeenCalledWith('llm-mock-world-1'),
			);
		});

		it('logs the first fallback of each reason in a test chat at info level, and repeats at debug level', async () => {
			const llmMock = fakeLlmMock();
			const { backend, logger } = setup({ fallback: llmMock.backend });
			const world = await backend.openWorld(openInput);

			await world.handleRequest(get('/api/unknown.method'), call);
			await world.handleRequest(get('/api/unknown.method'), call);
			await world.handleRequest(get('/v1/charges', 'api.stripe.com'), call);

			expect(logger.info).toHaveBeenCalledTimes(2);
			expect(logger.info).toHaveBeenCalledWith(
				'The LLM mock made up the reply of a test chat call',
				expect.objectContaining({ testChatId: 'chat-1', reason: 'gym_unsupported_tool' }),
			);
			expect(logger.info).toHaveBeenCalledWith(
				'The LLM mock made up the reply of a test chat call',
				expect.objectContaining({ testChatId: 'chat-1', reason: 'gym_unknown_host' }),
			);
			expect(logger.debug).toHaveBeenCalledTimes(1);
			expect(logger.debug).toHaveBeenCalledWith(
				'The LLM mock made up the reply of a test chat call',
				expect.objectContaining({ reason: 'gym_unsupported_tool' }),
			);

			// Another test chat logs its first fallback at info level again.
			const other = await backend.openWorld({ ...openInput, testChatId: 'chat-2' });
			await other.handleRequest(get('/api/unknown.method'), call);

			expect(logger.info).toHaveBeenCalledTimes(3);
			expect(logger.info).toHaveBeenLastCalledWith(
				'The LLM mock made up the reply of a test chat call',
				expect.objectContaining({ testChatId: 'chat-2', reason: 'gym_unsupported_tool' }),
			);
		});

		it('reports gym as the active backend', async () => {
			const { backend } = setup({ fallback: fakeLlmMock().backend });

			await expect(backend.activeBackend()).resolves.toBe('gym');
		});
	});

	describe('with the LLM mock as the fallback, when the Gym does not load', () => {
		it('lets the LLM mock describe every tool', async () => {
			const llmMock = fakeLlmMock();
			const { backend } = setup({ loads: false, fallback: llmMock.backend });

			const capabilities = await backend.describeTools(agent);

			expect(capabilities.every((tool) => tool.testability === 'simulated')).toBe(true);
			expect(llmMock.backend.describeTools).toHaveBeenCalledWith(agent);
		});

		it('opens an LLM mock world in place of a tenant and labels each reply gym_not_loaded', async () => {
			const llmMock = fakeLlmMock();
			const { backend, gym, telemetry } = setup({ loads: false, fallback: llmMock.backend });

			const world = await backend.openWorld(openInput);
			const reply = await world.handleRequest(post('Deploy done'), {
				...writeCall,
				nodeType: 'n8n-nodes-base.slackTool',
			});

			expect(gym.openTenant).not.toHaveBeenCalled();
			expect(world.worldId).toBe('llm-mock-world-1');
			expect(reply).toMatchObject({
				outcome: 'served',
				source: 'made_up',
				fallbackReason: 'gym_not_loaded',
			});
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.AGENT_TEST_REQUEST_SIMULATED,
				expect.objectContaining({ served_by: 'llm_mock', fallback_reason: 'gym_not_loaded' }),
			);

			await backend.closeWorld(world.worldId);
			expect(llmMock.backend.closeWorld).toHaveBeenCalledWith('llm-mock-world-1');
		});

		it('does not load the Gym until a test chat needs it', async () => {
			const llmMock = fakeLlmMock();
			const { backend, gym } = setup({ loads: false, fallback: llmMock.backend });

			expect(gym.ready).not.toHaveBeenCalled();

			await backend.openWorld(openInput);

			expect(gym.ready).toHaveBeenCalledTimes(1);
		});

		it('logs gym_not_loaded once at info level for a test chat, and each repeat at debug level', async () => {
			const llmMock = fakeLlmMock();
			const { backend, logger } = setup({ loads: false, fallback: llmMock.backend });
			const world = await backend.openWorld(openInput);

			await world.handleRequest(post('one'), call);
			await world.handleRequest(post('two'), call);
			await world.handleRequest(post('three'), call);

			expect(logger.info).toHaveBeenCalledTimes(1);
			expect(logger.info).toHaveBeenCalledWith(
				'The LLM mock made up the reply of a test chat call',
				expect.objectContaining({ testChatId: 'chat-1', reason: 'gym_not_loaded' }),
			);
			expect(logger.debug).toHaveBeenCalledTimes(2);
		});

		it('also uses the LLM mock before a module binds the Gym', async () => {
			const llmMock = fakeLlmMock();
			const { backend } = setup({ bound: false, fallback: llmMock.backend });

			const world = await backend.openWorld(openInput);

			expect(world.worldId).toBe('llm-mock-world-1');
		});

		it('reports llm-mock as the active backend', async () => {
			const { backend } = setup({ loads: false, fallback: fakeLlmMock().backend });

			await expect(backend.activeBackend()).resolves.toBe('llm-mock');
		});

		it('reports none as the active backend when the instance has no LLM mock', async () => {
			const { backend } = setup({ loads: false });

			await expect(backend.activeBackend()).resolves.toBe('none');
		});
	});

	describe('credential values of a world', () => {
		it.each(['slackApi', 'slackOAuth2Api'])(
			'gives %s the secret the tenant signs Slack events with',
			async (credentialType) => {
				const { backend } = setup();
				const world = await backend.openWorld(openInput);

				await expect(world.credentialValues?.(credentialType)).resolves.toEqual({
					signatureSecret: `signing-secret-of-${world.worldId}`,
				});
			},
		);

		it('gives no value to a credential type without a signing secret', async () => {
			const { backend } = setup();
			const world = await backend.openWorld(openInput);

			await expect(world.credentialValues?.('githubApi')).resolves.toBeUndefined();
		});

		it('gives no value after the world closes', async () => {
			const { backend } = setup();
			const world = await backend.openWorld(openInput);
			await backend.closeWorld(world.worldId);

			await expect(world.credentialValues?.('slackApi')).resolves.toBeUndefined();
		});

		it('gives no value when the world closes while the tenant looks up the secret', async () => {
			const { backend, tenants } = setup();
			const world = await backend.openWorld(openInput);
			let answer: (secret: string) => void = () => {};
			vi.spyOn(tenants[0], 'signingSecret').mockReturnValue(
				new Promise((resolve) => {
					answer = resolve;
				}),
			);

			const values = world.credentialValues?.('slackApi');
			await backend.closeWorld(world.worldId);
			answer('secret-of-a-closed-world');

			await expect(values).resolves.toBeUndefined();
		});

		it('gives no value when the tenant fails', async () => {
			const { backend, tenants } = setup();
			const world = await backend.openWorld(openInput);
			vi.spyOn(tenants[0], 'signingSecret').mockRejectedValue(new Error('engine crashed'));

			await expect(world.credentialValues?.('slackApi')).resolves.toBeUndefined();
		});

		it('stops waiting at the deadline when the tenant never answers', async () => {
			vi.useFakeTimers();
			try {
				const { backend, tenants } = setup();
				const world = await backend.openWorld(openInput);
				vi.spyOn(tenants[0], 'signingSecret').mockReturnValue(new Promise(() => {}));

				const values = world.credentialValues?.('slackApi');
				await vi.advanceTimersByTimeAsync(GYM_CALL_TIMEOUT_MS);

				await expect(values).resolves.toBeUndefined();
				expect(vi.getTimerCount()).toBe(0);
			} finally {
				vi.useRealTimers();
			}
		});
	});
});
