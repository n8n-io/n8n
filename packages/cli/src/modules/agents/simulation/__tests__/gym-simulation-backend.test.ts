import type { Logger } from '@n8n/backend-common';
import { mock } from 'vitest-mock-extended';

import {
	type AgentSimulationGym,
	AgentSimulationGymProvider,
	type AgentSimulationGymTenant,
	type GymMcpServer,
	type GymRequest,
	type GymResponse,
} from '../gym/agent-simulation-gym';
import { GYM_CALL_TIMEOUT_MS, GymSimulationBackend } from '../gym/gym-simulation-backend';
import type { OutboundRequest, SimulatedAgent } from '../tool-simulation.contracts';

const VENDORS_BY_NODE: Record<string, string> = { 'n8n-nodes-base.slackTool': 'slack' };
const VENDORS_BY_HOST: Record<string, string> = { 'slack.com': 'slack' };
const MCP_SERVERS: Record<string, GymMcpServer> = {
	'mcp.slack.com': { vendor: 'slack', url: 'https://mcp.slack.com/mcp' },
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

function setup({ bound = true } = {}) {
	const tenants: ReturnType<typeof fakeTenant>[] = [];
	const gym: AgentSimulationGym = {
		vendorForNodeType: vi.fn(async (nodeType: string) => VENDORS_BY_NODE[nodeType]),
		vendorForHost: vi.fn(async (host: string) => VENDORS_BY_HOST[host]),
		mcpServerForHost: vi.fn(async (host: string) => MCP_SERVERS[host]),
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
	return { backend: new GymSimulationBackend(provider, logger), gym, tenants };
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
