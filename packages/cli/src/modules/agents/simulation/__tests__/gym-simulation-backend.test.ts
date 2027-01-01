import type { Logger } from '@n8n/backend-common';
import type { TelemetryProxy } from '@n8n/backend-services';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { mock } from 'vitest-mock-extended';

import {
	type AgentSimulationGym,
	AgentSimulationGymProvider,
	type AgentSimulationGymTenant,
	type GymCredentialFields,
	type GymMcpServer,
	type GymRequest,
	type GymResponse,
} from '../gym/agent-simulation-gym';
import {
	GYM_CALL_TIMEOUT_MS,
	GymSimulationBackend,
	LLM_MOCK_CALL_TIMEOUT_MS,
} from '../gym/gym-simulation-backend';
import { SimulationBackendRegistry } from '../simulation-backend-registry';
import {
	AGENT_MODEL_FAILED_DETAIL,
	type OutboundRequest,
	type SimulatedAgent,
	type SimulationBackend,
	type SimulationWorld,
	SimulatorUnavailableError,
} from '../tool-simulation.contracts';
import { simulatorModel } from './simulator-model.fixture';

const SIMULATED = TELEMETRY_EVENT.AGENTS.AGENT_TEST_REQUEST_SIMULATED;

const VENDORS_BY_NODE: Record<string, string> = { 'n8n-nodes-base.slackTool': 'slack' };
const VENDORS_BY_HOST: Record<string, string> = { 'slack.com': 'slack' };
const MCP_SERVERS: Record<string, GymMcpServer> = {
	'mcp.slack.com': { vendor: 'slack', url: 'https://mcp.slack.com/mcp' },
};
const CREDENTIAL_FIELDS: Record<string, GymCredentialFields> = {
	slackApi: { vendor: 'slack', signingSecretField: 'signatureSecret' },
	slackOAuth2Api: { vendor: 'slack', signingSecretField: 'signatureSecret' },
	siteApi: { vendor: 'site', urlFields: { domain: 'https://gym.site.test' } },
	slackSiteApi: {
		vendor: 'slack',
		signingSecretField: 'signatureSecret',
		urlFields: { domain: 'https://gym.slack.test' },
	},
};

/** A tenant that keeps Slack messages, so a later read sees an earlier write. */
function fakeTenant(id: string): AgentSimulationGymTenant & { closed: boolean } {
	const messages: string[] = [];
	return {
		id,
		closed: false,
		async handle(vendor: string, request: GymRequest): Promise<GymResponse | undefined> {
			if (vendor !== 'slack') return undefined;
			const { host, pathname: path } = new URL(request.url);
			if (host === 'mcp.slack.com' && path === '/mcp') {
				const call = request.body as { method: string; params?: { arguments?: { text?: string } } };
				if (call.method === 'tools/call' && call.params?.arguments?.text) {
					messages.push(call.params.arguments.text);
				}
				return { statusCode: 200, headers: {}, body: { jsonrpc: '2.0', result: { messages } } };
			}
			if (path === '/api/chat.postMessage') {
				messages.push((request.body as { text: string }).text);
				return { statusCode: 200, headers: { 'set-cookie': ['a=1', 'b=2'] }, body: { ok: true } };
			}
			if (path === '/api/conversations.history') {
				return { statusCode: 200, headers: {}, body: { messages } };
			}
			if (path === '/api/full') return { statusCode: 507, headers: {}, body: {} };
			if (path === '/api/too-large') return { statusCode: 413, headers: {}, body: {} };
			if (path === '/api/broken') throw new Error('engine crashed');
			if (path === '/api/signed-elsewhere') return { statusCode: 401, headers: {}, body: {} };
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

/** The LLM mock: it makes up a reply for any request. */
function llmMock() {
	const world: SimulationWorld = {
		worldId: 'mock-world-1',
		backend: 'llm-mock',
		handleRequest: vi.fn(async () => ({
			outcome: 'served' as const,
			source: 'made_up' as const,
			status: 200,
			body: { ok: true, invented: true },
		})),
		credentialValues: vi.fn(async () => ({ signatureSecret: 'mock-secret' })),
	};
	const backend = mock<SimulationBackend>({ id: 'llm-mock' });
	backend.openWorld.mockResolvedValue(world);
	backend.describeTools.mockImplementation(async ({ tools }) =>
		tools.map((tool) => ({ toolName: tool.toolName, kind: tool.kind, testability: 'simulated' })),
	);
	return { backend, world };
}

/** A reply of the LLM mock, labeled with the reason the Gym did not answer. */
const madeUp = (fallbackReason: string) => ({
	outcome: 'served',
	source: 'made_up',
	fallbackReason,
	status: 200,
	body: { ok: true, invented: true },
});

function setup({
	bound = true,
	loads = true,
	fallback,
}: { bound?: boolean; loads?: boolean; fallback?: SimulationBackend } = {}) {
	const tenants: ReturnType<typeof fakeTenant>[] = [];
	const gym: AgentSimulationGym = {
		ready: vi.fn(async () => {
			if (!loads) throw new Error('Cannot find module @n8n/ai-gym-ts');
		}),
		vendorForNodeType: vi.fn(async (nodeType: string) => VENDORS_BY_NODE[nodeType]),
		vendorForHost: vi.fn(async (host: string) => VENDORS_BY_HOST[host]),
		mcpServerForHost: vi.fn(async (host: string) => MCP_SERVERS[host]),
		credentialFields: vi.fn(async (credentialType: string) => CREDENTIAL_FIELDS[credentialType]),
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
	if (fallback) registry.register(fallback);
	const telemetry = mock<TelemetryProxy>();
	return {
		backend: new GymSimulationBackend(provider, logger, registry, telemetry),
		gym,
		tenants,
		logger,
		telemetry,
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
		{ toolName: 'slack_mcp', kind: 'mcp', origin: 'https://mcp.slack.com' },
		{ toolName: 'linear', kind: 'mcp', origin: 'https://mcp.linear.app' },
		{ toolName: 'no_host', kind: 'mcp' },
		{ toolName: 'web_search', kind: 'web_search' },
	],
};

const openInput = {
	ownerId: 'user-1',
	testChatId: 'chat-1',
	agent,
	firstMessage: 'hi',
	model: simulatorModel(),
};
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

/** A request to the MCP server `linear`, with its JSON-RPC message as the test chat sends it. */
const mcp = (method: string, message?: Record<string, unknown>): OutboundRequest => ({
	protocol: 'mcp',
	server: 'linear',
	method,
	headers: { 'content-type': 'application/json' },
	...(message ? { body: { jsonrpc: '2.0', ...message } } : {}),
});

/** What the MCP client sends to list the tools of a server, before the agent calls a tool. */
const mcpToolListing = [
	mcp('POST', { id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18' } }),
	mcp('POST', { method: 'notifications/initialized' }),
	mcp('GET'),
	mcp('POST', { id: 1, method: 'tools/list', params: {} }),
];

const mcpToolCall = mcp('POST', {
	id: 2,
	method: 'tools/call',
	params: { name: 'create_issue', arguments: { title: 'Bug' } },
});

/** The session sends the tool listing outside of a tool call. */
const noToolCall = { toolName: 'unknown' };
const mcpCall = { toolCallId: 'tc-1', toolName: 'linear_create_issue' };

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
			{ toolName: 'slack_mcp', kind: 'mcp', testability: 'simulated' },
			{
				toolName: 'linear',
				kind: 'mcp',
				testability: 'blocked',
				reason: 'unsupported_by_simulator',
				detail: 'The test world does not have an MCP server for mcp.linear.app yet.',
			},
			{
				toolName: 'no_host',
				kind: 'mcp',
				testability: 'blocked',
				reason: 'unsupported_by_simulator',
				detail: 'The test world cannot find the host of this MCP server.',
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

	describe('an MCP server', () => {
		const mcp = (method: string, args?: object): OutboundRequest => ({
			protocol: 'mcp',
			server: 'slack_mcp',
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: { jsonrpc: '2.0', id: 1, method, params: args ? { arguments: args } : {} },
		});

		it('goes to the MCP server of its host in the Gym, never to its own URL', async () => {
			const { backend, gym, tenants } = setup();
			const world = await backend.openWorld(openInput);
			const handle = vi.spyOn(tenants[0], 'handle');

			const reply = await world.handleRequest(mcp('tools/list'), { toolName: 'slack_mcp' });

			expect(gym.mcpServerForHost).toHaveBeenCalledWith('mcp.slack.com', undefined);
			expect(handle).toHaveBeenCalledWith(
				'slack',
				expect.objectContaining({ method: 'POST', url: 'https://mcp.slack.com/mcp' }),
				expect.anything(),
			);
			expect(reply).toMatchObject({
				outcome: 'served',
				source: 'world_state',
				evidence: ['world_read'],
			});
		});

		it('shares the tenant with the node tools, so a node reads an MCP write', async () => {
			const { backend } = setup();
			const world = await backend.openWorld(openInput);

			const written = await world.handleRequest(mcp('tools/call', { text: 'From MCP' }), {
				toolName: 'post_message',
				actionMode: 'write_hold',
			});
			const read = await world.handleRequest(get('/api/conversations.history'), readCall);

			expect(written).toMatchObject({ outcome: 'served', evidence: ['world_write'] });
			expect(read).toMatchObject({ outcome: 'served', body: { messages: ['From MCP'] } });
		});

		it('names the host of a server that the Gym does not have, and never asks a tenant', async () => {
			const { backend, tenants } = setup();
			const world = await backend.openWorld(openInput);
			const handle = vi.spyOn(tenants[0], 'handle');

			const reply = await world.handleRequest(
				{ protocol: 'mcp', server: 'linear', method: 'POST' },
				{ toolName: 'linear' },
			);

			expect(reply).toEqual({
				outcome: 'unsupported',
				detail: 'The test world does not have an MCP server for mcp.linear.app yet.',
			});
			expect(handle).not.toHaveBeenCalled();
		});

		it('limits the MCP servers to the providers of the chat', async () => {
			const { backend, gym } = setup();
			const world = await backend.openWorld({ ...openInput, providers: ['linear'] });

			await backend.describeTools(agent, { providers: ['linear'] });
			await world.handleRequest(mcp('tools/list'), { toolName: 'slack_mcp' });

			expect(vi.mocked(gym.mcpServerForHost).mock.calls).toEqual([
				['mcp.slack.com', ['linear']],
				['mcp.linear.app', ['linear']],
				['mcp.slack.com', ['linear']],
			]);
		});

		it('opens a new world when the MCP connections of the draft change', () => {
			const { backend } = setup();

			expect(backend.worldDependsOnDraftConnections).toBe(true);
		});
	});

	it('tells the Gym which node sends the request, so the Gym can select the vendor', async () => {
		const { backend, gym } = setup();
		const world = await backend.openWorld(openInput);

		await world.handleRequest(post('from the Slack node'), {
			...call,
			nodeType: 'n8n-nodes-base.slack',
		});

		expect(gym.vendorForHost).toHaveBeenCalledWith('slack.com', 'n8n-nodes-base.slack', undefined);
	});

	it('limits the Gym to the providers of the chat', async () => {
		const { backend, gym } = setup();
		const world = await backend.openWorld({ ...openInput, providers: ['slack'] });

		await backend.describeTools(agent, { providers: ['slack'] });
		await world.handleRequest(post('only Slack'), call);

		expect(gym.vendorForNodeType).toHaveBeenCalledWith('n8n-nodes-base.slackTool', ['slack']);
		expect(gym.vendorForHost).toHaveBeenCalledWith('slack.com', undefined, ['slack']);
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
		[
			'a request to an MCP server the Gym does not have',
			{ protocol: 'mcp', server: 'linear', method: 'POST' },
			'unsupported',
		],
		[
			'a request to an MCP server the agent does not have',
			{ protocol: 'mcp', server: 'unknown', method: 'POST' },
			'unsupported',
		],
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
		'blocks %s and never falls back',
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
		it('reports every tool as blocked because the simulator is unavailable', async () => {
			const { backend } = setup({ loads: false });

			const capabilities = await backend.describeTools(agent);

			expect(capabilities).toHaveLength(agent.tools.length);
			for (const capability of capabilities) {
				expect(capability).toEqual(
					expect.objectContaining({
						testability: 'blocked',
						reason: 'simulator_unavailable',
						detail: 'The test world did not load on this instance.',
					}),
				);
			}
		});

		it('fails to open a world with a message the test chat can show', async () => {
			const { backend, gym } = setup({ loads: false });

			const opening = backend.openWorld(openInput);

			await expect(opening).rejects.toThrow(SimulatorUnavailableError);
			await expect(opening).rejects.toThrow('The test world did not load on this instance.');
			expect(gym.openTenant).not.toHaveBeenCalled();
		});

		it('says that its worlds keep no state without an LLM mock that saves', async () => {
			await expect(setup({ loads: false }).backend.worldsKeepState()).resolves.toBe(false);
			await expect(setup({ bound: false }).backend.worldsKeepState()).resolves.toBe(false);
			await expect(setup().backend.worldsKeepState()).resolves.toBe(true);
		});

		it('says that its worlds keep the scenario of an LLM mock that can save its worlds', async () => {
			const { backend: saves } = llmMock();
			const cannotSave: SimulationBackend = {
				id: 'llm-mock',
				describeTools: vi.fn(async () => []),
				openWorld: vi.fn(),
			};

			await expect(
				setup({ loads: false, fallback: saves }).backend.worldsKeepState(),
			).resolves.toBe(true);
			await expect(
				setup({ bound: false, fallback: saves }).backend.worldsKeepState(),
			).resolves.toBe(true);
			await expect(
				setup({ loads: false, fallback: cannotSave }).backend.worldsKeepState(),
			).resolves.toBe(false);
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

		it('gives the fields that build the URL the values that the provider declares', async () => {
			const { backend, tenants } = setup();
			const world = await backend.openWorld(openInput);
			const signingSecret = vi.spyOn(tenants[0], 'signingSecret');

			await expect(world.credentialValues?.('siteApi')).resolves.toEqual({
				domain: 'https://gym.site.test',
			});
			expect(signingSecret).not.toHaveBeenCalled();
		});

		it('asks the Gym only about the providers of the test chat', async () => {
			const { backend, gym } = setup();
			const world = await backend.openWorld({ ...openInput, providers: ['slack'] });

			await world.credentialValues?.('slackApi');

			expect(gym.credentialFields).toHaveBeenCalledWith('slackApi', ['slack']);
		});

		it('asks the tenant for no secret after the world closes', async () => {
			const { backend, tenants } = setup();
			const world = await backend.openWorld(openInput);
			const signingSecret = vi.spyOn(tenants[0], 'signingSecret');
			await backend.closeWorld(world.worldId);

			await expect(world.credentialValues?.('slackApi')).resolves.toBeUndefined();
			expect(signingSecret).not.toHaveBeenCalled();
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

		it('keeps the URL fields when the secret lookup fails', async () => {
			const { backend, tenants } = setup();
			const world = await backend.openWorld(openInput);
			vi.spyOn(tenants[0], 'signingSecret').mockRejectedValue(new Error('engine crashed'));

			await expect(world.credentialValues?.('slackSiteApi')).resolves.toEqual({
				domain: 'https://gym.slack.test',
			});
		});

		it('gives the URL fields and the secret of a credential type that declares both', async () => {
			const { backend } = setup();
			const world = await backend.openWorld(openInput);

			await expect(world.credentialValues?.('slackSiteApi')).resolves.toEqual({
				domain: 'https://gym.slack.test',
				signatureSecret: `signing-secret-of-${world.worldId}`,
			});
		});

		it('asks the tenant for no secret when the run already stopped', async () => {
			const { backend, tenants } = setup();
			const world = await backend.openWorld(openInput);
			const signingSecret = vi.spyOn(tenants[0], 'signingSecret');
			const run = new AbortController();
			run.abort();

			await expect(
				world.credentialValues?.('slackApi', { signal: run.signal }),
			).resolves.toBeUndefined();
			expect(signingSecret).not.toHaveBeenCalled();
		});

		it('stops waiting for the secret when the run stops', async () => {
			vi.useFakeTimers();
			try {
				const { backend, tenants } = setup();
				const world = await backend.openWorld(openInput);
				vi.spyOn(tenants[0], 'signingSecret').mockReturnValue(new Promise(() => {}));
				const run = new AbortController();
				let settled = false;

				const values = world.credentialValues?.('slackApi', { signal: run.signal });
				void values?.finally(() => {
					settled = true;
				});
				run.abort();
				await vi.advanceTimersByTimeAsync(0);

				expect(settled).toBe(true);
				await expect(values).resolves.toBeUndefined();
				expect(vi.getTimerCount()).toBe(0);
			} finally {
				vi.useRealTimers();
			}
		});

		it('asks the tenant for no secret when the world closes during the field lookup', async () => {
			const { backend, gym, tenants } = setup();
			const world = await backend.openWorld(openInput);
			const signingSecret = vi.spyOn(tenants[0], 'signingSecret');
			let answer: (fields: GymCredentialFields) => void = () => {};
			vi.mocked(gym.credentialFields).mockReturnValue(
				new Promise((resolve) => {
					answer = resolve;
				}),
			);

			const values = world.credentialValues?.('slackApi');
			await backend.closeWorld(world.worldId);
			answer({ vendor: 'slack', signingSecretField: 'signatureSecret' });

			await expect(values).resolves.toBeUndefined();
			expect(signingSecret).not.toHaveBeenCalled();
		});

		it('waits one deadline for the whole lookup, not one for each step', async () => {
			vi.useFakeTimers();
			try {
				const { backend, gym, tenants } = setup();
				const world = await backend.openWorld(openInput);
				vi.mocked(gym.credentialFields).mockImplementation(
					async () =>
						await new Promise((resolve) =>
							setTimeout(
								() => resolve({ vendor: 'slack', signingSecretField: 'signatureSecret' }),
								GYM_CALL_TIMEOUT_MS - 1_000,
							),
						),
				);
				vi.spyOn(tenants[0], 'signingSecret').mockReturnValue(new Promise(() => {}));
				let settled = false;

				const values = world.credentialValues?.('slackApi');
				void values?.finally(() => {
					settled = true;
				});
				await vi.advanceTimersByTimeAsync(GYM_CALL_TIMEOUT_MS);

				expect(settled).toBe(true);
				await expect(values).resolves.toBeUndefined();
			} finally {
				vi.useRealTimers();
			}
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

	describe('when the Gym cannot serve a call and the LLM mock can', () => {
		it('lets the LLM mock describe the tools that the Gym does not have', async () => {
			const fallback = llmMock();
			const { backend } = setup({ fallback: fallback.backend });

			const capabilities = await backend.describeTools(agent, { providers: ['slack'] });

			expect(capabilities.every((tool) => tool.testability === 'simulated')).toBe(true);
			expect(fallback.backend.describeTools).toHaveBeenCalledWith(
				expect.objectContaining({
					tools: [
						expect.objectContaining({ toolName: 'Send Email' }),
						expect.objectContaining({ toolName: 'linear' }),
						expect.objectContaining({ toolName: 'no_host' }),
						expect.objectContaining({ toolName: 'web_search' }),
					],
				}),
				{ providers: ['slack'] },
			);
		});

		it('keeps the description of the Gym when the LLM mock fails to describe the tools', async () => {
			const fallback = llmMock();
			fallback.backend.describeTools.mockRejectedValue(new Error('no model'));
			const { backend } = setup({ fallback: fallback.backend });

			const capabilities = await backend.describeTools(agent);

			expect(capabilities[1]).toMatchObject({
				toolName: 'Send Email',
				testability: 'blocked',
				reason: 'unsupported_by_simulator',
			});
		});

		it.each([
			{
				name: 'a host that the Gym does not have',
				request: get('/v1/items', 'api.example.com'),
				toolCall: { toolName: 'Call API', nodeType: 'n8n-nodes-base.httpRequestTool' },
				reason: 'gym_unknown_host',
				vendor: undefined,
			},
			{
				name: 'a node that the Gym does not have',
				request: get('/v3/mail/send', 'api.sendgrid.com'),
				toolCall: { toolName: 'Send Email', nodeType: 'n8n-nodes-base.emailSendTool' },
				reason: 'gym_unsupported_tool',
				vendor: undefined,
			},
			{
				name: 'a route that the Gym does not support',
				request: get('/api/admin.users.list'),
				toolCall: { toolName: 'Send Slack', nodeType: 'n8n-nodes-base.slackTool' },
				reason: 'gym_unsupported_tool',
				vendor: 'slack',
			},
			{
				name: 'a sign-in that the Gym does not accept',
				request: get('/api/signed-elsewhere'),
				toolCall: { toolName: 'Send Slack', nodeType: 'n8n-nodes-base.slackTool' },
				reason: 'gym_auth_unsupported',
				vendor: 'slack',
			},
		])('lets the LLM mock answer $name', async ({ request, toolCall, reason, vendor }) => {
			const fallback = llmMock();
			const { backend, telemetry } = setup({ fallback: fallback.backend });
			const world = await backend.openWorld(openInput);

			const reply = await world.handleRequest(request, toolCall);

			expect(reply).toEqual(madeUp(reason));
			expect(fallback.backend.openWorld).toHaveBeenCalledWith({
				...openInput,
				signal: expect.any(AbortSignal),
			});
			expect(fallback.world.handleRequest).toHaveBeenCalledWith(request, {
				...toolCall,
				signal: expect.any(AbortSignal),
			});
			expect(telemetry.track).toHaveBeenCalledWith(SIMULATED, {
				agent_id: 'agent-1',
				thread_id: 'chat-1',
				user_id: 'user-1',
				...(vendor ? { vendor } : {}),
				node_type: toolCall.nodeType,
				protocol: 'http',
				served_by: 'llm-mock',
				fallback_reason: reason,
			});
		});

		it.each([mcpToolCall, { protocol: 'web_search', args: { query: 'n8n' } }] as const)(
			'lets the LLM mock answer a $protocol request',
			async (request) => {
				const fallback = llmMock();
				const { backend, telemetry } = setup({ fallback: fallback.backend });
				const world = await backend.openWorld(openInput);

				await expect(world.handleRequest(request, { toolName: 'tool' })).resolves.toEqual(
					madeUp('gym_unsupported_tool'),
				);
				expect(telemetry.track).toHaveBeenCalledWith(SIMULATED, {
					agent_id: 'agent-1',
					thread_id: 'chat-1',
					user_id: 'user-1',
					protocol: request.protocol,
					served_by: 'llm-mock',
					fallback_reason: 'gym_unsupported_tool',
				});
			},
		);

		it('records an MCP tool call, but not the tool listing that comes before it', async () => {
			const fallback = llmMock();
			const { backend, telemetry } = setup({ fallback: fallback.backend });
			const world = await backend.openWorld(openInput);

			for (const request of mcpToolListing) {
				await expect(world.handleRequest(request, noToolCall)).resolves.toEqual(
					madeUp('gym_unsupported_tool'),
				);
			}
			expect(telemetry.track).not.toHaveBeenCalled();

			await world.handleRequest(mcpToolCall, mcpCall);

			expect(telemetry.track).toHaveBeenCalledTimes(1);
			expect(telemetry.track).toHaveBeenCalledWith(SIMULATED, {
				agent_id: 'agent-1',
				thread_id: 'chat-1',
				user_id: 'user-1',
				protocol: 'mcp',
				served_by: 'llm-mock',
				fallback_reason: 'gym_unsupported_tool',
			});
		});

		it('records a reply of the Gym as served by the Gym, with no fallback reason', async () => {
			const fallback = llmMock();
			const { backend, telemetry } = setup({ fallback: fallback.backend });
			const world = await backend.openWorld(openInput);

			await world.handleRequest(post('hi'), { ...writeCall, nodeType: 'n8n-nodes-base.slackTool' });

			expect(fallback.backend.openWorld).not.toHaveBeenCalled();
			expect(telemetry.track).toHaveBeenCalledWith(SIMULATED, {
				agent_id: 'agent-1',
				thread_id: 'chat-1',
				user_id: 'user-1',
				vendor: 'slack',
				node_type: 'n8n-nodes-base.slackTool',
				protocol: 'http',
				served_by: 'gym',
			});
		});

		it('serves the reply when telemetry throws', async () => {
			const { backend, telemetry } = setup();
			telemetry.track.mockImplementation(() => {
				throw new Error('telemetry down');
			});
			const world = await backend.openWorld(openInput);

			await expect(world.handleRequest(post('hi'), writeCall)).resolves.toMatchObject({
				outcome: 'served',
				source: 'world_state',
			});
		});

		it('logs each fallback reason one time for each test chat, and records each call', async () => {
			const fallback = llmMock();
			const { backend, logger, telemetry } = setup({ fallback: fallback.backend });
			const first = await backend.openWorld(openInput);
			const second = await backend.openWorld({ ...openInput, testChatId: 'chat-2' });
			const unknownHost = get('/v1/items', 'api.example.com');

			await first.handleRequest(unknownHost, call);
			await first.handleRequest(unknownHost, call);
			await first.handleRequest(get('/api/admin.users.list'), call);
			await second.handleRequest(unknownHost, call);

			const lines = vi
				.mocked(logger.info)
				.mock.calls.filter(([message]) => message.startsWith('The LLM mock made up'));
			expect(lines.map(([, meta]) => [meta?.testChatId, meta?.reason])).toEqual([
				['chat-1', 'gym_unknown_host'],
				['chat-1', 'gym_unsupported_tool'],
				['chat-2', 'gym_unknown_host'],
			]);
			expect(telemetry.track).toHaveBeenCalledTimes(4);
		});

		it('opens one LLM mock world for each Gym world and closes it with the Gym world', async () => {
			const fallback = llmMock();
			const { backend, tenants } = setup({ fallback: fallback.backend });
			const world = await backend.openWorld(openInput);

			await world.handleRequest(get('/v1/items', 'api.example.com'), call);
			await world.handleRequest(get('/api/admin.users.list'), call);
			await backend.closeWorld(world.worldId);
			await new Promise(setImmediate);

			expect(fallback.backend.openWorld).toHaveBeenCalledTimes(1);
			expect(fallback.backend.closeWorld).toHaveBeenCalledWith('mock-world-1');
			expect(tenants[0].closed).toBe(true);
		});

		it('logs a failed close of the LLM mock world and still closes the Gym world', async () => {
			const fallback = llmMock();
			fallback.backend.closeWorld = vi.fn().mockRejectedValue(new Error('close failed'));
			const { backend, logger, tenants } = setup({ fallback: fallback.backend });
			const world = await backend.openWorld(openInput);
			await world.handleRequest(get('/v1/items', 'api.example.com'), call);

			await expect(backend.closeWorld(world.worldId)).resolves.toBeUndefined();
			await new Promise(setImmediate);

			expect(tenants[0].closed).toBe(true);
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to close the LLM mock world of a test chat',
				{
					error: 'close failed',
				},
			);
		});

		it('reports the call as unavailable when the LLM mock cannot open a world, and tries again', async () => {
			const fallback = llmMock();
			fallback.backend.openWorld.mockRejectedValueOnce(new Error('no model'));
			const { backend } = setup({ fallback: fallback.backend });
			const world = await backend.openWorld(openInput);
			const request = get('/v1/items', 'api.example.com');

			await expect(world.handleRequest(request, call)).resolves.toEqual({
				outcome: 'unavailable',
				detail: 'The LLM mock could not start.',
			});
			await expect(world.handleRequest(request, call)).resolves.toEqual(madeUp('gym_unknown_host'));
		});

		it("tells the user to check the agent's model when the model fails", async () => {
			const fallback = llmMock();
			fallback.backend.openWorld.mockRejectedValueOnce(
				new SimulatorUnavailableError(AGENT_MODEL_FAILED_DETAIL),
			);
			const { backend } = setup({ fallback: fallback.backend });
			const world = await backend.openWorld(openInput);

			await expect(world.handleRequest(get('/v1/items', 'api.example.com'), call)).resolves.toEqual(
				{ outcome: 'unavailable', detail: AGENT_MODEL_FAILED_DETAIL },
			);
		});

		describe('when the LLM mock does not answer in time', () => {
			const timedOut = {
				outcome: 'unavailable',
				detail: AGENT_MODEL_FAILED_DETAIL,
			};

			beforeEach(() => {
				vi.useFakeTimers();
			});

			afterEach(() => {
				vi.useRealTimers();
			});

			it('reports the call as unavailable when the LLM mock world never opens', async () => {
				const fallback = llmMock();
				fallback.backend.openWorld.mockReturnValue(new Promise(() => {}));
				const { backend, logger, telemetry } = setup({ fallback: fallback.backend });
				const world = await backend.openWorld(openInput);

				const reply = world.handleRequest(get('/v1/items', 'api.example.com'), call);
				await vi.advanceTimersByTimeAsync(LLM_MOCK_CALL_TIMEOUT_MS);

				await expect(reply).resolves.toEqual(timedOut);
				expect(logger.warn).toHaveBeenCalledWith(
					'The LLM mock did not answer a test chat call in time',
					expect.objectContaining({ reason: 'gym_unknown_host' }),
				);
				expect(telemetry.track).not.toHaveBeenCalled();
				expect(vi.getTimerCount()).toBe(0);
				// The user does not pay for a world that no call waits for.
				expect(fallback.backend.openWorld.mock.calls[0][0].signal?.aborted).toBe(true);
			});

			it('gives the reply its own time after a world that opens late', async () => {
				const fallback = llmMock();
				const { world: mockWorld } = fallback;
				const reply = await mockWorld.handleRequest(get('/v1/items', 'api.example.com'), call);
				const after = async <T>(ms: number, value: T) =>
					await new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));
				fallback.backend.openWorld.mockReturnValue(after(60_000, mockWorld));
				vi.mocked(mockWorld.handleRequest).mockImplementation(
					async () => await after(100_000, reply),
				);
				const { backend } = setup({ fallback: fallback.backend });
				const world = await backend.openWorld(openInput);

				const answer = world.handleRequest(get('/v1/items', 'api.example.com'), call);
				await vi.advanceTimersByTimeAsync(160_000);

				await expect(answer).resolves.toEqual(madeUp('gym_unknown_host'));
				expect(vi.getTimerCount()).toBe(0);
			});

			it('reports the call as unavailable and stops the LLM mock when its reply never comes', async () => {
				const fallback = llmMock();
				vi.mocked(fallback.world.handleRequest).mockReturnValue(new Promise(() => {}));
				const { backend, telemetry } = setup({ fallback: fallback.backend });
				const world = await backend.openWorld(openInput);

				const reply = world.handleRequest(get('/v1/items', 'api.example.com'), call);
				await vi.advanceTimersByTimeAsync(LLM_MOCK_CALL_TIMEOUT_MS);

				await expect(reply).resolves.toEqual(timedOut);
				// The LLM mock gets an aborted signal, so it can stop its model call.
				const mockCall = vi.mocked(fallback.world.handleRequest).mock.calls[0][1];
				expect(mockCall.signal?.aborted).toBe(true);
				expect(telemetry.track).not.toHaveBeenCalled();
			});

			it('serves a reply of the LLM mock that comes before the deadline', async () => {
				const fallback = llmMock();
				const { backend } = setup({ fallback: fallback.backend });
				const world = await backend.openWorld(openInput);

				const reply = world.handleRequest(get('/v1/items', 'api.example.com'), call);
				await vi.advanceTimersByTimeAsync(LLM_MOCK_CALL_TIMEOUT_MS - 1);

				await expect(reply).resolves.toEqual(madeUp('gym_unknown_host'));
				expect(vi.getTimerCount()).toBe(0);
			});
		});

		describe('when parallel calls wait for one LLM mock world', () => {
			const request = get('/v1/items', 'api.example.com');

			/** An LLM mock whose worlds open on demand, and stop with their signal as the real one does. */
			function slowMock() {
				const fallback = llmMock();
				const opens: Array<{ signal?: AbortSignal; finish: () => void }> = [];
				fallback.backend.openWorld.mockImplementation(
					async ({ signal }) =>
						await new Promise((resolve, reject) => {
							signal?.addEventListener('abort', () => reject(new Error('stopped')));
							opens.push({ signal, finish: () => resolve(fallback.world) });
						}),
				);
				return { ...fallback, opens };
			}

			beforeEach(() => {
				vi.useFakeTimers();
			});

			afterEach(() => {
				vi.useRealTimers();
			});

			it.each(['stops', 'times out'])(
				'serves the second call when the first one %s',
				async (end) => {
					const { backend: mockBackend, opens } = slowMock();
					const { backend } = setup({ fallback: mockBackend });
					const world = await backend.openWorld(openInput);
					const run = new AbortController();

					const first = world.handleRequest(request, { ...call, signal: run.signal });
					const firstEnd = first.catch((error: Error) => error.message);
					await vi.advanceTimersByTimeAsync(LLM_MOCK_CALL_TIMEOUT_MS / 2);
					const second = world.handleRequest(request, call);
					await vi.advanceTimersByTimeAsync(0);
					if (end === 'stops') run.abort();
					else await vi.advanceTimersByTimeAsync(LLM_MOCK_CALL_TIMEOUT_MS / 2);

					await expect(firstEnd).resolves.toEqual(
						end === 'stops'
							? 'The test run was stopped.'
							: expect.objectContaining({ outcome: 'unavailable' }),
					);
					expect(opens[0].signal?.aborted).toBe(false);
					opens[0].finish();
					await expect(second).resolves.toEqual(madeUp('gym_unknown_host'));
					expect(opens).toHaveLength(1);
					expect(vi.getTimerCount()).toBe(0);
				},
			);

			it('stops the setup when the last call stops, and a later call starts it again', async () => {
				const { backend: mockBackend, opens } = slowMock();
				const { backend } = setup({ fallback: mockBackend });
				const world = await backend.openWorld(openInput);
				const runs = [new AbortController(), new AbortController()];
				const calls = runs.map(
					async ({ signal }) => await world.handleRequest(request, { ...call, signal }),
				);
				const ends = Promise.allSettled(calls);
				await vi.advanceTimersByTimeAsync(0);

				runs[0].abort();
				expect(opens[0].signal?.aborted).toBe(false);
				runs[1].abort();
				expect(opens[0].signal?.aborted).toBe(true);
				const later = world.handleRequest(request, call);
				await ends;
				await vi.advanceTimersByTimeAsync(0);

				expect(opens).toHaveLength(2);
				opens[1].finish();
				await expect(later).resolves.toEqual(madeUp('gym_unknown_host'));
			});

			it('closes a world that opens after the last call stopped', async () => {
				const fallback = llmMock();
				let open!: (world: SimulationWorld) => void;
				fallback.backend.openWorld.mockReturnValue(new Promise((resolve) => (open = resolve)));
				const { backend } = setup({ fallback: fallback.backend });
				const world = await backend.openWorld(openInput);
				const run = new AbortController();
				const stopped = world.handleRequest(request, { ...call, signal: run.signal });
				const end = expect(stopped).rejects.toThrow('stopped');
				await vi.advanceTimersByTimeAsync(0);

				run.abort();
				await end;
				open(fallback.world);
				await vi.advanceTimersByTimeAsync(0);

				expect(fallback.backend.closeWorld).toHaveBeenCalledWith('mock-world-1');
			});
		});

		it('adds no listener that stays while many calls wait for the LLM mock world', async () => {
			const fallback = llmMock();
			let open!: (world: SimulationWorld) => void;
			fallback.backend.openWorld.mockReturnValue(
				new Promise<SimulationWorld>((resolve) => (open = resolve)),
			);
			const { backend } = setup({ fallback: fallback.backend });
			const world = await backend.openWorld(openInput);
			// The listeners that each abort signal holds at this moment.
			const live = new Map<EventTarget, number>();
			const { addEventListener, removeEventListener } = EventTarget.prototype;
			const added = vi
				.spyOn(EventTarget.prototype, 'addEventListener')
				.mockImplementation(function (this: EventTarget, ...args) {
					if (this instanceof AbortSignal) live.set(this, (live.get(this) ?? 0) + 1);
					addEventListener.apply(this, args);
				});
			const removed = vi
				.spyOn(EventTarget.prototype, 'removeEventListener')
				.mockImplementation(function (this: EventTarget, ...args) {
					if (this instanceof AbortSignal) live.set(this, (live.get(this) ?? 0) - 1);
					removeEventListener.apply(this, args);
				});

			try {
				const waits = Array.from(
					{ length: 20 },
					async () => await world.handleRequest(get('/v1/items', 'api.example.com'), call),
				);
				await vi.waitFor(() => expect(fallback.backend.openWorld).toHaveBeenCalled());
				await new Promise(setImmediate);

				expect(Math.max(0, ...live.values())).toBeLessThanOrEqual(1);
				open(fallback.world);
				const replies = await Promise.all(waits);
				expect(replies).toEqual(Array(20).fill(madeUp('gym_unknown_host')));
			} finally {
				added.mockRestore();
				removed.mockRestore();
			}
		});

		it('blocks the call when the LLM mock does not serve it', async () => {
			const fallback = llmMock();
			vi.mocked(fallback.world.handleRequest).mockResolvedValue({ outcome: 'unsupported' });
			const { backend, telemetry } = setup({ fallback: fallback.backend });
			const world = await backend.openWorld(openInput);

			await expect(world.handleRequest(get('/v1/items', 'api.example.com'), call)).resolves.toEqual(
				{ outcome: 'unsupported' },
			);
			expect(telemetry.track).not.toHaveBeenCalled();
		});

		it('never asks the LLM mock for a lookup of node settings, and records nothing', async () => {
			const fallback = llmMock();
			const { backend, telemetry } = setup({ fallback: fallback.backend });
			const world = await backend.openWorld(openInput);
			const lookup = { ...call, lookup: true };

			await expect(
				world.handleRequest(get('/v1/items', 'api.example.com'), lookup),
			).resolves.toEqual({
				outcome: 'unsupported',
				detail: 'The test world does not have api.example.com.',
			});
			await world.handleRequest(post('hi'), { ...lookup, nodeType: 'n8n-nodes-base.slackTool' });

			expect(fallback.backend.openWorld).not.toHaveBeenCalled();
			expect(telemetry.track).not.toHaveBeenCalled();
		});

		it('does not record a reply of the LLM mock that the session rejects', async () => {
			const fallback = llmMock();
			vi.mocked(fallback.world.handleRequest).mockResolvedValue({
				outcome: 'served',
				source: 'made_up',
				status: 1000,
				body: {},
			});
			const { backend, logger, telemetry } = setup({ fallback: fallback.backend });
			const world = await backend.openWorld(openInput);

			await expect(world.handleRequest(get('/v1/items', 'api.example.com'), call)).resolves.toEqual(
				{ outcome: 'unavailable', detail: 'The simulator sent an invalid status (1000).' },
			);
			expect(telemetry.track).not.toHaveBeenCalled();
			expect(logger.info).not.toHaveBeenCalledWith(
				'The LLM mock made up the reply of a test chat call',
				expect.anything(),
			);
		});

		it('does not serve a made-up reply when the world closes while the LLM mock answers', async () => {
			const fallback = llmMock();
			const { backend } = setup({ fallback: fallback.backend });
			const world = await backend.openWorld(openInput);
			vi.mocked(fallback.world.handleRequest).mockImplementation(async () => {
				await backend.closeWorld(world.worldId);
				return { outcome: 'served', source: 'made_up', status: 200, body: {} };
			});

			await expect(world.handleRequest(get('/v1/items', 'api.example.com'), call)).resolves.toEqual(
				{ outcome: 'unavailable', detail: 'The test world is closed.' },
			);
		});
	});

	describe.each([
		{ name: 'does not load', options: { loads: false } },
		{ name: 'is not bound', options: { bound: false } },
	])('when the Gym $name and the LLM mock is there', ({ options }) => {
		it('lets the LLM mock describe every tool', async () => {
			const fallback = llmMock();
			const { backend } = setup({ ...options, fallback: fallback.backend });

			const capabilities = await backend.describeTools(agent);

			expect(capabilities.every((tool) => tool.testability === 'simulated')).toBe(true);
			expect(fallback.backend.describeTools).toHaveBeenCalledWith(agent, {});
		});

		it('lets the LLM mock answer every call of the world, and closes its world', async () => {
			const fallback = llmMock();
			const { backend, gym, telemetry } = setup({ ...options, fallback: fallback.backend });

			const world = await backend.openWorld(openInput);
			const reply = await world.handleRequest(post('hi'), call);
			const secret = await world.credentialValues?.('slackApi');
			await backend.closeWorld(world.worldId);

			expect(world).toMatchObject({ worldId: 'mock-world-1', backend: 'shared-simulation-layer' });
			expect(reply).toEqual(madeUp('gym_not_loaded'));
			expect(secret).toEqual({ signatureSecret: 'mock-secret' });
			expect(gym.openTenant).not.toHaveBeenCalled();
			expect(fallback.backend.closeWorld).toHaveBeenCalledWith('mock-world-1');
			expect(telemetry.track).toHaveBeenCalledWith(
				SIMULATED,
				expect.objectContaining({ served_by: 'llm-mock', fallback_reason: 'gym_not_loaded' }),
			);
		});

		it('answers no lookup of node settings', async () => {
			const fallback = llmMock();
			const { backend } = setup({ ...options, fallback: fallback.backend });
			const world = await backend.openWorld(openInput);

			await expect(world.handleRequest(post('hi'), { ...call, lookup: true })).resolves.toEqual({
				outcome: 'unavailable',
				detail: 'The test world did not load on this instance.',
			});
			expect(fallback.world.handleRequest).not.toHaveBeenCalled();
		});

		it('records an MCP tool call, but not the tool listing that comes before it', async () => {
			const fallback = llmMock();
			const { backend, telemetry } = setup({ ...options, fallback: fallback.backend });
			const world = await backend.openWorld(openInput);

			for (const request of mcpToolListing) await world.handleRequest(request, noToolCall);
			await world.handleRequest(mcpToolCall, mcpCall);

			expect(telemetry.track).toHaveBeenCalledTimes(1);
			expect(telemetry.track).toHaveBeenCalledWith(
				SIMULATED,
				expect.objectContaining({ protocol: 'mcp', fallback_reason: 'gym_not_loaded' }),
			);
		});

		it('serves no reply from the LLM mock after the world closes', async () => {
			const fallback = llmMock();
			const { backend } = setup({ ...options, fallback: fallback.backend });
			const closed = await backend.openWorld(openInput);
			await backend.closeWorld(closed.worldId);

			await expect(closed.handleRequest(post('hi'), call)).resolves.toEqual({
				outcome: 'unavailable',
				detail: 'The test world is closed.',
			});
			expect(fallback.world.handleRequest).not.toHaveBeenCalled();

			const closing = await backend.openWorld(openInput);
			vi.mocked(fallback.world.handleRequest).mockImplementation(async () => {
				await backend.closeWorld(closing.worldId);
				return { outcome: 'served', source: 'made_up', status: 200, body: {} };
			});

			await expect(closing.handleRequest(post('hi'), call)).resolves.toEqual({
				outcome: 'unavailable',
				detail: 'The test world is closed.',
			});
		});
	});
});
