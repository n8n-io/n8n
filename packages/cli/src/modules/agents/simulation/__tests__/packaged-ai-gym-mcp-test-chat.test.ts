import { McpClient, type BuiltTool } from '@n8n/agents';
import type { AgentJsonConfig } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import type { CredentialsFinderService } from '@n8n/backend-services';
import {
	CredentialAccessRepository,
	CredentialsRepository,
	type CredentialsEntity,
	type User,
	type WorkflowRepository,
} from '@n8n/db';
import nock from 'nock';
import { Linear } from 'n8n-nodes-base/dist/nodes/Linear/Linear.node';
import type {
	ICredentialsHelper,
	IHttpRequestOptions,
	INodeExecutionData,
	IWorkflowExecuteAdditionalData,
} from 'n8n-workflow';
import { NodeHelpers } from 'n8n-workflow';
import type { MockInstance } from 'vitest';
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
import { AgentSimulationGymProvider } from '../gym/agent-simulation-gym';
import { GymSimulationBackend } from '../gym/gym-simulation-backend';
import { GYM_MCP_SERVER_HOSTS, PackagedAiGym } from '../gym/packaged-ai-gym';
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

/** The URL of the real server holds a key, as some MCP servers have. It must never be used. */
const LINEAR_MCP_URL = 'https://mcp.linear.app/mcp?key=real-looking-key';
const UNKNOWN_MCP_URL = 'https://mcp.not-in-the-gym.example/mcp';
const LINEAR_VERSION = 1.1;
const ISSUE_TITLE = 'Release checklist for the test chat';

const readIssuesNode = {
	nodeType: 'n8n-nodes-base.linear',
	nodeTypeVersion: LINEAR_VERSION,
	nodeParameters: {
		authentication: 'apiToken',
		resource: 'issue',
		operation: 'getAll',
		returnAll: false,
		limit: 50,
	},
	credentials: { linearApi: { id: 'cred-linear', name: 'Linear' } },
};

const agentConfig = {
	name: 'Release bot',
	instructions: 'Track each release in Linear',
	model: 'anthropic/claude-sonnet-4-5',
	tools: [
		{
			type: 'node',
			name: 'Read_Issues',
			node: {
				nodeType: readIssuesNode.nodeType,
				nodeTypeVersion: readIssuesNode.nodeTypeVersion,
				nodeParameters: readIssuesNode.nodeParameters,
			},
		},
	],
	mcpServers: [
		{ name: 'linear', url: LINEAR_MCP_URL, transport: 'streamableHttp' },
		{ name: 'unknown', url: UNKNOWN_MCP_URL, transport: 'streamableHttp' },
		{ name: 'legacy', url: 'https://mcp.notion.com/sse', transport: 'sse' },
	],
} as unknown as AgentJsonConfig;

const jsonRpc = (method: string, params: object = {}) => ({
	jsonrpc: '2.0',
	id: 1,
	method,
	params,
});

/**
 * A test chat on the Gym backend with MCP servers, served by the published `@n8n/ai-gym` package.
 * The real MCP client of the agents runtime talks to the simulated Linear MCP server of the Gym,
 * and the real Linear node reads the same tenant.
 *
 * On a local machine the tests skip where the addon of the package does not load. In CI they fail.
 */
describe('a test chat with MCP servers on the packaged AI Gym', () => {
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
	let service: SimulationSessionService;
	let gym: PackagedAiGym;
	let loadFailure: string | undefined;
	let toolCalls = 0;
	let seedLinearWorkspace = true;
	let createTenantSpy: MockInstance | undefined;
	const clients: McpClient[] = [];

	beforeAll(async () => {
		loadFailure = await gymLoadFailure();
		if (loadFailure !== undefined) return;

		nock.disableNetConnect();
		const linear = new Linear();
		nodeTypes.getByNameAndVersion.mockImplementation((_type, version) =>
			NodeHelpers.getVersionedNodeType(linear, version),
		);

		const gymProvider = new AgentSimulationGymProvider();
		gym = new PackagedAiGym(logger);
		gymProvider.bind(gym);
		const registry = new SimulationBackendRegistry();
		registry.register(new GymSimulationBackend(gymProvider, logger));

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
		await Promise.allSettled(clients.map(async (client) => await client.close()));
		await service.shutdown();
		nock.enableNetConnect();
	});

	beforeEach(async (context) => {
		if (loadFailure !== undefined) {
			const reason = `The addon of @n8n/ai-gym did not load: ${loadFailure}`;
			if (process.env.CI) throw new Error(reason);
			context.skip(reason);
		}
		// A new Linear tenant has no team, and an issue needs one. Each tenant gets the default
		// Linear workspace of the Gym, with one team, unless the test turns that off.
		// TODO(TRUST-1538): remove the seed when the Gym seeds a default Linear team itself.
		// The shared config restores spies before each test, so the spy is set here, not in
		// beforeAll. afterEach restores it too, so it never wraps an earlier spy.
		seedLinearWorkspace = true;
		const { Gym } = await import('@n8n/ai-gym');
		const createTenant = Gym.prototype.createTenant;
		expect(vi.isMockFunction(createTenant)).toBe(false);
		createTenantSpy = vi.spyOn(Gym.prototype, 'createTenant').mockImplementation(async function (
			this: InstanceType<typeof Gym>,
			options,
		) {
			const tenant = await createTenant.call(this, options);
			if (seedLinearWorkspace) await tenant.seed('linear', {});
			return tenant;
		});
		nock.cleanAll();
		credentialsRepository.findCredentialsUsableInProject.mockResolvedValue([
			mock<CredentialsEntity>({ id: 'cred-linear', name: 'Linear', type: 'linearApi' }),
		]);
		const credentialsHelper = mock<ICredentialsHelper>();
		credentialsHelper.getParentTypes.mockReturnValue([]);
		credentialsHelper.isCredentialUsableByNode.mockReturnValue(true);
		credentialsHelper.getDecrypted.mockResolvedValue({ apiKey: 'lin_api_real_looking_key' });
		credentialsHelper.getCredentialsProperties.mockReturnValue([]);
		credentialsHelper.authenticate.mockImplementation(
			async (_credentials, _type, options) => options as IHttpRequestOptions,
		);
		mockGetBase.mockResolvedValue({ credentialsHelper, variables: {}, restApiUrl: '' });
	});

	afterEach(() => {
		createTenantSpy?.mockRestore();
		createTenantSpy = undefined;
	});

	async function openTestChat(testChatId: string): Promise<SimulationSession> {
		const session = await service.openForDraftRun({
			user,
			agentId: 'agent-1',
			projectId: 'project-1',
			testChatId,
			message: 'Track the release',
			testRunRequested: true,
		});
		if (!session) throw new Error('The chat did not open as a test run');
		return session;
	}

	/** The tools of an MCP server, through the fetch that the runtime gives the MCP client. */
	async function mcpTools(session: SimulationSession, server: string, url: string) {
		const fetch = session.instrumentation().mcpFetch?.(server);
		if (!fetch) throw new Error('The test run has no MCP fetch');
		const client = new McpClient([{ name: server, url, transport: 'streamableHttp', fetch }]);
		clients.push(client);
		const tools = await client.listTools();
		return { tools, failures: client.getConnectionFailures() };
	}

	/** Runs one tool as the agent runtime does: through the interceptor of the test chat. */
	async function callTool(session: SimulationSession, tool: BuiltTool, input: unknown) {
		const toolCallId = `tc-${++toolCalls}`;
		const output = await session.interceptor(
			{ tool, toolCallId, input },
			async () => await tool.handler!(input, {} as never),
		);
		return { toolCallId, output };
	}

	async function readIssues(session: SimulationSession) {
		const tool: BuiltTool = {
			name: 'Read_Issues',
			description: 'Read issues',
			metadata: {
				kind: 'node',
				nodeType: readIssuesNode.nodeType,
				nodeParameters: readIssuesNode.nodeParameters,
			},
			handler: async () => {
				const result = await executor.executeInline({
					nodeType: readIssuesNode.nodeType,
					nodeTypeVersion: readIssuesNode.nodeTypeVersion,
					nodeParameters: readIssuesNode.nodeParameters,
					inputData: [{ json: {} }],
					projectId: 'project-1',
					nodeName: 'Read_Issues',
					credentialDetails: readIssuesNode.credentials,
					configureAdditionalData: (additionalData: IWorkflowExecuteAdditionalData) =>
						session.instrumentation().configureToolAdditionalData?.(additionalData, {
							toolName: 'Read_Issues',
							toolKind: 'node',
						}),
				});
				if (result.status === 'error') throw new Error(result.error);
				return result.data;
			},
		};
		const { toolCallId, output } = await callTool(session, tool, {});
		return { toolCallId, output: output as INodeExecutionData[] };
	}

	const toolNamed = (tools: BuiltTool[], name: string) => {
		const tool = tools.find((candidate) => (candidate.mcpToolName ?? candidate.name) === name);
		if (!tool) throw new Error(`The MCP server has no tool ${name}`);
		return tool;
	};

	const resultText = (output: unknown) => JSON.stringify(output);

	/** The ID of the first team that the Linear MCP server lists. */
	async function firstTeamId(session: SimulationSession, tools: BuiltTool[]) {
		const teams = await callTool(session, toolNamed(tools, 'list_teams'), {});
		const content = (teams.output as { content: Array<{ text: string }> }).content[0].text;
		const teamId = (JSON.parse(content) as { teams: Array<{ id: string }> }).teams[0]?.id;
		if (!teamId) throw new Error('The Linear tenant has no team');
		return teamId;
	}

	it('lists the Linear MCP server as simulated, and blocks the others with a reason', async () => {
		await openTestChat('chat-mcp-list');

		const tools = await service.describeTools('agent-1', 'project-1');

		expect(tools).toEqual(
			expect.arrayContaining([
				{ toolName: 'Read_Issues', kind: 'node', testability: 'simulated' },
				{ toolName: 'linear', kind: 'mcp', testability: 'simulated' },
				{
					toolName: 'unknown',
					kind: 'mcp',
					testability: 'blocked',
					reason: 'unsupported_by_simulator',
					detail: 'The test world does not have an MCP server for mcp.not-in-the-gym.example yet.',
				},
				{
					toolName: 'legacy',
					kind: 'mcp',
					testability: 'blocked',
					reason: 'not_simulatable',
					detail: 'MCP servers that use the SSE transport cannot run in a test run yet.',
				},
			]),
		);
	});

	it('holds a Linear issue that the MCP server creates, and shows it to later reads', async () => {
		const realLinear = nock('https://mcp.linear.app').persist().post(/.*/).reply(200, {});
		const session = await openTestChat('chat-mcp-write-read');
		const { tools, failures } = await mcpTools(session, 'linear', LINEAR_MCP_URL);
		expect(failures).toEqual([]);
		const teamId = await firstTeamId(session, tools);
		const saveIssue = toolNamed(tools, 'save_issue');

		const created = await callTool(session, saveIssue, { title: ISSUE_TITLE, team: teamId });

		expect(resultText(created.output)).toContain(ISSUE_TITLE);
		expect(session.takeDecision(created.toolCallId)).toEqual({
			route: 'simulated',
			reason: 'served_from_world',
			evidence: ['world_write'],
		});
		expect(session.listHeldActions()).toEqual([
			expect.objectContaining({ actionId: created.toolCallId, toolName: saveIssue.name }),
		]);

		// A later MCP read sees the issue.
		const listed = await callTool(session, toolNamed(tools, 'list_issues'), {});
		expect(resultText(listed.output)).toContain(ISSUE_TITLE);
		expect(session.takeDecision(listed.toolCallId)).toEqual({
			route: 'simulated',
			reason: 'served_from_world',
			evidence: ['world_read'],
		});

		// The Linear node reads the same tenant.
		const read = await readIssues(session);
		expect(read.output.map((item) => item.json.title)).toContain(ISSUE_TITLE);
		expect(session.takeDecision(read.toolCallId)).toEqual({
			route: 'simulated',
			reason: 'served_from_world',
			evidence: ['world_read'],
		});

		// Only the create is held, and the real Linear received nothing.
		expect(session.listHeldActions()).toHaveLength(1);
		expect(realLinear.isDone()).toBe(false);
	});

	// TODO(TRUST-1538): n8n does not seed a Linear team. When the Gym seeds a default team, an
	// issue create without a team succeeds, and this test changes.
	it('returns a tool error, and holds nothing, when the Linear tenant has no team', async () => {
		seedLinearWorkspace = false;
		const session = await openTestChat('chat-mcp-no-team');
		const { tools } = await mcpTools(session, 'linear', LINEAR_MCP_URL);

		const created = await callTool(session, toolNamed(tools, 'save_issue'), {
			title: ISSUE_TITLE,
		});

		expect(created.output).toEqual({
			isError: true,
			content: [{ type: 'text', text: expect.stringContaining('team is required') }],
		});
		expect(session.takeDecision(created.toolCallId)).toEqual({
			route: 'simulated',
			reason: 'served_from_world',
		});
		expect(session.listHeldActions()).toEqual([]);
	});

	it('keeps the MCP data of two test chats apart', async () => {
		const one = await openTestChat('chat-mcp-one');
		const other = await openTestChat('chat-mcp-other');
		const oneTools = (await mcpTools(one, 'linear', LINEAR_MCP_URL)).tools;
		const otherTools = (await mcpTools(other, 'linear', LINEAR_MCP_URL)).tools;
		const teamId = await firstTeamId(one, oneTools);
		const created = await callTool(one, toolNamed(oneTools, 'save_issue'), {
			title: ISSUE_TITLE,
			team: teamId,
		});
		expect(resultText(created.output)).toContain(ISSUE_TITLE);

		const listed = await callTool(other, toolNamed(otherTools, 'list_issues'), {});

		expect(resultText(listed.output)).not.toContain(ISSUE_TITLE);
	});

	it('does not connect an MCP server that the Gym does not have, and sends nothing', async () => {
		const realServer = nock('https://mcp.not-in-the-gym.example').persist().post(/.*/).reply(200);
		const session = await openTestChat('chat-mcp-unknown');

		const { tools, failures } = await mcpTools(session, 'unknown', UNKNOWN_MCP_URL);

		expect(tools).toEqual([]);
		expect(failures).toEqual([
			expect.objectContaining({
				server: 'unknown',
				error: expect.stringContaining(
					'The test world does not have an MCP server for mcp.not-in-the-gym.example yet.',
				),
			}),
		]);
		expect(realServer.isDone()).toBe(false);
	});

	describe.each(GYM_MCP_SERVER_HOSTS)('the MCP server on %s', (host) => {
		it('is the MCP server of its vendor, in the tenant of the test chat', async () => {
			const server = await gym.mcpServerForHost(host);
			expect(server).toEqual({ vendor: expect.any(String), url: `https://${host}/mcp` });
			const tenant = await gym.openTenant(`mcp-host-${++toolCalls}`);
			try {
				const reply = await tenant.handle(server!.vendor, {
					method: 'POST',
					url: server!.url,
					headers: {
						'content-type': 'application/json',
						accept: 'application/json, text/event-stream',
					},
					body: jsonRpc('initialize', {
						protocolVersion: '2025-03-26',
						capabilities: {},
						clientInfo: { name: 'n8n', version: '1' },
					}),
				});

				expect(reply?.statusCode).toBe(200);
				expect(reply?.body).toMatchObject({ result: { serverInfo: expect.any(Object) } });
				// The management MCP server of the Gym calls itself `ai-gym`.
				expect(resultText(reply?.body)).not.toContain('"ai-gym"');
			} finally {
				await tenant.close();
			}
		});
	});

	describe('the management MCP server of the Gym', () => {
		it.each([
			'https://slack.com/mcp',
			'https://api.linear.app/mcp',
			'https://mcp.linear.app/%6Dcp',
			'https://mcp.linear.app//mcp',
			'https://mcp.linear.app/MCP',
			'https://mcp.linear.app/x/../mcp',
			'https://user@mcp.linear.app/mcp',
			'https://mcp.linear.app:8443/mcp',
		])('does not serve %j', async (url) => {
			const tenant = await gym.openTenant(`mcp-admin-${++toolCalls}`);
			try {
				const vendor = (await gym.vendorForHost(new URL(url).host)) ?? 'linear';

				const reply = await tenant.handle(vendor, {
					method: 'POST',
					url,
					headers: { 'content-type': 'application/json' },
					body: jsonRpc('tools/call', { name: 'delete_tenant', arguments: {} }),
				});

				expect(reply).toBeUndefined();
			} finally {
				await tenant.close();
			}
		});
	});
});
