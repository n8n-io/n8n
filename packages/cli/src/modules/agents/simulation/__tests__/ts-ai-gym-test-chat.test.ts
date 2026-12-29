import type { BuiltTool } from '@n8n/agents';
import type { AgentJsonConfig } from '@n8n/api-types';
import { AGENT_TEST_CHAT_SIMULATOR_FLAG } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import {
	PostHogClient,
	type CredentialsFinderService,
	type TelemetryProxy,
} from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { AgentsConfig, GlobalConfig } from '@n8n/config';
import {
	CredentialAccessRepository,
	CredentialsRepository,
	type CredentialsEntity,
	type User,
	type WorkflowRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import nock from 'nock';
import { InstanceSettings } from 'n8n-core';
import { Slack } from 'n8n-nodes-base/dist/nodes/Slack/Slack.node';
import type {
	ICredentialDataDecryptedObject,
	ICredentialsHelper,
	IHttpRequestOptions,
	INodeExecutionData,
	INodeProperties,
	IWorkflowExecuteAdditionalData,
} from 'n8n-workflow';
import { NodeHelpers } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { CredentialsService } from '@/credentials/credentials.service';
import { EphemeralNodeExecutor } from '@/node-execution/ephemeral-node-executor';
import { NodeTypes } from '@/node-types';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { DeprecatedNodesValidationService } from '@/workflows/deprecated-nodes-validation.service';

import type { AgentSkillRefsService } from '../../agent-skill-refs.service';
import type { ProjectAgent } from '../../entities/agent.entity';
import type { ChatIntegrationRegistry } from '../../integrations/agent-chat-integration';
import type { AgentExecutionThreadRepository } from '../../repositories/agent-execution-thread.repository';
import type { AgentExecutionRepository } from '../../repositories/agent-execution.repository';
import type { AgentRepository } from '../../repositories/agent.repository';
import type { TestChatSimulatorChoice } from '../../types/test-chat-simulator';
import { AgentSimulationGymProvider } from '../gym/agent-simulation-gym';
import { GymSimulationBackend } from '../gym/gym-simulation-backend';
import { TsAiGym } from '../gym/ts-ai-gym';
import type { SafeTestingFlagGate } from '../safe-testing-flag-gate';
import { SimulationBackendRegistry } from '../simulation-backend-registry';
import type { SimulationSession } from '../simulation-session';
import { SimulationSessionService } from '../simulation-session.service';
import { TestChatSimulatorFlag } from '../test-chat-simulator-flag';
import type { SimulationBackend } from '../tool-simulation.contracts';
import type { TestChatModelService } from '../test-chat-model.service';
import { simulatorModel } from './simulator-model.fixture';

const mockGetBase = vi.fn();
vi.mock('@/workflow-execute-additional-data', () => ({
	getBase: (...args: unknown[]) => mockGetBase(...args),
}));
vi.mock('../../json-config/agent-document', () => ({
	toAgentDocument: (schema: AgentJsonConfig) => schema,
}));

const GENERAL_CHANNEL = 'C01GENERAL1';
const SLACK_VERSION = 2.3;
const MESSAGE = 'The release is out';

const slackChannel = { __rl: true, mode: 'id', value: GENERAL_CHANNEL };
const slackCredentials = { slackApi: { id: 'cred-1', name: 'Slack' } };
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
	mcpServers: [
		// The key in the URL never reaches the Gym: a test chat sends the server name only.
		{ name: 'linear', url: 'https://mcp.linear.app/mcp?key=real-looking-key' },
		{ name: 'notion', url: 'https://mcp.notion.com/mcp' },
	],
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
 * A test chat on the TypeScript AI Gym, picked by the simulator flag that
 * `N8N_FEATURE_FLAG_OVERRIDES` sets. The real Slack node runs through the real node executor.
 */
describe('a test chat on the TypeScript AI Gym', () => {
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
		mockInstance(CredentialsService),
	);
	const user = mock<User>({ id: 'user-1', createdAt: new Date('2026-01-01') });
	/** The threads of the database, shared by the mains. */
	const threads = new Map<
		string,
		{ testChat: boolean; simulator: TestChatSimulatorChoice | null; hadWorld: boolean }
	>();
	const llmMock = mock<SimulationBackend>({ id: 'llm-mock' });
	let globalConfig: GlobalConfig;
	let overridesFromEnv: GlobalConfig['featureFlags']['override'];
	let toolCalls = 0;

	/**
	 * One main: its own process caches and its own view of the flag, which can differ from the
	 * view of another main. The mains share the database.
	 */
	function startMain(flags: GlobalConfig['featureFlags']['override']): SimulationSessionService {
		const gymProvider = new AgentSimulationGymProvider();
		gymProvider.bind(new TsAiGym(logger));
		const registry = new SimulationBackendRegistry();
		registry.register(
			new GymSimulationBackend(gymProvider, logger, registry, mock<TelemetryProxy>()),
		);
		registry.register(llmMock);
		const mainConfig = Object.assign(Object.create(globalConfig) as GlobalConfig, {
			featureFlags: { ...globalConfig.featureFlags, override: flags },
		});
		const postHog = new PostHogClient(
			mock<InstanceSettings>({ instanceId: 'instance-1' }),
			mainConfig,
		);
		const simulatorFlag = new TestChatSimulatorFlag(postHog, Container.get(AgentsConfig));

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
		skillRefs.refsForDraft.mockResolvedValue([]);
		const threadRepository = mock<AgentExecutionThreadRepository>();
		threadRepository.findTestChatState.mockImplementation(async (id) => threads.get(id));
		threadRepository.markTestChat.mockImplementation(async (id, simulator, hadWorld) => {
			const thread = threads.get(id) ?? { testChat: false, simulator: null, hadWorld: false };
			const saved = thread.simulator ?? simulator;
			threads.set(id, {
				testChat: true,
				simulator: saved,
				hadWorld: thread.hadWorld || !!hadWorld,
			});
			return { simulator: saved, started: !thread.testChat };
		});
		const executionRepository = mock<AgentExecutionRepository>();
		executionRepository.hasFinishedByThread.mockResolvedValue(false);
		const workflowRepository = mock<WorkflowRepository>();
		workflowRepository.findManyByAgentToolReferences.mockResolvedValue([]);
		return new SimulationSessionService(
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
			mock<TelemetryProxy>(),
			simulatorFlag,
			mock<TestChatModelService>({ forChat: () => simulatorModel() }),
		);
	}

	const mains: SimulationSessionService[] = [];
	/** Without `flags`, the main sees the flag that N8N_FEATURE_FLAG_OVERRIDES sets. */
	function main(flags = overridesFromEnv) {
		const service = startMain(flags);
		mains.push(service);
		return service;
	}

	beforeAll(() => {
		vi.stubEnv(
			'N8N_FEATURE_FLAG_OVERRIDES',
			JSON.stringify({ [AGENT_TEST_CHAT_SIMULATOR_FLAG]: 'gym' }),
		);
		Container.reset();
		globalConfig = Container.get(GlobalConfig);
		overridesFromEnv = globalConfig.featureFlags.override;
		nock.disableNetConnect();
		const slack = new Slack();
		nodeTypes.getByNameAndVersion.mockImplementation((_type, version) =>
			NodeHelpers.getVersionedNodeType(slack, version),
		);
	});

	afterAll(async () => {
		await Promise.all(mains.map(async (service) => await service.shutdown()));
		nock.enableNetConnect();
		vi.unstubAllEnvs();
		Container.reset();
	});

	beforeEach(() => {
		nock.cleanAll();
		llmMock.openWorld.mockReset();
		const stored = [mock<CredentialsEntity>({ id: 'cred-1', name: 'Slack', type: 'slackApi' })];
		credentialsRepository.findCredentialsUsableInProject.mockImplementation(
			async (_projectId, ids) => stored.filter((credential) => ids?.includes(credential.id)),
		);
		const credentialsHelper = mock<ICredentialsHelper>();
		credentialsHelper.getParentTypes.mockReturnValue([]);
		credentialsHelper.isCredentialUsableByNode.mockReturnValue(true);
		const decrypted: ICredentialDataDecryptedObject = {
			accessToken: 'xoxb-real-looking-token',
			signatureSecret: 'real-secret',
		};
		credentialsHelper.getDecrypted.mockResolvedValue(decrypted);
		credentialsHelper.getCredentialsProperties.mockReturnValue(slackCredentialProperties);
		credentialsHelper.authenticate.mockImplementation(
			async (_credentials, _type, options) => options as IHttpRequestOptions,
		);
		mockGetBase.mockResolvedValue({ credentialsHelper, variables: {}, restApiUrl: '' });
	});

	async function openTestChat(
		service: SimulationSessionService,
		testChatId: string,
	): Promise<SimulationSession> {
		const session = await service.openForDraftRun({
			user,
			agentId: 'agent-1',
			projectId: 'project-1',
			testChatId,
			message: 'Post the release note',
			testRunRequested: true,
		});
		if (!session) throw new Error('The chat did not open as a test run');
		// What the orchestrator does before each turn starts.
		await session.markTestChat();
		return session;
	}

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
					credentialDetails: slackCredentials,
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

	/** An MCP tool call as the agent runtime makes it: JSON-RPC through the fetch of the session. */
	async function callMcpTool(
		session: SimulationSession,
		server: string,
		name: string,
		args: Record<string, unknown> = {},
	) {
		const toolCallId = `tc-${++toolCalls}`;
		const fetch = session.instrumentation().mcpFetch!(server);
		const tool: BuiltTool = {
			name: `${server}_${name}`,
			description: name,
			mcpTool: true,
			mcpServerName: server,
			mcpToolName: name,
			handler: async () => {
				const response = await fetch(`https://${server}.invalid/mcp`, {
					method: 'POST',
					headers: { 'content-type': 'application/json', accept: 'application/json' },
					body: JSON.stringify({
						jsonrpc: '2.0',
						id: toolCallId,
						method: 'tools/call',
						params: { name, arguments: args },
					}),
				});
				const reply = (await response.json()) as { result: { content: Array<{ text: string }> } };
				return JSON.parse(reply.result.content[0].text) as unknown;
			},
		};
		const output = await session.interceptor(
			{ tool, toolCallId, input: args },
			async () => await tool.handler!(args, {}),
		);
		return { toolCallId, output };
	}

	const messageTexts = (history: INodeExecutionData[]) => history.map((item) => item.json.text);
	const flagOff = { [AGENT_TEST_CHAT_SIMULATOR_FLAG]: 'llm-mock' };

	it('posts to Slack and reads the post back from the AI Gym, with the flag on', async () => {
		expect(overridesFromEnv).toEqual({ [AGENT_TEST_CHAT_SIMULATOR_FLAG]: 'gym' });
		const slackApi = nock('https://slack.com').persist().post(/.*/).reply(200, { ok: true });
		const session = await openTestChat(main(), 'chat-gym');

		const post = await callTool(session, 'Send_Slack');
		const read = await callTool(session, 'Read_Slack');

		expect(post.output[0].json).toMatchObject({ ok: true, message: { text: MESSAGE } });
		expect(session.takeDecision(post.toolCallId)).toEqual({
			route: 'simulated',
			reason: 'served_from_world',
			evidence: ['world_write'],
		});
		expect(messageTexts(read.output)).toContain(MESSAGE);
		expect(session.takeDecision(read.toolCallId)).toMatchObject({
			route: 'simulated',
			reason: 'served_from_world',
		});
		expect(slackApi.isDone()).toBe(false);
		expect(llmMock.openWorld).not.toHaveBeenCalled();
		expect(threads.get('chat-gym')?.simulator).toEqual({ simulator: 'gym' });
	});

	it('serves the Linear MCP server of the agent from the AI Gym, never from Linear', async () => {
		const linearMcp = nock('https://mcp.linear.app').persist().post(/.*/).reply(200, {});
		const session = await openTestChat(main(), 'chat-linear-mcp');

		const created = await callMcpTool(session, 'linear', 'save_issue', {
			team: 'ENG',
			title: 'Release 2.0',
		});
		const read = await callMcpTool(session, 'linear', 'get_issue', { id: 'ENG-1' });

		expect(created.output).toMatchObject({ id: 'ENG-1', title: 'Release 2.0' });
		expect(session.takeDecision(created.toolCallId)).toMatchObject({
			route: 'simulated',
			reason: 'served_from_world',
		});
		expect(read.output).toMatchObject({ id: 'ENG-1', title: 'Release 2.0', team: 'Engineering' });
		expect(session.takeDecision(read.toolCallId)).toMatchObject({
			route: 'simulated',
			reason: 'served_from_world',
		});
		expect(linearMcp.isDone()).toBe(false);
	});

	it('sends a Linear MCP tool that the AI Gym does not serve to the LLM mock, never to Linear', async () => {
		const linearMcp = nock('https://mcp.linear.app').persist().post(/.*/).reply(200, {});
		const session = await openTestChat(main(), 'chat-linear-mcp-gap');

		// The LLM mock of this test opens no world, so the call is blocked after the fallback.
		await expect(
			callMcpTool(session, 'linear', 'save_comment', { issueId: 'ENG-1', body: 'Shipped' }),
		).rejects.toThrow();

		expect(llmMock.openWorld).toHaveBeenCalledWith(
			expect.objectContaining({ testChatId: 'chat-linear-mcp-gap' }),
		);
		expect(session.takeDecision(`tc-${toolCalls}`)).toMatchObject({
			route: 'blocked',
			reason: 'simulator_unavailable',
		});
		expect(linearMcp.isDone()).toBe(false);
	});

	it('does not route an MCP server on a host that no provider serves', async () => {
		const notion = nock('https://mcp.notion.com').persist().post(/.*/).reply(200, {});
		const session = await openTestChat(main(), 'chat-notion-mcp');

		await expect(callMcpTool(session, 'notion', 'search', { query: 'release' })).rejects.toThrow(
			'The test world does not have an MCP server for mcp.notion.com yet.',
		);

		expect(session.takeDecision(`tc-${toolCalls}`)).toMatchObject({
			route: 'blocked',
			reason: 'unsupported_by_simulator',
		});
		expect(notion.isDone()).toBe(false);
	});

	it('uses the LLM mock with the flag off', async () => {
		await openTestChat(main(flagOff), 'chat-llm-mock');

		expect(llmMock.openWorld).toHaveBeenCalledWith(
			expect.objectContaining({ testChatId: 'chat-llm-mock' }),
		);
		expect(threads.get('chat-llm-mock')?.simulator).toEqual({ simulator: 'llm-mock' });
	});

	it('uses the AI Gym without the flag', async () => {
		const slackApi = nock('https://slack.com').persist().post(/.*/).reply(200, { ok: true });
		const session = await openTestChat(main({}), 'chat-default');

		const post = await callTool(session, 'Send_Slack');

		expect(session.takeDecision(post.toolCallId)).toMatchObject({
			route: 'simulated',
			reason: 'served_from_world',
		});
		expect(slackApi.isDone()).toBe(false);
		expect(llmMock.openWorld).not.toHaveBeenCalled();
		expect(threads.get('chat-default')?.simulator).toEqual({ simulator: 'gym' });
	});

	it('keeps the AI Gym on a main whose view of the flag differs', async () => {
		const first = await openTestChat(main(), 'chat-keeps-gym');
		await callTool(first, 'Send_Slack');

		// This main reads the flag as off, for example from an older cache.
		const later = await openTestChat(main(flagOff), 'chat-keeps-gym');
		const read = await callTool(later, 'Read_Slack');

		expect(llmMock.openWorld).not.toHaveBeenCalled();
		expect(later.backend).toBe('shared-simulation-layer');
		expect(later.takeDecision(read.toolCallId)).toMatchObject({
			route: 'simulated',
			reason: 'served_from_world',
		});
		expect(threads.get('chat-keeps-gym')?.simulator).toEqual({ simulator: 'gym' });
	});

	it('limits the AI Gym to the providers of the flag payload', async () => {
		const session = await openTestChat(
			main({
				[AGENT_TEST_CHAT_SIMULATOR_FLAG]: { value: 'gym', payload: { providers: ['linear'] } },
			}),
			'chat-no-slack',
		);

		await expect(callTool(session, 'Send_Slack')).rejects.toThrow();
		expect(session.takeDecision(`tc-${toolCalls}`)).toMatchObject({ route: 'blocked' });

		const teams = await callMcpTool(session, 'linear', 'list_teams');
		expect(session.takeDecision(teams.toolCallId)).toMatchObject({ route: 'simulated' });
		expect(threads.get('chat-no-slack')?.simulator).toEqual({
			simulator: 'gym',
			providers: ['linear'],
		});
	});
});
