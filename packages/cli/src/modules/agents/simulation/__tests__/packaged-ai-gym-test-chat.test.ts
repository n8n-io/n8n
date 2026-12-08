import type { BuiltTool } from '@n8n/agents';
import type { AgentJsonConfig } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import type { CredentialsFinderService, TelemetryProxy } from '@n8n/backend-services';
import {
	CredentialAccessRepository,
	CredentialsRepository,
	type CredentialsEntity,
	type User,
	type WorkflowRepository,
} from '@n8n/db';
import nock from 'nock';
import { HttpRequest } from 'n8n-nodes-base/dist/nodes/HttpRequest/HttpRequest.node';
import { Slack } from 'n8n-nodes-base/dist/nodes/Slack/Slack.node';
import type {
	ICredentialsHelper,
	IHttpRequestOptions,
	INodeExecutionData,
	INodeProperties,
	IWorkflowExecuteAdditionalData,
} from 'n8n-workflow';
import { NodeHelpers } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { NodeTypes } from '@/node-types';
import { EphemeralNodeExecutor } from '@/node-execution/ephemeral-node-executor';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { DeprecatedNodesValidationService } from '@/workflows/deprecated-nodes-validation.service';

import type { AgentSkillRefsService } from '../../agent-skill-refs.service';
import type { ProjectAgent } from '../../entities/agent.entity';
import type { ChatIntegrationRegistry } from '../../integrations/agent-chat-integration';
import type { AgentExecutionThreadRepository } from '../../repositories/agent-execution-thread.repository';
import type { AgentExecutionRepository } from '../../repositories/agent-execution.repository';
import type { AgentRepository } from '../../repositories/agent.repository';
import {
	AgentSimulationGymProvider,
	type AgentSimulationGymTenant,
} from '../gym/agent-simulation-gym';
import { GymSimulationBackend } from '../gym/gym-simulation-backend';
import { PackagedAiGym } from '../gym/packaged-ai-gym';
import type { SafeTestingFlagGate } from '../safe-testing-flag-gate';
import { SimulationBackendRegistry } from '../simulation-backend-registry';
import type { SimulationSession } from '../simulation-session';
import { SimulationSessionService } from '../simulation-session.service';

const mockGetBase = vi.fn();
vi.mock('@/workflow-execute-additional-data', () => ({
	getBase: (...args: unknown[]) => mockGetBase(...args),
}));
vi.mock('../../json-config/agent-document', () => ({
	toAgentDocument: (schema: AgentJsonConfig) => schema,
}));

/** Why the Gym package cannot run here, or `undefined` when it can. */
async function gymLoadFailure(): Promise<string | undefined> {
	try {
		const { Gym } = await import('@n8n/ai-gym');
		const gym = await Gym.create();
		gym.close();
		return undefined;
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
}

/** A channel that each new Slack tenant of the Gym has. */
const GENERAL_CHANNEL = 'C01GENERAL1';
const SLACK_VERSION = 2.3;
const HTTP_REQUEST_VERSION = 4.2;
const UNKNOWN_HOST = 'api.not-in-the-gym.example';
const PIPEDRIVE = 'https://api.pipedrive.com';
/** A reserved name that no service has. */
const OUTSIDE_WEBHOOK_URL = 'http://example.invalid/hook';
const MESSAGE = 'The release is out';

const slackChannel = { __rl: true, mode: 'id', value: GENERAL_CHANNEL };
const nodeTools = {
	Send_Slack: {
		nodeType: 'n8n-nodes-base.slack',
		nodeTypeVersion: SLACK_VERSION,
		nodeParameters: {
			authentication: 'accessToken',
			resource: 'message',
			operation: 'post',
			select: 'channel',
			channelId: slackChannel,
			messageType: 'text',
			text: MESSAGE,
			otherOptions: { includeLinkToWorkflow: false },
		},
		credentials: { slackApi: { id: 'cred-1', name: 'Slack' } },
	},
	Read_Slack: {
		nodeType: 'n8n-nodes-base.slack',
		nodeTypeVersion: SLACK_VERSION,
		nodeParameters: {
			authentication: 'accessToken',
			resource: 'channel',
			operation: 'history',
			channelId: slackChannel,
			returnAll: true,
			filters: {},
		},
		credentials: { slackApi: { id: 'cred-1', name: 'Slack' } },
	},
	Charge_Card: {
		nodeType: 'n8n-nodes-base.httpRequest',
		nodeTypeVersion: HTTP_REQUEST_VERSION,
		nodeParameters: {
			method: 'POST',
			url: `https://${UNKNOWN_HOST}/v1/charges`,
			sendBody: true,
			specifyBody: 'json',
			jsonBody: '{"amount": 100}',
			options: {},
		},
		credentials: undefined,
	},
	Watch_Deals: {
		nodeType: 'n8n-nodes-base.httpRequest',
		nodeTypeVersion: HTTP_REQUEST_VERSION,
		nodeParameters: {
			method: 'POST',
			url: `${PIPEDRIVE}/v1/webhooks`,
			sendBody: true,
			specifyBody: 'json',
			jsonBody: JSON.stringify({
				subscription_url: OUTSIDE_WEBHOOK_URL,
				event_action: '*',
				event_object: '*',
			}),
			options: {},
		},
		credentials: undefined,
	},
	Create_Deal: {
		nodeType: 'n8n-nodes-base.httpRequest',
		nodeTypeVersion: HTTP_REQUEST_VERSION,
		nodeParameters: {
			method: 'POST',
			url: `${PIPEDRIVE}/api/v2/deals`,
			sendBody: true,
			specifyBody: 'json',
			jsonBody: '{"title": "New deal"}',
			options: {},
		},
		credentials: undefined,
	},
	Read_Gym_Admin: {
		nodeType: 'n8n-nodes-base.httpRequest',
		nodeTypeVersion: HTTP_REQUEST_VERSION,
		nodeParameters: { method: 'GET', url: 'https://slack.com/_sim/v1/manifest', options: {} },
		credentials: undefined,
	},
	Read_Gym_Encoded: {
		nodeType: 'n8n-nodes-base.httpRequest',
		nodeTypeVersion: HTTP_REQUEST_VERSION,
		nodeParameters: { method: 'GET', url: 'https://slack.com/%5Fsim/v1/manifest', options: {} },
		credentials: undefined,
	},
	Call_Gym_Mcp: {
		nodeType: 'n8n-nodes-base.httpRequest',
		nodeTypeVersion: HTTP_REQUEST_VERSION,
		nodeParameters: {
			method: 'POST',
			url: 'https://slack.com/mcp',
			sendBody: true,
			specifyBody: 'json',
			jsonBody: '{"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}}',
			options: {},
		},
		credentials: undefined,
	},
} as const;
type ToolName = keyof typeof nodeTools;

const agentConfig = {
	name: 'Release bot',
	instructions: 'Tell the team about each release',
	model: 'anthropic/claude-sonnet-4-5',
	tools: Object.entries(nodeTools).map(([name, node]) => ({
		type: 'node',
		name,
		node: {
			nodeType: node.nodeType,
			nodeTypeVersion: node.nodeTypeVersion,
			nodeParameters: node.nodeParameters,
		},
	})),
} as unknown as AgentJsonConfig;

const slackCredentialProperties: INodeProperties[] = [
	{
		displayName: 'Access Token',
		name: 'accessToken',
		type: 'string',
		typeOptions: { password: true },
		default: '',
	},
	{
		displayName: 'Signature Secret',
		name: 'signatureSecret',
		type: 'string',
		typeOptions: { password: true },
		default: '',
	},
];

/**
 * A test chat on the Gym backend, served by the published `@n8n/ai-gym` package and its native
 * addon. Nothing stands in for the Gym: the real Slack and HTTP Request nodes run through the
 * real node executor and request helpers, and the tenant of the test chat answers.
 *
 * On a local machine the tests skip, and report the cause, where the addon of the package does
 * not load. In CI the tests fail there, so CI cannot pass without them.
 */
describe('a test chat on the packaged AI Gym', () => {
	const nodeTypes = mockInstance(NodeTypes);
	const logger = mockInstance(Logger);
	logger.scoped.mockReturnValue(logger);
	const credentialsRepository = mockInstance(CredentialsRepository);
	const executor = new EphemeralNodeExecutor(
		nodeTypes,
		credentialsRepository,
		logger,
		mockInstance(PolicyEnforcementService),
		mockInstance(CredentialAccessRepository),
		mockInstance(DeprecatedNodesValidationService),
	);
	const user = mock<User>({ id: 'user-1' });
	const realSlack = { accessToken: 'xoxb-real-looking-token', signatureSecret: 'real-secret' };
	let service: SimulationSessionService;
	let gym: PackagedAiGym;
	let loadFailure: string | undefined;
	let toolCalls = 0;

	beforeAll(async () => {
		loadFailure = await gymLoadFailure();
		if (loadFailure !== undefined) return;

		nock.disableNetConnect();
		const slack = new Slack();
		const httpRequest = new HttpRequest();
		nodeTypes.getByNameAndVersion.mockImplementation((type, version) =>
			NodeHelpers.getVersionedNodeType(
				type === 'n8n-nodes-base.slack' ? slack : httpRequest,
				version,
			),
		);

		// One Gym for the file, as one n8n main process has.
		const gymProvider = new AgentSimulationGymProvider();
		gym = new PackagedAiGym(logger);
		gymProvider.bind(gym);
		// No LLM mock here, so a call the Gym cannot serve is blocked.
		const registry = new SimulationBackendRegistry();
		registry.register(
			new GymSimulationBackend(gymProvider, logger, registry, mock<TelemetryProxy>()),
		);

		const flagGate = mock<SafeTestingFlagGate>();
		flagGate.isEnabled.mockResolvedValue(true);
		const agentRepository = mock<AgentRepository>();
		agentRepository.findByIdAndProjectId.mockResolvedValue({
			id: 'agent-1',
			schema: agentConfig,
			tools: {},
			integrations: [],
		} as unknown as ProjectAgent);
		const skillRefs = mock<AgentSkillRefsService>();
		skillRefs.refsForDraft.mockResolvedValue([] as never);
		const threadRepository = mock<AgentExecutionThreadRepository>();
		threadRepository.findTestChatState.mockResolvedValue(undefined);
		threadRepository.markTestChat.mockResolvedValue(true);
		const executionRepository = mock<AgentExecutionRepository>();
		executionRepository.hasFinishedByThread.mockResolvedValue(false);
		const workflowRepository = mock<WorkflowRepository>();
		workflowRepository.findManyByAgentToolReferences.mockResolvedValue([]);
		service = new SimulationSessionService(
			logger,
			flagGate,
			registry,
			agentRepository,
			skillRefs,
			threadRepository,
			executionRepository,
			workflowRepository,
			mock<ChatIntegrationRegistry>(),
			mock<CredentialsFinderService>(),
		);
	});

	afterAll(async () => {
		if (loadFailure !== undefined) return;
		await service.shutdown();
		nock.enableNetConnect();
	});

	beforeEach((context) => {
		if (loadFailure !== undefined) {
			const reason = `The addon of @n8n/ai-gym did not load: ${loadFailure}`;
			if (process.env.CI) throw new Error(reason);
			context.skip(reason);
		}
		nock.cleanAll();
		// The user's real Slack credential is attached, as in production.
		credentialsRepository.findCredentialsUsableInProject.mockResolvedValue([
			mock<CredentialsEntity>({ id: 'cred-1', name: 'Slack', type: 'slackApi' }),
		]);
		const credentialsHelper = mock<ICredentialsHelper>();
		credentialsHelper.getParentTypes.mockReturnValue([]);
		credentialsHelper.isCredentialUsableByNode.mockReturnValue(true);
		credentialsHelper.getDecrypted.mockResolvedValue(realSlack);
		credentialsHelper.getCredentialsProperties.mockReturnValue(slackCredentialProperties);
		credentialsHelper.authenticate.mockImplementation(
			async (_credentials, _type, options) => options as IHttpRequestOptions,
		);
		mockGetBase.mockResolvedValue({ credentialsHelper, variables: {}, restApiUrl: '' });
	});

	async function openTestChat(testChatId: string): Promise<SimulationSession> {
		const session = await service.openForDraftRun({
			user,
			agentId: 'agent-1',
			projectId: 'project-1',
			testChatId,
			message: 'Post the release note',
			testRunRequested: true,
		});
		if (!session) throw new Error('The chat did not open as a test run');
		return session;
	}

	function startNewTestRun(testChatId: string) {
		service.resetForTestChat({
			userId: user.id,
			projectId: 'project-1',
			agentId: 'agent-1',
			testChatId,
		});
	}

	/** Runs one node tool as the agent runtime does, and returns its output items. */
	async function callTool(session: SimulationSession, name: ToolName) {
		const node = nodeTools[name];
		const toolCallId = `tc-${++toolCalls}`;
		const tool: BuiltTool = {
			name,
			description: name,
			metadata: { kind: 'node', nodeType: node.nodeType, nodeParameters: node.nodeParameters },
			handler: async () => {
				const result = await executor.executeInline({
					nodeType: node.nodeType,
					nodeTypeVersion: node.nodeTypeVersion,
					nodeParameters: node.nodeParameters,
					inputData: [{ json: {} }],
					projectId: 'project-1',
					nodeName: name,
					...(node.credentials ? { credentialDetails: node.credentials } : {}),
					configureAdditionalData: (additionalData: IWorkflowExecuteAdditionalData) =>
						session
							.instrumentation()
							.configureToolAdditionalData?.(additionalData, { toolName: name, toolKind: 'node' }),
				});
				if (result.status === 'error') throw new Error(result.error);
				return result.data;
			},
		};
		const output = (await session.interceptor(
			{ tool, toolCallId, input: {} },
			async () => await tool.handler!({}, {}),
		)) as INodeExecutionData[];
		return { toolCallId, output };
	}

	const messageTexts = (history: INodeExecutionData[]) => history.map((item) => item.json.text);

	it('lists the Slack and HTTP Request tools as simulated', async () => {
		await openTestChat('chat-list');

		const tools = await service.describeTools('agent-1', 'project-1');

		expect(tools).toEqual(
			Object.keys(nodeTools).map((toolName) => ({
				toolName,
				kind: 'node',
				testability: 'simulated',
			})),
		);
	});

	it('holds a Slack post, serves it from the tenant, and shows it to a later read', async () => {
		const slackApi = nock('https://slack.com').persist().post(/.*/).reply(200, { ok: true });
		nock('https://slack.com').persist().get(/.*/).reply(200, { ok: true });
		const session = await openTestChat('chat-write-read');

		const post = await callTool(session, 'Send_Slack');

		expect(post.output[0].json).toMatchObject({
			ok: true,
			channel: GENERAL_CHANNEL,
			message: { text: MESSAGE },
		});
		expect(session.takeDecision(post.toolCallId)).toEqual({
			route: 'simulated',
			reason: 'served_from_world',
			evidence: ['world_write'],
		});
		expect(session.listHeldActions()).toEqual([
			expect.objectContaining({ actionId: post.toolCallId, toolName: 'Send_Slack' }),
		]);

		const read = await callTool(session, 'Read_Slack');

		expect(messageTexts(read.output)).toContain(MESSAGE);
		expect(session.takeDecision(read.toolCallId)).toEqual({
			route: 'simulated',
			reason: 'served_from_world',
			evidence: ['world_read'],
		});
		// The read is not held, and Slack received nothing.
		expect(session.listHeldActions()).toHaveLength(1);
		expect(slackApi.isDone()).toBe(false);
		expect(nock.pendingMocks()).toHaveLength(2);
	});

	it('blocks a request to a host the Gym does not have, and sends nothing', async () => {
		const realService = nock(`https://${UNKNOWN_HOST}`).post(/.*/).reply(200, { charged: true });
		const session = await openTestChat('chat-unknown-host');

		await expect(callTool(session, 'Charge_Card')).rejects.toThrow();

		expect(session.takeDecision(`tc-${toolCalls}`)).toEqual({
			route: 'blocked',
			reason: 'unsupported_by_simulator',
			detail: `The test world does not have ${UNKNOWN_HOST}.`,
		});
		expect(session.listHeldActions()).toEqual([]);
		expect(realService.isDone()).toBe(false);
	});

	it('does not deliver a webhook that a tool registered in the tenant', async () => {
		const outsideFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
		const outsideService = nock('http://example.invalid').persist().post(/.*/).reply(200);
		const session = await openTestChat('chat-webhook');

		const webhook = await callTool(session, 'Watch_Deals');
		// The tenant has the webhook, so the new deal is an event for it.
		const deal = await callTool(session, 'Create_Deal');

		expect(webhook.output[0].json).toMatchObject({
			success: true,
			data: { subscription_url: OUTSIDE_WEBHOOK_URL },
		});
		expect(deal.output[0].json).toMatchObject({ success: true, data: { title: 'New deal' } });
		expect(outsideFetch).not.toHaveBeenCalled();
		expect(outsideService.isDone()).toBe(false);
	});

	describe('the admin API of the Gym, which the Gym serves on each vendor host', () => {
		it('blocks a tool that asks for it', async () => {
			const session = await openTestChat('chat-admin');

			await expect(callTool(session, 'Read_Gym_Admin')).rejects.toThrow();

			expect(session.takeDecision(`tc-${toolCalls}`)).toEqual({
				route: 'blocked',
				reason: 'unsupported_by_simulator',
				detail: 'The test world does not support GET slack.com/_sim/v1/manifest yet.',
			});
		});

		it.each([
			'https://slack.com/_sim/v1/manifest?x=1',
			'https://slack.com//_sim/v1/manifest',
			'https://slack.com/x/../_sim/v1/manifest#f',
			'https://slack.com/\t_sim/v1/manifest',
			'https://user@slack.com/_sim/v1/manifest',
			'https://hooks.slack.com/_sim/v1/llm/backend',
			'https://slack.com/_gym/v1/resources',
		])('does not serve %j', async (url) => {
			const tenant = await gym.openTenant(`admin-${++toolCalls}`);

			await expect(tenant.handle('slack', { method: 'GET', url })).resolves.toBeUndefined();

			await tenant.close();
		});

		it('keeps the tenant of another test chat', async () => {
			const tenant = await gym.openTenant('admin-one');
			const other = await gym.openTenant('admin-other');

			const removal = await tenant.handle('slack', {
				method: 'DELETE',
				url: 'https://slack.com/_sim/v1/tenants/admin-other',
			});

			expect(removal).toBeUndefined();
			await expect(
				other.handle('slack', { method: 'POST', url: 'https://slack.com/api/auth.test' }),
			).resolves.toMatchObject({ statusCode: 200, body: { ok: true } });
			await tenant.close();
			await other.close();
		});
	});

	describe('the service routes of the Gym on a vendor host', () => {
		const OTHER = 'service-other';
		const NOTE = 'A note of the other test chat';
		const mcpCall = (name: string) => ({
			jsonrpc: '2.0',
			id: 1,
			method: 'tools/call',
			params: { name, arguments: { tenant: OTHER } },
		});
		const opened: AgentSimulationGymTenant[] = [];

		async function openTenant(id: string) {
			const tenant = await gym.openTenant(id);
			opened.push(tenant);
			return tenant;
		}

		/** The IDs of the tenants that got a request handler of the Gym, which each Gym call needs. */
		async function watchGymCalls() {
			const { Tenant } = await import('@n8n/ai-gym');
			const handlers = vi.spyOn(Tenant.prototype, 'requestHandler');
			return () =>
				handlers.mock.contexts.map((tenant) => (tenant as InstanceType<typeof Tenant>).id);
		}

		// A failed test must not keep its tenants: the next test opens a tenant with the same ID.
		afterEach(async () => {
			await Promise.allSettled(opened.splice(0).map(async (tenant) => await tenant.close()));
		});

		it.each([
			['Read_Gym_Encoded', 'GET slack.com/%5Fsim/v1/manifest'],
			['Call_Gym_Mcp', 'POST slack.com/mcp'],
		] as const)('blocks the tool %s', async (toolName, request) => {
			const session = await openTestChat(`chat-service-${toolName}`);

			await expect(callTool(session, toolName)).rejects.toThrow();

			expect(session.takeDecision(`tc-${toolCalls}`)).toEqual({
				route: 'blocked',
				reason: 'unsupported_by_simulator',
				detail: `The test world does not support ${request} yet.`,
			});
			expect(session.listHeldActions()).toEqual([]);
		});

		it.each<[string, string, object?]>([
			// Percent-encoded.
			['DELETE', `/%5Fsim/v1/tenants/${OTHER}`],
			['DELETE', `/%5fsim/v1/tenants/${OTHER}`],
			['POST', '/%5Fgym/v1/tenants/reset', { tenants: [OTHER] }],
			['POST', '/%5fgym/v1/tenants/reset', { tenants: [OTHER] }],
			['POST', '/%6Dcp', mcpCall('delete_tenant')],
			['GET', '/r%65adyz'],
			// With a query.
			['DELETE', `/_sim/v1/tenants/${OTHER}?x=1`],
			['POST', '/_gym/v1/tenants/reset?x=1', { tenants: [OTHER] }],
			['POST', '/mcp?x=1', mcpCall('delete_tenant')],
			['GET', '/readyz?x=1'],
			// With repeated slashes, for which the Gym replies with a redirect.
			['DELETE', `//_sim/v1/tenants/${OTHER}`],
			['DELETE', `//_s%69m/v1/tenants/${OTHER}`],
			['POST', '//mcp', mcpCall('delete_tenant')],
			// As the Gym has them.
			['POST', '/_gym/v1/tenants/reset', { tenants: [OTHER] }],
			['POST', '/mcp', mcpCall('delete_tenant')],
			['POST', '/mcp', mcpCall('reset_tenant')],
			['GET', '/readyz'],
			// A path that does not decode.
			['DELETE', `/%zz_sim/v1/tenants/${OTHER}`],
			['DELETE', `/_sim%/v1/tenants/${OTHER}`],
		])('does not serve %s %s', async (method, path, body) => {
			const calledTenants = await watchGymCalls();
			const tenantId = `service-${++toolCalls}`;
			const tenant = await openTenant(tenantId);
			const other = await openTenant(OTHER);
			const headers = { 'content-type': 'application/json' };
			await other.handle('slack', {
				method: 'POST',
				url: 'https://slack.com/api/chat.postMessage',
				headers,
				body: { channel: GENERAL_CHANNEL, text: NOTE },
			});

			const reply = await tenant.handle('slack', {
				method,
				url: `https://slack.com${path}`,
				headers,
				body,
			});

			// n8n refuses the request itself: the request of this tenant does not get to the Gym.
			expect(reply).toBeUndefined();
			expect(calledTenants()).toEqual([OTHER]);
			// The other test chat still has its tenant, and the tenant still has its data.
			const history = await other.handle('slack', {
				method: 'GET',
				url: `https://slack.com/api/conversations.history?channel=${GENERAL_CHANNEL}`,
			});
			expect(history).toMatchObject({
				statusCode: 200,
				body: {
					ok: true,
					messages: expect.arrayContaining([expect.objectContaining({ text: NOTE })]),
				},
			});
		});

		// Temporary: test chats do not serve vendor MCP servers yet. Change this test when they do.
		it('does not serve /mcp on a vendor host that has an MCP server of its own, for now', async () => {
			const calledTenants = await watchGymCalls();
			const tenant = await openTenant(`service-${++toolCalls}`);
			await expect(gym.vendorForHost('mcp.linear.app')).resolves.toBe('linear');

			const reply = await tenant.handle('linear', {
				method: 'POST',
				url: 'https://mcp.linear.app/mcp',
				headers: { 'content-type': 'application/json' },
				body: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
			});

			expect(reply).toBeUndefined();
			expect(calledTenants()).toEqual([]);
		});
	});

	it('gives a new test run a new tenant that has no data of the previous run', async () => {
		const first = await openTestChat('chat-new-run');
		await callTool(first, 'Send_Slack');

		startNewTestRun('chat-new-run');
		const second = await openTestChat('chat-new-run');

		expect(second).not.toBe(first);
		expect(second.worldId).toBeDefined();
		expect(second.worldId).not.toBe(first.worldId);
		const read = await callTool(second, 'Read_Slack');
		expect(messageTexts(read.output)).not.toContain(MESSAGE);
		expect(second.listHeldActions()).toEqual([]);
		// The tenant of the previous run is gone, so the previous run cannot write to it.
		await expect(callTool(first, 'Send_Slack')).rejects.toThrow();
		expect(first.takeDecision(`tc-${toolCalls}`)).toMatchObject({
			route: 'blocked',
			reason: 'simulator_unavailable',
		});
	});

	it('keeps the tenants of two test chats apart', async () => {
		const one = await openTestChat('chat-one');
		const other = await openTestChat('chat-other');

		await callTool(one, 'Send_Slack');

		const read = await callTool(other, 'Read_Slack');
		expect(messageTexts(read.output)).not.toContain(MESSAGE);
	});

	it('gives the Slack credential the signing secret of the tenant, and no stored secret', async () => {
		const one = await openTestChat('chat-secret-one');
		const other = await openTestChat('chat-secret-other');
		const credentialsOf = async (session: SimulationSession) => {
			const additionalData = (await mockGetBase()) as IWorkflowExecuteAdditionalData;
			session.instrumentation().configureToolAdditionalData?.(additionalData, {
				toolName: 'Send_Slack',
				toolKind: 'node',
			});
			return await additionalData.credentialsHelper.getDecrypted(
				additionalData,
				{ id: 'cred-1', name: 'Slack' },
				'slackApi',
				'manual',
			);
		};

		const credentials = await credentialsOf(one);

		expect(credentials.signatureSecret).toEqual(expect.any(String));
		expect(credentials.signatureSecret).not.toBe('');
		expect(credentials.signatureSecret).not.toBe(realSlack.signatureSecret);
		expect(credentials.signatureSecret).not.toMatch(/^<.*>$/);
		expect(credentials.accessToken).not.toBe(realSlack.accessToken);
		// Each tenant signs with its own secret, and one tenant always gives the same one.
		expect((await credentialsOf(one)).signatureSecret).toBe(credentials.signatureSecret);
		expect((await credentialsOf(other)).signatureSecret).not.toBe(credentials.signatureSecret);
	});
});
