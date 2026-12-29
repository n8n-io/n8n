import type { Agent as RuntimeAgent, BuiltTool } from '@n8n/agents';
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
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import nock from 'nock';
import type { InstanceSettings } from 'n8n-core';
import { Slack } from 'n8n-nodes-base/dist/nodes/Slack/Slack.node';
import type {
	ICredentialsHelper,
	IExecuteFunctions,
	IHttpRequestOptions,
	INodeExecutionData,
	INodeProperties,
	INodeType,
	IWorkflowExecuteAdditionalData,
} from 'n8n-workflow';
import { NodeHelpers } from 'n8n-workflow';
import type { Mock } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { EphemeralNodeExecutor } from '@/node-execution/ephemeral-node-executor';
import { CredentialsService } from '@/credentials/credentials.service';
import { NodeTypes } from '@/node-types';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { DeprecatedNodesValidationService } from '@/workflows/deprecated-nodes-validation.service';

import type { AgentRuntime, AgentRuntimeLoaderService } from '../../agent-runtime-loader.service';
import type { AgentExecutionOrchestratorService } from '../../agent-execution-orchestrator.service';
import type { AgentExecutionService } from '../../agent-execution.service';
import type { AgentSkillRefsService } from '../../agent-skill-refs.service';
import { AgentTestRunService } from '../../agent-test-run.service';
import type { AgentValidationService } from '../../agent-validation.service';
import type { ProjectAgent } from '../../entities/agent.entity';
import type { ChatIntegrationRegistry } from '../../integrations/agent-chat-integration';
import type { N8NCheckpointStorage } from '../../integrations/n8n-checkpoint-storage';
import type {
	AgentExecutionThreadRepository,
	TestChatState,
} from '../../repositories/agent-execution-thread.repository';
import type { AgentExecutionRepository } from '../../repositories/agent-execution.repository';
import type { AgentRepository } from '../../repositories/agent.repository';
import { AgentSimulationGymProvider } from '../gym/agent-simulation-gym';
import { GymSimulationBackend, LLM_MOCK_CALL_TIMEOUT_MS } from '../gym/gym-simulation-backend';
import { TsAiGym } from '../gym/ts-ai-gym';
import { HeldActionCommitService } from '../held-action-commit.service';
import type { SafeTestingFlagGate } from '../safe-testing-flag-gate';
import { SimulationBackendRegistry } from '../simulation-backend-registry';
import { SIMULATED_REVIEW_DETAIL, type SimulationSession } from '../simulation-session';
import {
	HELD_ACTIONS_MAX_SESSION_LIFETIME_MS,
	IDLE_SESSION_TTL_MS,
	LOST_WORLD_DETAILS,
	SAVE_LOST_DETAIL,
	SimulationSessionService,
	TEST_CHAT_BUSY,
	type WorldStoreLimits,
} from '../simulation-session.service';
import { InMemorySimulationWorldStore, type SimulationWorldStore } from '../simulation-world-store';
import { TestChatSimulatorFlag } from '../test-chat-simulator-flag';
import type { SimulationBackend } from '../tool-simulation.contracts';
import type { TestChatModelService } from '../test-chat-model.service';
import { simulatorModel } from './simulator-model.fixture';

const GENERAL_CHANNEL = 'C01GENERAL1';
const SLACK_VERSION = 2.3;
const MESSAGE = 'The release is out';

/** A node of a service that the TypeScript AI Gym does not have. */
const UNKNOWN_NODE_TYPE = 'n8n-nodes-base.acmeCrm';
const unknownNode: INodeType = {
	description: {
		displayName: 'Acme CRM',
		name: 'acmeCrm',
		group: ['transform'],
		version: 1,
		description: '',
		defaults: { name: 'Acme CRM' },
		inputs: ['main'],
		outputs: ['main'],
		usableAsTool: true,
		properties: [],
	},
	async execute(this: IExecuteFunctions) {
		const body: unknown = await this.helpers.httpRequest({
			method: 'GET',
			url: 'https://api.acme-crm.example/contacts',
			json: true,
		});
		return [[{ json: body as INodeExecutionData['json'] }]];
	},
};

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
	Find_Contact: {
		nodeType: UNKNOWN_NODE_TYPE,
		nodeTypeVersion: 1,
		nodeParameters: {},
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

/** One n8n main process: its own TypeScript AI Gym, session cache and commit service. */
interface Main {
	name: string;
	gym: TsAiGym;
	backend: GymSimulationBackend;
	sessions: SimulationSessionService;
	commit: HeldActionCommitService;
	/** The real tool that a commit on this main runs. */
	replay: ReturnType<typeof vi.fn>;
	/** The telemetry of the Gym backend of this main. */
	telemetry: ReturnType<typeof mock<TelemetryProxy>>;
	/** The telemetry of the sessions of this main, which counts the started test chats. */
	sessionTelemetry: ReturnType<typeof mock<TelemetryProxy>>;
	registry: SimulationBackendRegistry;
}

export interface WorldStoreUnderTest {
	/** A new store for each test. The mains of one test share it. */
	create: () => SimulationWorldStore;
	/** A new connection of one main to the store of the test, as each process has its own. */
	connect?: (store: SimulationWorldStore) => SimulationWorldStore;
	/** The time in ms until the saved world of a chat expires. Only for stores that can tell. */
	expiresInMs?: (store: SimulationWorldStore, key: string) => Promise<number | undefined>;
	/** A new store on the clock `now`. Only for stores whose time a test can move. */
	createWithClock?: (now: () => number) => SimulationWorldStore;
}

/** A connection that passes each call to `connection`, except the calls in `overrides`. */
function delegateTo(
	connection: SimulationWorldStore,
	overrides: Partial<SimulationWorldStore>,
): SimulationWorldStore {
	return {
		revision: async (key) => await connection.revision(key),
		load: async (key) => await connection.load(key),
		generation: async (key) => await connection.generation(key),
		save: async (...args) => await connection.save(...args),
		delete: async (...args) => await connection.delete(...args),
		reset: async (...args) => await connection.reset(...args),
		claimAction: async (...args) => await connection.claimAction(...args),
		releaseAction: async (...args) => await connection.releaseAction(...args),
		withChatLock: async (...args) => await connection.withChatLock(...args),
		markSaveLost: async (...args) => await connection.markSaveLost(...args),
		hasSaveLost: async (...args) => await connection.hasSaveLost(...args),
		clearSaveLost: async (...args) => await connection.clearSaveLost(...args),
		...overrides,
	};
}

/**
 * Two mains of a multi-main setup that share the database and a world store. Ports the cases
 * of the multi-main spike (n8n#46758) to the TypeScript AI Gym. Each main runs the production
 * simulation classes with its own Gym, as two processes do. The agent run and the LLM are left
 * out: a turn opens the session as the message queue consumer does, calls the real Slack node
 * through the session, and saves the world as the end of a draft run does.
 *
 * The calling test file mocks `@/workflow-execute-additional-data` with `mockGetBase`,
 * `../../json-config/agent-document` and `@/permissions.ee/check-access`.
 */
export function describeTestChatAcrossMains(
	title: string,
	worldStore: WorldStoreUnderTest,
	mockGetBase: Mock,
): void {
	describe(title, () => {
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
		const threads = new Map<string, TestChatState>();
		const mains: Main[] = [];
		let store: SimulationWorldStore;
		let toolCalls = 0;
		let chats = 0;
		/** The saved draft of the agent, shared by the mains as the database is. */
		let draft: AgentJsonConfig = agentConfig;

		/**
		 * `shared: null` starts a main without a shared store. `wrap` changes the connection of the
		 * main to the store, for example to hold a load. Without `llmMock`, a call that the Gym
		 * cannot serve is blocked.
		 */
		function startMain(
			name: string,
			limits?: WorldStoreLimits,
			shared: SimulationWorldStore | null = store,
			wrap?: (connection: SimulationWorldStore) => SimulationWorldStore,
			llmMock?: SimulationBackend,
		): Main {
			const gym = new TsAiGym(logger);
			const gymProvider = new AgentSimulationGymProvider();
			gymProvider.bind(gym);
			const registry = new SimulationBackendRegistry();
			if (llmMock) registry.register(llmMock);
			const telemetry = mock<TelemetryProxy>();
			const backend = new GymSimulationBackend(gymProvider, logger, registry, telemetry);
			registry.register(backend);
			const simulatorFlag = new TestChatSimulatorFlag(
				new PostHogClient(
					mock<InstanceSettings>({ instanceId: 'instance-1' }),
					Container.get(GlobalConfig),
				),
				Container.get(AgentsConfig),
			);
			const flagGate = mock<SafeTestingFlagGate>();
			flagGate.isEnabled.mockResolvedValue(true);
			const agentRepository = mock<AgentRepository>();
			agentRepository.findByIdAndProjectId.mockImplementation(
				async () =>
					({
						id: 'agent-1',
						schema: draft,
						tools: {},
						integrations: [],
					}) as unknown as ProjectAgent,
			);
			const skillRefs = mock<AgentSkillRefsService>();
			skillRefs.refsForDraft.mockResolvedValue([]);
			const threadRepository = mock<AgentExecutionThreadRepository>();
			threadRepository.findTestChatState.mockImplementation(async (id) => threads.get(id));
			threadRepository.markTestChat.mockImplementation(async (id, simulator, hadWorld) => {
				const thread = threads.get(id);
				const saved = thread?.simulator ?? simulator;
				threads.set(id, {
					testChat: true,
					simulator: saved,
					hadWorld: thread?.hadWorld === true || hadWorld === true,
				});
				return { simulator: saved, started: thread?.testChat !== true };
			});
			const executionRepository = mock<AgentExecutionRepository>();
			executionRepository.hasFinishedByThread.mockResolvedValue(false);
			const workflowRepository = mock<WorkflowRepository>();
			workflowRepository.findManyByAgentToolReferences.mockResolvedValue([]);
			const sessionTelemetry = mock<TelemetryProxy>();
			const sessions = new SimulationSessionService(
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
				sessionTelemetry,
				simulatorFlag,
				mock<TestChatModelService>({ forChat: () => simulatorModel() }),
			);
			const connected = shared && worldStore.connect ? worldStore.connect(shared) : shared;
			sessions.useWorldStore(
				connected && wrap ? wrap(connected) : (connected ?? undefined),
				limits,
			);
			// The replay runs the real draft runtime. Here it is a Send_Slack tool that sends nothing.
			const replay = vi.fn(async () => ({ ok: true }));
			const runtimeLoader = mock<AgentRuntimeLoaderService>();
			const agent = {
				declaredTools: [{ name: 'Send_Slack', description: '', handler: replay }],
				listMcpTools: async () => [],
			} as unknown as RuntimeAgent;
			runtimeLoader.loadRuntime.mockResolvedValue(
				mock<AgentRuntime>({ agent, toolGuardrails: [], toolRegistry: new Map() }),
			);
			runtimeLoader.closeRuntime.mockResolvedValue(undefined);
			const main = {
				name,
				gym,
				backend,
				sessions,
				commit: new HeldActionCommitService(
					logger,
					sessions,
					runtimeLoader,
					mock<TelemetryProxy>(),
				),
				replay,
				telemetry,
				sessionTelemetry,
				registry,
			};
			mains.push(main);
			return main;
		}

		beforeAll(() => {
			vi.stubEnv(
				'N8N_FEATURE_FLAG_OVERRIDES',
				JSON.stringify({ [AGENT_TEST_CHAT_SIMULATOR_FLAG]: 'gym' }),
			);
			Container.reset();
			nock.disableNetConnect();
			const slack = new Slack();
			nodeTypes.getByNameAndVersion.mockImplementation((type, version) =>
				type === UNKNOWN_NODE_TYPE ? unknownNode : NodeHelpers.getVersionedNodeType(slack, version),
			);
		});

		afterAll(async () => {
			// Close the worlds of a main before its Gym, in the shutdown order of a process.
			for (const main of mains) {
				await main.sessions.shutdown();
				await main.gym.shutdown();
			}
			nock.enableNetConnect();
			vi.unstubAllEnvs();
			Container.reset();
		});

		beforeEach(() => {
			store = worldStore.create();
			draft = agentConfig;
			const stored = [mock<CredentialsEntity>({ id: 'cred-1', name: 'Slack', type: 'slackApi' })];
			credentialsRepository.findCredentialsUsableInProject.mockImplementation(
				async (_projectId, ids) => stored.filter((credential) => ids?.includes(credential.id)),
			);
			const credentialsHelper = mock<ICredentialsHelper>();
			credentialsHelper.getParentTypes.mockReturnValue([]);
			credentialsHelper.isCredentialUsableByNode.mockReturnValue(true);
			credentialsHelper.getDecrypted.mockResolvedValue({
				accessToken: 'xoxb-real-looking-token',
				signatureSecret: 'real-secret',
			});
			credentialsHelper.getCredentialsProperties.mockReturnValue(slackCredentialProperties);
			credentialsHelper.authenticate.mockImplementation(
				async (_credentials, _type, options) => options as IHttpRequestOptions,
			);
			mockGetBase.mockResolvedValue({ credentialsHelper, variables: {}, restApiUrl: '' });
		});

		const newTestChat = () => `chat-${++chats}`;
		const keyOf = (testChatId: string) => `user-1:project-1:agent-1:${testChatId}`;

		/** The part of a turn that the simulation sees: open the session, then mark the chat. */
		async function startTurn(main: Main, testChatId: string): Promise<SimulationSession> {
			const session = await main.sessions.openForDraftRun({
				user,
				agentId: 'agent-1',
				projectId: 'project-1',
				testChatId,
				message: 'Post the release note',
				testRunRequested: true,
			});
			if (!session) throw new Error(`The turn on ${main.name} did not open as a test run`);
			await session.markTestChat();
			return session;
		}

		/** Runs one node tool as the agent runtime does, and returns its output items. */
		async function callTool(
			session: SimulationSession,
			name: ToolName,
			toolCallId = `tc-${++toolCalls}`,
		) {
			const node = nodeTools[name];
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
						...(node.nodeType === UNKNOWN_NODE_TYPE ? {} : { credentialDetails: slackCredentials }),
						configureAdditionalData: (additionalData: IWorkflowExecuteAdditionalData) =>
							session.instrumentation().configureToolAdditionalData?.(additionalData, {
								toolName: name,
								toolKind: 'node',
							}),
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

		/** A whole turn: opens the session, calls the tool, and saves the world as a draft run does. */
		async function turn(main: Main, testChatId: string, name: ToolName) {
			const session = await startTurn(main, testChatId);
			const call = await callTool(session, name);
			await session.saveWorld();
			return { session, ...call };
		}

		const messageTexts = (items: INodeExecutionData[]) => items.map((item) => item.json.text);

		async function commitOn(main: Main, testChatId: string, actionIds: string[]) {
			return await main.commit.commitHeldActions({
				agentId: 'agent-1',
				projectId: 'project-1',
				user,
				testChatId,
				actionIds,
			});
		}

		/** The reset route on one main, and its relay to each main. */
		async function reset(testChatId: string, mainsOfChat: Main[]) {
			const chat = { userId: user.id, projectId: 'project-1', agentId: 'agent-1', testChatId };
			await mainsOfChat[0].sessions.clearSavedWorld(chat);
			for (const main of mainsOfChat) main.sessions.resetForTestChat(chat);
		}

		describe('on one main (the baseline)', () => {
			it('shows the write of turn 1 to turn 2, and runs the held action', async () => {
				const mainA = startMain('main-a');
				const testChatId = newTestChat();
				const post = await turn(mainA, testChatId, 'Send_Slack');

				const read = await turn(mainA, testChatId, 'Read_Slack');

				expect(read.session).toBe(post.session);
				expect(messageTexts(read.output)).toContain(MESSAGE);
				await expect(commitOn(mainA, testChatId, [post.toolCallId])).resolves.toMatchObject({
					results: [{ actionId: post.toolCallId, status: 'done' }],
				});
			});
		});

		describe('when another main runs the next turn', () => {
			it('shows the write of turn 1 to turn 2 on the other main', async () => {
				const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
				const testChatId = newTestChat();
				const post = await turn(mainA, testChatId, 'Send_Slack');

				const read = await turn(mainB, testChatId, 'Read_Slack');

				expect(read.session.worldId).toBe(post.session.worldId);
				expect(messageTexts(read.output)).toContain(MESSAGE);
				expect(read.session.listHeldActions().map((action) => action.actionId)).toEqual([
					post.toolCallId,
				]);
			});

			it('gives the restored world the chat input that the world got when it opened', async () => {
				const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
				const opened = vi.spyOn(mainA.backend, 'openWorld');
				const restored = vi.spyOn(mainB.backend, 'restoreWorld');
				const testChatId = newTestChat();
				await turn(mainA, testChatId, 'Send_Slack');

				await turn(mainB, testChatId, 'Read_Slack');

				expect(restored).toHaveBeenCalledTimes(1);
				const [openInput] = opened.mock.calls[0];
				expect(openInput).toMatchObject({
					ownerId: user.id,
					testChatId,
					agent: { name: 'Release bot', tools: expect.arrayContaining([expect.anything()]) },
					firstMessage: 'Post the release note',
				});
				// Each main makes its own model. The rest is the same input.
				expect(restored.mock.calls[0][2]).toEqual({ ...openInput, model: expect.anything() });
			});

			it('gives a world that a commit restores the first message of the chat', async () => {
				const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
				const restored = vi.spyOn(mainB.backend, 'restoreWorld');
				const testChatId = newTestChat();
				const post = await turn(mainA, testChatId, 'Send_Slack');

				// A commit has no turn message. The restored world gets the message the chat started with.
				await commitOn(mainB, testChatId, [post.toolCallId]);

				expect(restored).toHaveBeenCalledTimes(1);
				expect(restored.mock.calls[0][2]).toMatchObject({ firstMessage: 'Post the release note' });
			});

			it('asks the LLM mock for a tool of a restored world that the Gym does not have, and records it once', async () => {
				const world = {
					worldId: 'llm-mock-1',
					backend: 'llm-mock' as const,
					handleRequest: vi.fn(async () => ({
						outcome: 'served' as const,
						source: 'made_up' as const,
						status: 200,
						body: { name: 'Ada Lovelace' },
					})),
				};
				const llmMock = mock<SimulationBackend>({ id: 'llm-mock' });
				llmMock.describeTools.mockImplementation(async (agent) =>
					agent.tools.map((tool) => ({
						toolName: tool.toolName,
						kind: tool.kind,
						testability: 'simulated' as const,
					})),
				);
				llmMock.openWorld.mockResolvedValue(world);
				const [mainA, mainB] = [
					startMain('main-a'),
					startMain('main-b', undefined, store, undefined, llmMock),
				];
				const testChatId = newTestChat();
				await turn(mainA, testChatId, 'Send_Slack');

				const find = await turn(mainB, testChatId, 'Find_Contact');

				expect(find.output).toEqual([{ json: { name: 'Ada Lovelace' } }]);
				expect(world.handleRequest).toHaveBeenCalledTimes(1);
				expect(llmMock.openWorld).toHaveBeenCalledWith(
					expect.objectContaining({ testChatId, firstMessage: 'Post the release note' }),
				);
				expect(mainB.telemetry.track).toHaveBeenCalledTimes(1);
				expect(mainB.telemetry.track).toHaveBeenCalledWith(
					TELEMETRY_EVENT.AGENTS.AGENT_TEST_REQUEST_SIMULATED,
					expect.objectContaining({
						served_by: 'llm-mock',
						fallback_reason: 'gym_unsupported_tool',
						node_type: UNKNOWN_NODE_TYPE,
					}),
				);
			});

			it('saves the world of a turn whose LLM mock world does not open in time, without that world', async () => {
				const llmMock = mock<SimulationBackend>({ id: 'llm-mock' });
				llmMock.describeTools.mockImplementation(async (agent) =>
					agent.tools.map((tool) => ({
						toolName: tool.toolName,
						kind: tool.kind,
						testability: 'simulated' as const,
					})),
				);
				// The scenario seed of the LLM mock never comes.
				llmMock.openWorld.mockReturnValue(new Promise(() => {}));
				const [mainA, mainB] = [
					startMain('main-a', undefined, store, undefined, llmMock),
					startMain('main-b'),
				];
				const testChatId = newTestChat();
				const session = await startTurn(mainA, testChatId);
				const post = await callTool(session, 'Send_Slack');
				vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
				try {
					const find = callTool(session, 'Find_Contact').catch(() => undefined);
					await vi.waitFor(() => expect(llmMock.openWorld).toHaveBeenCalled());
					await vi.advanceTimersByTimeAsync(LLM_MOCK_CALL_TIMEOUT_MS);
					await find;

					// The end of the turn: no call waits for the LLM mock world, so it stopped and the save
					// does not wait for it. The test fails on its time limit when the save waits.
					expect(llmMock.openWorld.mock.calls[0][0].signal?.aborted).toBe(true);
					await session.saveWorld();
				} finally {
					vi.useRealTimers();
				}

				// The next turn on another main gets the Gym world of the turn, with its held action.
				const read = await turn(mainB, testChatId, 'Read_Slack');

				expect(read.session.worldId).toBe(session.worldId);
				expect(messageTexts(read.output)).toContain(MESSAGE);
				expect(read.session.listHeldActions().map((action) => action.actionId)).toEqual([
					post.toolCallId,
				]);
			});

			it('shows the writes of earlier turns to turn 3, whichever main runs each turn', async () => {
				const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
				const testChatId = newTestChat();
				await turn(mainA, testChatId, 'Send_Slack');
				await turn(mainB, testChatId, 'Send_Slack');

				// Main A holds the world of turn 1. It must take the newer world of turn 2.
				const read = await turn(mainA, testChatId, 'Read_Slack');

				expect(messageTexts(read.output)).toEqual([MESSAGE, MESSAGE]);
			});

			it('runs the held actions of turn 1 from the other main, once', async () => {
				const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
				const testChatId = newTestChat();
				const post = await turn(mainA, testChatId, 'Send_Slack');

				const onB = await commitOn(mainB, testChatId, [post.toolCallId]);
				const onA = await commitOn(mainA, testChatId, [post.toolCallId]);

				expect(onB.results).toEqual([
					{ actionId: post.toolCallId, toolName: 'Send_Slack', status: 'done' },
				]);
				expect(onA.results).toEqual([
					{ actionId: post.toolCallId, toolName: 'Send_Slack', status: 'already_committed' },
				]);
				expect(mainB.replay).toHaveBeenCalledTimes(1);
				expect(mainA.replay).not.toHaveBeenCalled();
			});

			it('says that a review was simulated when another main resumes the call', async () => {
				const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
				const testChatId = newTestChat();
				// The guardrail flags the call on main A. The call then waits for the user to confirm.
				const waiting = await startTurn(mainA, testChatId);
				waiting.instrumentation().onReviewSimulated?.('tc-review');
				await waiting.saveWorld();

				const resumed = await startTurn(mainB, testChatId);
				await callTool(resumed, 'Send_Slack', 'tc-review');

				expect(resumed.takeDecision('tc-review')?.detail).toBe(SIMULATED_REVIEW_DETAIL);
			});

			it('replays a held action once when two mains commit it at the same time', async () => {
				const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
				const testChatId = newTestChat();
				const post = await turn(mainA, testChatId, 'Send_Slack');
				// Both mains hold the world before the commits start.
				await turn(mainB, testChatId, 'Read_Slack');
				await turn(mainA, testChatId, 'Read_Slack');

				const results = await Promise.all([
					commitOn(mainA, testChatId, [post.toolCallId]),
					commitOn(mainB, testChatId, [post.toolCallId]),
				]);

				expect(
					results.flatMap((result) => result.results.map((item) => item.status)).sort(),
				).toEqual(['already_committed', 'done']);
				expect(mainA.replay.mock.calls.length + mainB.replay.mock.calls.length).toBe(1);
			});

			it('keeps the restored world and its connection digest for the next turns', async () => {
				const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
				const testChatId = newTestChat();
				const key = keyOf(testChatId);
				const post = await turn(mainA, testChatId, 'Send_Slack');
				const { bindingDigest } = JSON.parse((await store.load(key))!.data) as {
					bindingDigest?: string;
				};

				const restored = await turn(mainB, testChatId, 'Read_Slack');
				const next = await turn(mainB, testChatId, 'Read_Slack');

				expect(next.session).toBe(restored.session);
				expect(next.session.worldId).toBe(post.session.worldId);
				expect(messageTexts(next.output)).toContain(MESSAGE);
				expect(bindingDigest).toMatch(/^[0-9a-f]{64}$/);
				expect(JSON.parse((await store.load(key))!.data)).toMatchObject({
					worldId: post.session.worldId,
					bindingDigest,
				});
			});

			it('starts a new world when the connections of the draft changed since the save', async () => {
				const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
				const testChatId = newTestChat();
				const key = keyOf(testChatId);
				const post = await turn(mainA, testChatId, 'Send_Slack');
				const before = JSON.parse((await store.load(key))!.data) as { bindingDigest?: string };
				draft = {
					...agentConfig,
					mcpServers: [{ name: 'tracker', url: 'https://mcp.example.com/mcp' }],
				} as AgentJsonConfig;

				const read = await turn(mainB, testChatId, 'Read_Slack');

				expect(read.session.worldId).not.toBe(post.session.worldId);
				expect(messageTexts(read.output)).not.toContain(MESSAGE);
				// A change that the user made is not a lost world.
				expect(read.session.takeDecision(read.toolCallId)?.detail).toBeUndefined();
				// The new world took the place of the saved world, with the digest of the new connections.
				const after = JSON.parse((await store.load(key))!.data) as {
					worldId: string;
					bindingDigest?: string;
				};
				expect(after.worldId).toBe(read.session.worldId);
				expect(after.bindingDigest).toMatch(/^[0-9a-f]{64}$/);
				expect(after.bindingDigest).not.toBe(before.bindingDigest);
			});
		});

		it('clears the world on each main when one main relays a reset', async () => {
			const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
			const testChatId = newTestChat();
			const onA = await turn(mainA, testChatId, 'Send_Slack');
			const onB = await turn(mainB, testChatId, 'Send_Slack');

			await reset(testChatId, [mainA, mainB]);

			for (const [main, before] of [
				[mainA, onA],
				[mainB, onB],
			] as const) {
				const after = await turn(main, testChatId, 'Read_Slack');
				expect(after.session.worldId, main.name).not.toBe(before.session.worldId);
				expect(messageTexts(after.output), main.name).not.toContain(MESSAGE);
			}
		});

		it('opens a new world when the saved world has another format', async () => {
			const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
			const testChatId = newTestChat();
			const key = keyOf(testChatId);
			const post = await turn(mainA, testChatId, 'Send_Slack');
			await store.save(
				key,
				'{"format":"other","version":9}',
				await store.revision(key),
				60_000,
				await store.generation(key),
			);

			const read = await turn(mainB, testChatId, 'Read_Slack');

			expect(read.session.worldId).not.toBe(post.session.worldId);
			expect(messageTexts(read.output)).not.toContain(MESSAGE);
			expect(logger.warn).toHaveBeenCalledWith(
				'[SafeTesting] Failed to restore a simulated world',
				expect.anything(),
			);
			// The unreadable world went, so the new world could take its place.
			const stored = await store.load(key);
			expect(JSON.parse(stored!.data)).toMatchObject({ worldId: read.session.worldId });
		});

		it('runs the saves of one session one at a time, so none is lost', async () => {
			const mainA = startMain('main-a');
			const testChatId = newTestChat();
			const { session } = await turn(mainA, testChatId, 'Send_Slack');
			logger.warn.mockClear();

			await Promise.all([session.saveWorld(), session.saveWorld(), session.saveWorld()]);

			expect(logger.warn).not.toHaveBeenCalled();
			const saved = await store.load(keyOf(testChatId));
			expect(JSON.parse(saved!.data)).toMatchObject({ worldId: session.worldId });
		});

		it('logs a save that cannot find the backend of the world, and does not fail', async () => {
			const mainA = startMain('main-a');
			const testChatId = newTestChat();
			const { session } = await turn(mainA, testChatId, 'Send_Slack');
			const lookup = vi.spyOn(mainA.registry, 'get').mockImplementation(() => {
				throw new Error('Backend lookup failed');
			});
			// The shutdown of the main looks up the backend too.
			onTestFinished(() => lookup.mockRestore());
			logger.warn.mockClear();

			// A save runs in the `finally` of a turn. A throw would replace the error of the turn.
			await expect(session.saveWorld()).resolves.toBeUndefined();

			expect(logger.warn).toHaveBeenCalledWith('[SafeTesting] Failed to save a simulated world', {
				worldId: session.worldId,
				error: 'Backend lookup failed',
			});
			// The next save of the session still runs.
			lookup.mockRestore();
			await callTool(session, 'Send_Slack');
			const before = await store.revision(keyOf(testChatId));
			await session.saveWorld();
			await expect(store.revision(keyOf(testChatId))).resolves.not.toBe(before);
		});

		it('does not bring back a world that a reset cleared during its restore', async () => {
			let gated = false;
			let releaseLoad!: () => void;
			let loading!: () => void;
			const loadStarted = new Promise<void>((resolve) => (loading = resolve));
			/** Holds a load of the store while `gated` is set. */
			const holdLoads = (connection: SimulationWorldStore): SimulationWorldStore =>
				delegateTo(connection, {
					load: async (key) => {
						const loaded = await connection.load(key);
						if (gated) {
							loading();
							await new Promise<void>((resolve) => (releaseLoad = resolve));
						}
						return loaded;
					},
				});
			const mainA = startMain('main-a', {}, store, holdLoads);
			const mainB = startMain('main-b', {}, store, holdLoads);
			const testChatId = newTestChat();
			const post = await turn(mainA, testChatId, 'Send_Slack');

			gated = true;
			const restoring = startTurn(mainB, testChatId);
			await loadStarted;
			await reset(testChatId, [mainA, mainB]);
			gated = false;
			releaseLoad();
			await restoring;

			const after = await turn(mainB, testChatId, 'Read_Slack');
			expect(after.session.worldId).not.toBe(post.session.worldId);
			expect(messageTexts(after.output)).not.toContain(MESSAGE);
		});

		it('keeps the session of a turn that starts while its own save writes', async () => {
			let gated = false;
			let releaseSave!: () => void;
			let saving!: () => void;
			const saveWritten = new Promise<void>((resolve) => (saving = resolve));
			/** Holds the answer of a save, after the write, while `gated` is set. */
			const holdSaves = (connection: SimulationWorldStore): SimulationWorldStore =>
				delegateTo(connection, {
					save: async (...args) => {
						const revision = await connection.save(...args);
						if (gated) {
							saving();
							await new Promise<void>((resolve) => (releaseSave = resolve));
						}
						return revision;
					},
				});
			const mainA = startMain('main-a', {}, store, holdSaves);
			const testChatId = newTestChat();
			const { session } = await turn(mainA, testChatId, 'Send_Slack');

			gated = true;
			const save = session.saveWorld();
			await saveWritten;
			const next = startTurn(mainA, testChatId);
			gated = false;
			releaseSave();
			await save;

			await expect(next).resolves.toBe(session);
		});

		describe('when a reset runs during a save', () => {
			it('does not leave the world of the save behind', async () => {
				let gated = false;
				let release!: () => void;
				let started!: () => void;
				const saveStarted = new Promise<void>((resolve) => (started = resolve));
				/** The next save waits before it writes, while `gated` is set. */
				const holdNextSave = (connection: SimulationWorldStore): SimulationWorldStore =>
					delegateTo(connection, {
						save: async (...args) => {
							if (gated) {
								gated = false;
								started();
								await new Promise<void>((resolve) => (release = resolve));
							}
							return await connection.save(...args);
						},
					});
				const mainA = startMain('main-a', {}, store, holdNextSave);
				const mainB = startMain('main-b');
				const testChatId = newTestChat();
				// The first save of the chat: nothing is saved yet, so no revision protects it.
				const session = await startTurn(mainA, testChatId);
				await callTool(session, 'Send_Slack');

				gated = true;
				const save = session.saveWorld();
				await saveStarted;
				await reset(testChatId, [mainA, mainB]);
				release();
				await save;

				await expect(store.load(keyOf(testChatId))).resolves.toBeUndefined();
				const after = await turn(mainB, testChatId, 'Read_Slack');
				expect(after.session.worldId).not.toBe(session.worldId);
				expect(messageTexts(after.output)).not.toContain(MESSAGE);
			});

			it('refuses the save of a main that the reset relay did not reach yet', async () => {
				const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
				const testChatId = newTestChat();
				const onB = await startTurn(mainB, testChatId);
				await callTool(onB, 'Send_Slack');

				// The route on main A cleared the store. The relay to main B is still on its way.
				await reset(testChatId, [mainA]);
				await onB.saveWorld();

				await expect(store.load(keyOf(testChatId))).resolves.toBeUndefined();
				const after = await turn(mainA, testChatId, 'Read_Slack');
				expect(messageTexts(after.output)).not.toContain(MESSAGE);
			});
		});

		it('drops its copy at once when another main saved the world first', async () => {
			const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
			const testChatId = newTestChat();
			const onA = await startTurn(mainA, testChatId);
			const onB = await turn(mainB, testChatId, 'Send_Slack');
			logger.warn.mockClear();

			await onA.saveWorld();
			await onA.saveWorld();

			const conflicts = logger.warn.mock.calls.filter(([message]) =>
				String(message).includes('Another main saved the test chat world first'),
			);
			expect(conflicts).toHaveLength(1);
			const read = await turn(mainA, testChatId, 'Read_Slack');
			expect(read.session.worldId).toBe(onB.session.worldId);
			expect(messageTexts(read.output)).toContain(MESSAGE);
		});

		it('restores the saved world for a commit on a main that holds a session without a world', async () => {
			const mainA = startMain('main-a', { maxOpenWorlds: 1 });
			const mainB = startMain('main-b');
			const testChatId = newTestChat();
			// Main A is full, so the turn of the chat on main A caches a session without a world.
			await turn(mainA, newTestChat(), 'Send_Slack');
			const worldless = await startTurn(mainA, testChatId);
			expect(worldless.worldId).toBeUndefined();
			const post = await turn(mainB, testChatId, 'Send_Slack');
			mainA.sessions.useWorldStore(store, { maxOpenWorlds: 5 });

			const committed = await commitOn(mainA, testChatId, [post.toolCallId]);

			expect(committed.results).toEqual([
				{ actionId: post.toolCallId, toolName: 'Send_Slack', status: 'done' },
			]);
			expect(mainA.replay).toHaveBeenCalledTimes(1);
		});

		it('gives a commit the world of a turn that opens it at the same time', async () => {
			const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
			const testChatId = newTestChat();
			const owner = { user, projectId: 'project-1', agentId: 'agent-1', testChatId };
			await turn(mainA, testChatId, 'Send_Slack');
			// The restore of the turn fails once, so the turn opens a new world.
			vi.spyOn(mainB.gym, 'importTenant').mockRejectedValueOnce(new Error('import failed'));
			const openTenant = mainB.gym.openTenant.bind(mainB.gym);
			let releaseOpen!: () => void;
			let opening!: () => void;
			const openStarted = new Promise<void>((resolve) => (opening = resolve));
			vi.spyOn(mainB.gym, 'openTenant').mockImplementationOnce(async (id) => {
				opening();
				await new Promise<void>((resolve) => (releaseOpen = resolve));
				return await openTenant(id);
			});

			const turning = startTurn(mainB, testChatId);
			await openStarted;
			const getting = mainB.sessions.getSession(owner);
			releaseOpen();
			const [session, got] = await Promise.all([turning, getting]);

			expect(got).toBe(session);
			await expect(mainB.sessions.getSession(owner)).resolves.toBe(session);
		});

		it('lets a new world replace a saved world that this main failed to restore', async () => {
			const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
			const testChatId = newTestChat();
			const onA = await turn(mainA, testChatId, 'Send_Slack');
			vi.spyOn(mainB.gym, 'importTenant').mockRejectedValue(new Error('import failed'));
			logger.warn.mockClear();

			const onB = await turn(mainB, testChatId, 'Send_Slack');

			expect(onB.session.worldId).not.toBe(onA.session.worldId);
			expect(logger.warn).not.toHaveBeenCalledWith(
				expect.stringContaining('Another main saved the test chat world first'),
				expect.anything(),
			);
			const stored = await store.load(keyOf(testChatId));
			expect(JSON.parse(stored!.data)).toMatchObject({ worldId: onB.session.worldId });
			// The next turn keeps the new world, and the held action of its turn still runs.
			const read = await turn(mainB, testChatId, 'Read_Slack');
			expect(read.session).toBe(onB.session);
			await expect(commitOn(mainB, testChatId, [onB.toolCallId])).resolves.toMatchObject({
				results: [{ actionId: onB.toolCallId, status: 'done' }],
			});
		});

		it('saves the new world after a failed restore when the old saved world is gone', async () => {
			const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
			const testChatId = newTestChat();
			await turn(mainA, testChatId, 'Send_Slack');
			vi.spyOn(mainB.gym, 'importTenant').mockRejectedValue(new Error('import failed'));
			logger.warn.mockClear();

			const onB = await startTurn(mainB, testChatId);
			const post = await callTool(onB, 'Send_Slack');
			// The saved world that main B could not restore leaves the store during the turn.
			await store.delete(keyOf(testChatId));
			await onB.saveWorld();

			expect(logger.warn).not.toHaveBeenCalledWith(
				expect.stringContaining('Another main saved the test chat world first'),
				expect.anything(),
			);
			const stored = await store.load(keyOf(testChatId));
			expect(JSON.parse(stored!.data)).toMatchObject({ worldId: onB.worldId });
			const read = await turn(mainB, testChatId, 'Read_Slack');
			expect(read.session).toBe(onB);
			await expect(commitOn(mainB, testChatId, [post.toolCallId])).resolves.toMatchObject({
				results: [{ actionId: post.toolCallId, status: 'done' }],
			});
		});

		it('keeps the held actions of a restored world when its saved copy leaves the store during the turn', async () => {
			const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
			const testChatId = newTestChat();
			const first = await turn(mainA, testChatId, 'Send_Slack');
			logger.warn.mockClear();

			const onB = await startTurn(mainB, testChatId);
			expect(onB.worldId).toBe(first.session.worldId);
			const post = await callTool(onB, 'Send_Slack');
			// The saved copy that main B restored expires, or main A deletes it, during the turn.
			await store.delete(keyOf(testChatId));
			await onB.saveWorld();

			expect(logger.warn).not.toHaveBeenCalledWith(
				expect.stringContaining('Another main saved the test chat world first'),
				expect.anything(),
			);
			const stored = await store.load(keyOf(testChatId));
			expect(
				JSON.parse(stored!.data).heldActions.map((action: { actionId: string }) => action.actionId),
			).toEqual([first.toolCallId, post.toolCallId]);
			// Main A restores the saved world for the commit, so the held actions of both turns run.
			await expect(
				commitOn(mainA, testChatId, [first.toolCallId, post.toolCallId]),
			).resolves.toMatchObject({
				results: [
					{ actionId: first.toolCallId, status: 'done' },
					{ actionId: post.toolCallId, status: 'done' },
				],
			});
		});

		it('keeps the newer copy of another main over the save of a restored world', async () => {
			const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
			const testChatId = newTestChat();
			await turn(mainA, testChatId, 'Send_Slack');

			const onB = await startTurn(mainB, testChatId);
			const post = await callTool(onB, 'Send_Slack');
			// Main A saves a newer copy during the turn on main B.
			const newer = await turn(mainA, testChatId, 'Send_Slack');
			const revision = await store.revision(keyOf(testChatId));
			logger.warn.mockClear();
			await onB.saveWorld();

			expect(logger.warn).toHaveBeenCalledWith(
				expect.stringContaining('Another main saved the test chat world first'),
				expect.anything(),
			);
			await expect(store.revision(keyOf(testChatId))).resolves.toBe(revision);
			const stored = JSON.parse((await store.load(keyOf(testChatId)))!.data);
			const ids = stored.heldActions.map((action: { actionId: string }) => action.actionId);
			expect(ids).toContain(newer.toolCallId);
			expect(ids).not.toContain(post.toolCallId);
		});

		const { createWithClock } = worldStore;
		it.runIf(createWithClock)(
			'keeps the claim of a replayed action while a saved world still lists it as pending',
			async () => {
				let offset = 0;
				const clocked = createWithClock!(() => Date.now() + offset);
				const mainA = startMain('main-a', {}, clocked);
				const testChatId = newTestChat();
				const owner = { user, projectId: 'project-1', agentId: 'agent-1', testChatId };
				const post = await turn(mainA, testChatId, 'Send_Slack');
				// A commit claimed the replay, and the save of the committed mark was lost.
				await expect(mainA.sessions.claimHeldAction(owner, post.toolCallId)).resolves.toBeDefined();

				// Later saves still list the action as pending, and keep the saved world past the claim.
				offset = HELD_ACTIONS_MAX_SESSION_LIFETIME_MS - 60_000;
				await post.session.saveWorld();
				offset = HELD_ACTIONS_MAX_SESSION_LIFETIME_MS + 60_000;

				await expect(clocked.load(keyOf(testChatId))).resolves.toBeDefined();
				await expect(
					mainA.sessions.claimHeldAction(owner, post.toolCallId),
				).resolves.toBeUndefined();
			},
		);

		it('fails the reset when the store cannot clear the saved world', async () => {
			const failReset = (connection: SimulationWorldStore): SimulationWorldStore =>
				delegateTo(connection, {
					reset: async () => {
						throw new Error('store unavailable');
					},
				});
			const mainA = startMain('main-a', {}, store, failReset);
			const testChatId = newTestChat();
			await turn(mainA, testChatId, 'Send_Slack');

			await expect(
				mainA.sessions.clearSavedWorld({
					userId: user.id,
					projectId: 'project-1',
					agentId: 'agent-1',
					testChatId,
				}),
			).rejects.toThrow('store unavailable');
			await expect(store.load(keyOf(testChatId))).resolves.toBeDefined();
		});

		it('gives back only its own claim of a held action', async () => {
			const mainA = startMain('main-a');
			const owner = { user, projectId: 'project-1', agentId: 'agent-1', testChatId: newTestChat() };

			const first = await mainA.sessions.claimHeldAction(owner, 'tc-x');
			expect(first?.token).toEqual(expect.any(String));
			await expect(mainA.sessions.claimHeldAction(owner, 'tc-x')).resolves.toBeUndefined();
			await mainA.sessions.releaseHeldAction(owner, 'tc-x', first!);
			const second = await mainA.sessions.claimHeldAction(owner, 'tc-x');
			expect(second).toBeDefined();

			// A late release of the first claim keeps the second one.
			await mainA.sessions.releaseHeldAction(owner, 'tc-x', first!);
			await expect(mainA.sessions.claimHeldAction(owner, 'tc-x')).resolves.toBeUndefined();
		});

		it('keeps each world to its main without a shared store', async () => {
			const [mainA, mainB] = [startMain('main-a', {}, null), startMain('main-b', {}, null)];
			const testChatId = newTestChat();
			const post = await turn(mainA, testChatId, 'Send_Slack');

			const read = await turn(mainB, testChatId, 'Read_Slack');

			expect(read.session.worldId).not.toBe(post.session.worldId);
			expect(messageTexts(read.output)).not.toContain(MESSAGE);
		});

		describe('when a test chat loses its world', () => {
			const detailOf = (session: SimulationSession, toolCallId: string) =>
				session.takeDecision(toolCallId)?.detail;
			const lostReasons = (main: Main) =>
				main.telemetry.track.mock.calls
					.map(([, properties]) => properties?.world_lost_reason)
					.filter((reason) => reason !== undefined);
			/** A store that does not answer, as Redis when it is down. */
			const storeDown = (): SimulationWorldStore => {
				const down = async () => await Promise.reject(new Error('Connection is closed.'));
				return {
					revision: down,
					load: down,
					generation: down,
					save: down,
					delete: down,
					reset: down,
					claimAction: down,
					releaseAction: down,
					withChatLock: down,
					markSaveLost: down,
					hasSaveLost: down,
					clearSaveLost: down,
				};
			};

			it('tells the user once when the store of saved worlds does not answer', async () => {
				const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
				const testChatId = newTestChat();
				const post = await turn(mainA, testChatId, 'Send_Slack');
				mainB.sessions.useWorldStore(storeDown());

				const first = await turn(mainB, testChatId, 'Read_Slack');
				const second = await callTool(first.session, 'Read_Slack');
				const nextTurn = await turn(mainB, testChatId, 'Read_Slack');

				expect(detailOf(post.session, post.toolCallId)).toBeUndefined();
				expect(messageTexts(first.output)).not.toContain(MESSAGE);
				expect(detailOf(first.session, first.toolCallId)).toBe(
					LOST_WORLD_DETAILS.world_store_unavailable,
				);
				expect(detailOf(first.session, second.toolCallId)).toBeUndefined();
				expect(nextTurn.session).toBe(first.session);
				expect(detailOf(nextTurn.session, nextTurn.toolCallId)).toBeUndefined();
				expect(lostReasons(mainB)).toEqual(['world_store_unavailable']);
				expect(lostReasons(mainA)).toEqual([]);
			});

			it('tells the user when the saved world expired', async () => {
				let now = Date.now();
				const clocked = new InMemorySimulationWorldStore(() => now);
				const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
				for (const main of [mainA, mainB]) main.sessions.useWorldStore(clocked);
				const testChatId = newTestChat();
				await turn(mainA, testChatId, 'Send_Slack');
				// A world with a held action lives up to the cap of a session.
				now += HELD_ACTIONS_MAX_SESSION_LIFETIME_MS + 1;

				const read = await turn(mainB, testChatId, 'Read_Slack');

				expect(messageTexts(read.output)).not.toContain(MESSAGE);
				expect(detailOf(read.session, read.toolCallId)).toBe(LOST_WORLD_DETAILS.world_missing);
				expect(lostReasons(mainB)).toEqual(['world_missing']);
			});

			it('tells the user when the store evicted the saved world', async () => {
				const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
				const testChatId = newTestChat();
				await turn(mainA, testChatId, 'Send_Slack');
				await store.delete(keyOf(testChatId));

				const read = await turn(mainB, testChatId, 'Read_Slack');

				expect(detailOf(read.session, read.toolCallId)).toBe(LOST_WORLD_DETAILS.world_missing);
				expect(lostReasons(mainB)).toEqual(['world_missing']);
			});

			it('tells the user when the main restarted without a shared store', async () => {
				const testChatId = newTestChat();
				await turn(startMain('main-a', {}, null), testChatId, 'Send_Slack');
				const restarted = startMain('main-a-restarted', {}, null);

				const read = await turn(restarted, testChatId, 'Read_Slack');

				expect(detailOf(read.session, read.toolCallId)).toBe(LOST_WORLD_DETAILS.world_missing);
				expect(lostReasons(restarted)).toEqual(['world_missing']);
			});

			it('tells the user when the saved world cannot be opened', async () => {
				const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
				const testChatId = newTestChat();
				const key = keyOf(testChatId);
				await turn(mainA, testChatId, 'Send_Slack');
				await store.save(
					key,
					'{"format":"other","version":9}',
					await store.revision(key),
					60_000,
					await store.generation(key),
				);

				const read = await turn(mainB, testChatId, 'Read_Slack');

				expect(detailOf(read.session, read.toolCallId)).toBe(
					LOST_WORLD_DETAILS.world_restore_failed,
				);
				expect(lostReasons(mainB)).toEqual(['world_restore_failed']);
			});

			it('tells the user when this main cannot restore the saved world because its Gym did not load', async () => {
				const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
				const testChatId = newTestChat();
				await turn(mainA, testChatId, 'Send_Slack');
				// Without a loaded Gym, the worlds of main B keep no state and the restore fails.
				vi.spyOn(mainB.backend, 'worldsKeepState').mockResolvedValue(false);
				vi.spyOn(mainB.backend, 'restoreWorld').mockRejectedValue(new Error('Gym not loaded'));

				const read = await turn(mainB, testChatId, 'Read_Slack');

				expect(detailOf(read.session, read.toolCallId)).toBe(
					LOST_WORLD_DETAILS.world_restore_failed,
				);
				expect(lostReasons(mainB)).toEqual(['world_restore_failed']);
			});

			it('tells the user when this main cannot restore the world that another main saved after this main had no world', async () => {
				const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
				const testChatId = newTestChat();
				// The first turn opens no world on main A, so main A keeps a session without a world.
				vi.spyOn(mainA.backend, 'openWorld').mockRejectedValueOnce(new Error('Gym not loaded'));
				const first = await startTurn(mainA, testChatId);
				expect(first.worldId).toBeUndefined();
				await turn(mainB, testChatId, 'Send_Slack');
				vi.spyOn(mainA.backend, 'restoreWorld').mockRejectedValue(new Error('Gym not loaded'));

				const read = await turn(mainA, testChatId, 'Read_Slack');

				expect(read.session.worldId).toBeDefined();
				expect(detailOf(read.session, read.toolCallId)).toBe(
					LOST_WORLD_DETAILS.world_restore_failed,
				);
				expect(lostReasons(mainA)).toEqual(['world_restore_failed']);
			});

			it('tells the user that the store does not answer when it fails on a later restore attempt', async () => {
				let loads = 0;
				/** A newer world seems to be saved during each restore, so main B loads again. */
				const failLaterLoads = (connection: SimulationWorldStore): SimulationWorldStore =>
					delegateTo(connection, {
						revision: async () => -1,
						load: async (key) => {
							if (++loads > 1) throw new Error('Connection is closed.');
							return await connection.load(key);
						},
					});
				const mainA = startMain('main-a');
				const mainB = startMain('main-b', {}, store, failLaterLoads);
				const testChatId = newTestChat();
				await turn(mainA, testChatId, 'Send_Slack');

				const read = await turn(mainB, testChatId, 'Read_Slack');

				expect(detailOf(read.session, read.toolCallId)).toBe(
					LOST_WORLD_DETAILS.world_store_unavailable,
				);
				expect(lostReasons(mainB)).toEqual(['world_store_unavailable']);
			});

			it('says nothing on another main to a chat whose first world never opened', async () => {
				const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
				const testChatId = newTestChat();
				vi.spyOn(mainA.backend, 'openWorld').mockRejectedValueOnce(new Error('Gym not loaded'));
				const first = await startTurn(mainA, testChatId);
				expect(first.worldId).toBeUndefined();

				const read = await turn(mainB, testChatId, 'Read_Slack');

				expect(read.session.worldId).toBeDefined();
				expect(detailOf(read.session, read.toolCallId)).toBeUndefined();
				expect(lostReasons(mainB)).toEqual([]);
			});

			it('says nothing after a restart to a chat whose first world never opened', async () => {
				const testChatId = newTestChat();
				const mainA = startMain('main-a', {}, null);
				vi.spyOn(mainA.backend, 'openWorld').mockRejectedValueOnce(new Error('Gym not loaded'));
				expect((await startTurn(mainA, testChatId)).worldId).toBeUndefined();
				const restarted = startMain('main-a-restarted', {}, null);

				const read = await turn(restarted, testChatId, 'Read_Slack');

				expect(read.session.worldId).toBeDefined();
				expect(detailOf(read.session, read.toolCallId)).toBeUndefined();
				expect(lostReasons(restarted)).toEqual([]);
			});

			it('tells the user on another main when the world of a later turn is lost', async () => {
				const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
				const testChatId = newTestChat();
				vi.spyOn(mainA.backend, 'openWorld').mockRejectedValueOnce(new Error('Gym not loaded'));
				await startTurn(mainA, testChatId);
				// The second turn opens the first world of the chat. The store then loses it.
				await turn(mainA, testChatId, 'Send_Slack');
				await store.delete(keyOf(testChatId));

				const read = await turn(mainB, testChatId, 'Read_Slack');

				expect(detailOf(read.session, read.toolCallId)).toBe(LOST_WORLD_DETAILS.world_missing);
				expect(lostReasons(mainB)).toEqual(['world_missing']);
			});

			it('says nothing after a reset that the user asked for', async () => {
				const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
				const testChatId = newTestChat();
				await turn(mainA, testChatId, 'Send_Slack');

				await reset(testChatId, [mainA, mainB]);
				const read = await turn(mainB, testChatId, 'Read_Slack');

				expect(messageTexts(read.output)).not.toContain(MESSAGE);
				expect(detailOf(read.session, read.toolCallId)).toBeUndefined();
				expect(lostReasons(mainB)).toEqual([]);
			});

			it('says nothing on the first turn of a new chat or after a restore', async () => {
				const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
				const testChatId = newTestChat();
				const post = await turn(mainA, testChatId, 'Send_Slack');

				const read = await turn(mainB, testChatId, 'Read_Slack');

				expect(detailOf(post.session, post.toolCallId)).toBeUndefined();
				expect(detailOf(read.session, read.toolCallId)).toBeUndefined();
				expect([...lostReasons(mainA), ...lostReasons(mainB)]).toEqual([]);
			});
		});

		const { expiresInMs } = worldStore;
		describe.runIf(expiresInMs)('expiry', () => {
			it('keeps the saved world of an idle chat for the idle time', async () => {
				const mainA = startMain('main-a');
				const testChatId = newTestChat();
				await turn(mainA, testChatId, 'Read_Slack');

				const ttl = await expiresInMs!(store, keyOf(testChatId));

				expect(ttl).toBeGreaterThan(IDLE_SESSION_TTL_MS - 60_000);
				expect(ttl).toBeLessThanOrEqual(IDLE_SESSION_TTL_MS);
			});

			it('keeps the saved world longer while held actions wait, up to the cap', async () => {
				const mainA = startMain('main-a');
				const testChatId = newTestChat();
				await turn(mainA, testChatId, 'Send_Slack');

				const ttl = await expiresInMs!(store, keyOf(testChatId));

				expect(ttl).toBeGreaterThan(HELD_ACTIONS_MAX_SESSION_LIFETIME_MS - 60_000);
				expect(ttl).toBeLessThanOrEqual(HELD_ACTIONS_MAX_SESSION_LIFETIME_MS);
			});
		});

		describe('caps', () => {
			it('does not save a world above the size cap, so another main does not get an old copy', async () => {
				const mainA = startMain('main-a', { maxSavedWorldBytes: 64 * 1024 });
				const mainB = startMain('main-b');
				const testChatId = newTestChat();
				await turn(mainA, testChatId, 'Send_Slack');
				expect(await store.revision(keyOf(testChatId))).toBeDefined();

				mainA.sessions.useWorldStore(store, { maxSavedWorldBytes: 10 });
				await turn(mainA, testChatId, 'Send_Slack');

				await expect(store.revision(keyOf(testChatId))).resolves.toBeUndefined();
				const read = await turn(mainB, testChatId, 'Read_Slack');
				expect(messageTexts(read.output)).not.toContain(MESSAGE);
				expect(logger.warn).toHaveBeenCalledWith(
					expect.stringContaining('too large to save'),
					expect.objectContaining({ maxBytes: 10 }),
				);
			});

			it('keeps a world that another main saved when this main never saved one above the cap', async () => {
				const mainA = startMain('main-a', { maxSavedWorldBytes: 10 });
				const mainB = startMain('main-b');
				const testChatId = newTestChat();
				const onA = await startTurn(mainA, testChatId);
				await turn(mainB, testChatId, 'Send_Slack');
				const saved = await store.revision(keyOf(testChatId));

				await onA.saveWorld();

				expect(saved).toBeDefined();
				await expect(store.revision(keyOf(testChatId))).resolves.toBe(saved);
			});

			it('blocks the tools of a new chat when the main holds the most worlds it can open', async () => {
				const mainA = startMain('main-a', { maxOpenWorlds: 1 });
				await turn(mainA, newTestChat(), 'Send_Slack');

				const full = await startTurn(mainA, newTestChat());
				await expect(callTool(full, 'Send_Slack')).rejects.toThrow('most test worlds');

				expect(full.worldId).toBeUndefined();
			});

			it('counts the worlds that still open, so overlapping opens keep to the cap', async () => {
				const mainA = startMain('main-a', { maxOpenWorlds: 1 });

				const sessions = await Promise.all([
					startTurn(mainA, newTestChat()),
					startTurn(mainA, newTestChat()),
				]);

				expect(sessions.filter((session) => session.worldId !== undefined)).toHaveLength(1);
			});

			it('does not restore a saved world past the cap of open worlds', async () => {
				const mainA = startMain('main-a');
				const mainB = startMain('main-b', { maxOpenWorlds: 1 });
				const saved = newTestChat();
				await turn(mainA, saved, 'Send_Slack');
				await turn(mainB, newTestChat(), 'Send_Slack');

				const onB = await startTurn(mainB, saved);

				expect(onB.worldId).toBeUndefined();
				// The saved world stays for a main with room.
				const read = await turn(mainA, saved, 'Read_Slack');
				expect(messageTexts(read.output)).toContain(MESSAGE);
			});
		});

		describe('start event of a test chat', () => {
			const startEvents = (...of: Main[]) =>
				of.flatMap(({ name, sessionTelemetry }) =>
					sessionTelemetry.track.mock.calls
						.filter(([event]: unknown[]) => event === TELEMETRY_EVENT.AGENTS.AGENT_TEST_RUN_STARTED)
						.map(() => name),
				);
			const inputOf = (testChatId: string) => ({
				user,
				agentId: 'agent-1',
				projectId: 'project-1',
				testChatId,
				message: 'Post the release note',
				testRunRequested: true,
			});

			/** A turn that holds the lock of the chat. It can fail after the open, before it starts. */
			async function lockedTurn(main: Main, testChatId: string, { starts = true } = {}) {
				const hold = await main.sessions.holdTestChat(inputOf(testChatId));
				try {
					const session = await main.sessions.openForDraftRun(inputOf(testChatId));
					if (starts) await session!.markTestChat();
					await session!.saveWorld();
				} finally {
					await hold.release();
				}
			}

			it('is sent once when two mains open a new chat at the same time without the lock', async () => {
				const withoutLock = (connection: SimulationWorldStore) =>
					delegateTo(connection, {
						withChatLock: async () => await Promise.reject(new Error('Connection is closed.')),
					});
				const mainA = startMain('main-a', undefined, store, withoutLock);
				const mainB = startMain('main-b', undefined, store, withoutLock);
				const testChatId = newTestChat();
				const input = inputOf(testChatId);
				await mainA.sessions.holdTestChat(input);
				await mainB.sessions.holdTestChat(input);
				const onA = await mainA.sessions.openForDraftRun(input);
				const onB = await mainB.sessions.openForDraftRun(input);

				await Promise.all([onA!.markTestChat(), onB!.markTestChat()]);

				expect(startEvents(mainA, mainB)).toHaveLength(1);
			});

			it.each([
				{ title: 'with a world', limits: undefined },
				{ title: 'without a world', limits: { maxOpenWorlds: 0 } },
			])('is sent once for a chat $title when the first turn did not start', async ({ limits }) => {
				const [mainA, mainB] = [startMain('main-a', limits), startMain('main-b', limits)];
				const testChatId = newTestChat();

				await lockedTurn(mainB, testChatId, { starts: false });
				expect(startEvents(mainA, mainB)).toEqual([]);
				await lockedTurn(mainA, testChatId);
				await lockedTurn(mainB, testChatId);

				expect(startEvents(mainA, mainB)).toEqual(['main-a']);
			});

			it('is sent once when a first turn stops before its agent starts and another main continues', async () => {
				const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
				const testChatId = newTestChat();
				const input = inputOf(testChatId);
				// Both mains open the new chat before one of them marks it.
				await mainA.sessions.openForDraftRun(input);
				const onB = await mainB.sessions.openForDraftRun(input);

				await onB!.markTestChat();
				await mainA.sessions.keepUnstartedTestChat(input);

				expect(startEvents(mainA, mainB)).toEqual(['main-b']);
			});

			it('is not sent again after a reset, on another main, or after a restart', async () => {
				const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
				const testChatId = newTestChat();
				await lockedTurn(mainA, testChatId);
				await lockedTurn(mainB, testChatId);

				await reset(testChatId, [mainA, mainB]);
				await lockedTurn(mainB, testChatId);
				await lockedTurn(mainA, testChatId);
				const restarted = startMain('main-a-restarted');
				await lockedTurn(restarted, testChatId);

				expect(startEvents(mainA, mainB, restarted)).toEqual(['main-a']);
			});
		});

		describe('when a turn and a Run of held actions work on one chat on two mains (TRUST-1669)', () => {
			const ownerOf = (testChatId: string) => ({
				user,
				agentId: 'agent-1',
				projectId: 'project-1',
				testChatId,
			});
			const detailOf = (session: SimulationSession, toolCallId: string) =>
				session.takeDecision(toolCallId)?.detail;
			const countOf = (items: INodeExecutionData[]) =>
				messageTexts(items).filter((text) => text === MESSAGE).length;

			/** A whole turn that holds the lock of the chat, as a draft run does. */
			async function lockedTurn(main: Main, testChatId: string, name: ToolName) {
				const hold = await main.sessions.holdTestChat(ownerOf(testChatId));
				try {
					return await turn(main, testChatId, name);
				} finally {
					await hold.release();
				}
			}

			/** A main that records when it asks for, holds and gives back the lock of a chat. */
			const watchLock = (name: string, events: string[]) =>
				startMain(name, undefined, store, (connection) =>
					delegateTo(connection, {
						withChatLock: async (key, fn, options) => {
							events.push(`${name} asks`);
							const watched = async (signal: AbortSignal) => {
								events.push(`${name} holds`);
								try {
									return await fn(signal);
								} finally {
									events.push(`${name} releases`);
								}
							};
							return await connection.withChatLock(key, watched, options);
						},
					}),
				);

			it('keeps the held action and the changes of a turn when a Run on another main starts during the turn', async () => {
				const events: string[] = [];
				const [mainA, mainB] = [watchLock('main-a', events), watchLock('main-b', events)];
				const testChatId = newTestChat();
				const first = await lockedTurn(mainA, testChatId, 'Send_Slack');
				const hold = await mainA.sessions.holdTestChat(ownerOf(testChatId));
				const second = await startTurn(mainA, testChatId);
				events.length = 0;

				const run = commitOn(mainB, testChatId, [first.toolCallId]);
				await vi.waitFor(() => expect(events).toContain('main-b asks'));
				const post = await callTool(second, 'Send_Slack');
				await second.saveWorld();
				await hold.release();

				await expect(run).resolves.toMatchObject({
					results: [{ actionId: first.toolCallId, status: 'done' }],
				});
				expect(events).toEqual([
					'main-b asks',
					'main-a releases',
					'main-b holds',
					'main-b releases',
				]);
				const read = await lockedTurn(startMain('main-c'), testChatId, 'Read_Slack');
				expect(countOf(read.output)).toBe(2);
				const later = await commitOn(mainA, testChatId, [post.toolCallId]);
				expect(later.results).toEqual([
					{ actionId: post.toolCallId, toolName: 'Send_Slack', status: 'done' },
				]);
			});

			it('keeps the commit of a Run when a turn on another main starts during the Run', async () => {
				const events: string[] = [];
				const [mainA, mainB] = [watchLock('main-a', events), watchLock('main-b', events)];
				const testChatId = newTestChat();
				const first = await lockedTurn(mainA, testChatId, 'Send_Slack');
				events.length = 0;
				let open!: () => void;
				const gate = new Promise<void>((resolve) => (open = resolve));
				mainB.replay.mockImplementationOnce(async () => {
					await gate;
					return { ok: true };
				});

				const run = commitOn(mainB, testChatId, [first.toolCallId]);
				await vi.waitFor(() => expect(mainB.replay).toHaveBeenCalled());
				const turnOnA = lockedTurn(mainA, testChatId, 'Send_Slack');
				await vi.waitFor(() => expect(events).toContain('main-a asks'));
				open();

				await expect(run).resolves.toMatchObject({
					results: [{ actionId: first.toolCallId, status: 'done' }],
				});
				const post = await turnOnA;
				expect(events).toEqual([
					'main-b asks',
					'main-b holds',
					'main-a asks',
					'main-b releases',
					'main-a holds',
					'main-a releases',
				]);
				const mainC = startMain('main-c');
				const again = await commitOn(mainC, testChatId, [first.toolCallId, post.toolCallId]);
				expect(again.results.map((result) => result.status)).toEqual(['already_committed', 'done']);
				expect(mainC.replay).toHaveBeenCalledTimes(1);
				const read = await lockedTurn(mainC, testChatId, 'Read_Slack');
				expect(countOf(read.output)).toBe(2);
			});

			it('locks a turn only when it asks for a test run or its chat is a test chat', async () => {
				const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
				const testChatId = newTestChat();
				const needsLock = async (main: Main, testRunRequested: boolean) =>
					await main.sessions.needsTestChatLock({ testChatId, testRunRequested });

				await expect(needsLock(mainB, false)).resolves.toBe(false);
				await expect(needsLock(mainB, true)).resolves.toBe(true);

				await lockedTurn(mainA, testChatId, 'Send_Slack');

				// Main B did not see the chat before. The thread in the database marks it.
				await expect(needsLock(mainB, false)).resolves.toBe(true);
			});

			it('saves nothing when a turn opened the chat before the lock and then finds it busy', async () => {
				const mainA = startMain('main-a');
				const mainB = startMain('main-b', { testChatLockWaitMs: 50 });
				const testChatId = newTestChat();
				await lockedTurn(mainA, testChatId, 'Send_Slack');
				const hold = await mainA.sessions.holdTestChat(ownerOf(testChatId));
				const running = await startTurn(mainA, testChatId);
				const post = await callTool(running, 'Send_Slack');
				const revision = await store.revision(keyOf(testChatId));

				const orchestrator = mock<AgentExecutionOrchestratorService>();
				orchestrator.executeForChat.mockImplementation(async function* (config) {
					await config.simulation?.(config.memory.threadId);
					yield* [];
				});
				const draftRuns = new AgentTestRunService(
					mock<AgentExecutionService>(),
					mock<AgentValidationService>(),
					orchestrator,
					mock<N8NCheckpointStorage>(),
					mainB.sessions,
					mock<TelemetryProxy>(),
					logger,
				);
				// The check ran before main A marked the chat.
				vi.spyOn(mainB.sessions, 'needsTestChatLock').mockResolvedValueOnce(false);
				await expect(
					draftRuns.executePreparedDraftRun({
						agentId: 'agent-1',
						projectId: 'project-1',
						user,
						sessionId: testChatId,
						sessionMode: 'existing',
						message: 'Post it again',
					}),
				).rejects.toThrow(TEST_CHAT_BUSY);

				await expect(store.revision(keyOf(testChatId))).resolves.toBe(revision);
				await running.saveWorld();
				await hold.release();
				// Main B still caches the world from before the busy lock. Its next turn replaces it.
				const read = await lockedTurn(mainB, testChatId, 'Read_Slack');
				expect(countOf(read.output)).toBe(2);
				await expect(commitOn(mainB, testChatId, [post.toolCallId])).resolves.toMatchObject({
					results: [{ actionId: post.toolCallId, status: 'done' }],
				});
			});

			it('fails a Run with a clear error when a turn holds the chat past the wait limit', async () => {
				const mainA = startMain('main-a');
				const mainB = startMain('main-b', { testChatLockWaitMs: 50 });
				const testChatId = newTestChat();
				const first = await lockedTurn(mainA, testChatId, 'Send_Slack');
				const hold = await mainA.sessions.holdTestChat(ownerOf(testChatId));

				await expect(commitOn(mainB, testChatId, [first.toolCallId])).rejects.toThrow(
					TEST_CHAT_BUSY,
				);
				expect(mainB.replay).not.toHaveBeenCalled();

				await hold.release();
				await expect(commitOn(mainB, testChatId, [first.toolCallId])).resolves.toMatchObject({
					results: [{ actionId: first.toolCallId, status: 'done' }],
				});
			});

			it('runs a Run without the lock when the store does not answer for the lock', async () => {
				const mainA = startMain('main-a');
				const mainB = startMain('main-b', undefined, store, (connection) =>
					delegateTo(connection, {
						withChatLock: async () => await Promise.reject(new Error('Connection is closed.')),
					}),
				);
				const testChatId = newTestChat();
				const first = await lockedTurn(mainA, testChatId, 'Send_Slack');

				await expect(commitOn(mainB, testChatId, [first.toolCallId])).resolves.toMatchObject({
					results: [{ actionId: first.toolCallId, status: 'done' }],
				});
			});

			it('starts no more held actions after a Run loses the lock, and keeps what it did', async () => {
				const lost = new AbortController();
				const mainA = startMain('main-a');
				const mainB = startMain('main-b', undefined, store, (connection) =>
					delegateTo(connection, {
						withChatLock: async (key, fn, options) =>
							await connection.withChatLock(key, async () => await fn(lost.signal), options),
					}),
				);
				const testChatId = newTestChat();
				const first = await lockedTurn(mainA, testChatId, 'Send_Slack');
				const second = await lockedTurn(mainA, testChatId, 'Send_Slack');
				const actionIds = [first.toolCallId, second.toolCallId];
				// The lock goes while the first action runs. That action cannot be undone.
				mainB.replay.mockImplementationOnce(async () => {
					lost.abort();
					return { ok: true };
				});

				const run = await commitOn(mainB, testChatId, actionIds);

				expect(mainB.replay).toHaveBeenCalledTimes(1);
				expect(run.results).toEqual([
					{ actionId: first.toolCallId, toolName: 'Send_Slack', status: 'done' },
					{
						actionId: second.toolCallId,
						toolName: 'Send_Slack',
						status: 'failed',
						error:
							'This action did not run, because the test chat may have changed during the Run. Try again.',
					},
				]);
				const again = await commitOn(mainA, testChatId, actionIds);
				expect(again.results.map((result) => result.status)).toEqual(['already_committed', 'done']);
				expect(mainA.replay).toHaveBeenCalledTimes(1);
			});

			it('leaves the actions that a Run did not start to another main when the Run loses the lock', async () => {
				const lost = new AbortController();
				// The lease of main A expires during its first action, so main B gets the lock.
				const mainA = startMain('main-a', undefined, store, (connection) =>
					delegateTo(connection, {
						withChatLock: async (_key, fn) => await fn(lost.signal),
					}),
				);
				const mainB = startMain('main-b');
				const testChatId = newTestChat();
				const first = await lockedTurn(mainB, testChatId, 'Send_Slack');
				const second = await lockedTurn(mainB, testChatId, 'Send_Slack');
				const actionIds = [first.toolCallId, second.toolCallId];
				let finish!: () => void;
				const finished = new Promise<void>((resolve) => (finish = resolve));
				mainA.replay.mockImplementationOnce(async () => {
					lost.abort();
					await finished;
					return { ok: true };
				});

				const runOnA = commitOn(mainA, testChatId, actionIds);
				await vi.waitFor(() => expect(mainA.replay).toHaveBeenCalled());
				const runOnB = await commitOn(mainB, testChatId, actionIds);
				finish();

				expect(runOnB.results.map((result) => result.status)).toEqual([
					'already_committed',
					'done',
				]);
				await expect(runOnA).resolves.toMatchObject({
					results: [
						{ actionId: first.toolCallId, status: 'done' },
						{
							actionId: second.toolCallId,
							status: 'failed',
							error: expect.stringContaining('did not run'),
						},
					],
				});
				expect(mainA.replay).toHaveBeenCalledTimes(1);
				expect(mainB.replay).toHaveBeenCalledTimes(1);
			});

			/** Main A drops the save of a turn, because a Run on main B saved the chat first. */
			async function dropSave(mainA: Main, mainB: Main, testChatId: string) {
				const first = await lockedTurn(mainA, testChatId, 'Send_Slack');
				// A turn without the lock, as when the store did not answer for the lock.
				const second = await startTurn(mainA, testChatId);
				await commitOn(mainB, testChatId, [first.toolCallId]);
				await callTool(second, 'Send_Slack');
				await second.saveWorld();
			}

			it('tells the user on another main when the turn after a dropped save calls no tool', async () => {
				const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
				const testChatId = newTestChat();
				await dropSave(mainA, mainB, testChatId);
				const textOnly = await startTurn(mainA, testChatId);
				await textOnly.saveWorld();

				const next = await lockedTurn(mainB, testChatId, 'Read_Slack');
				const after = await lockedTurn(mainA, testChatId, 'Read_Slack');

				expect(detailOf(next.session, next.toolCallId)).toBe(SAVE_LOST_DETAIL);
				expect(detailOf(after.session, after.toolCallId)).toBeUndefined();
			});

			it('does not tell the user about a dropped save of a world from before a reset', async () => {
				const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
				const testChatId = newTestChat();
				await dropSave(mainA, mainB, testChatId);
				await reset(testChatId, [mainA, mainB]);

				const next = await lockedTurn(mainA, testChatId, 'Read_Slack');

				expect(detailOf(next.session, next.toolCallId)).toBeUndefined();
			});

			it('tells the user once on the next turn when a main dropped its save', async () => {
				const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
				const testChatId = newTestChat();
				await dropSave(mainA, mainB, testChatId);

				const next = await lockedTurn(mainB, testChatId, 'Read_Slack');
				const after = await lockedTurn(mainB, testChatId, 'Read_Slack');

				expect(detailOf(next.session, next.toolCallId)).toBe(SAVE_LOST_DETAIL);
				expect(detailOf(after.session, after.toolCallId)).toBeUndefined();
			});

			it.runIf(createWithClock)(
				'keeps the message about a dropped save as long as the saved world of the chat',
				async () => {
					let offset = 0;
					const clocked = createWithClock!(() => Date.now() + offset);
					const mainA = startMain('main-a', {}, clocked);
					const mainB = startMain('main-b', {}, clocked);
					const testChatId = newTestChat();
					await turn(mainA, testChatId, 'Read_Slack');
					// The dropped world has no held action, so it lives for the idle time only. The world
					// that main B saved has one, so it lives longer.
					const dropped = await startTurn(mainA, testChatId);
					const kept = await turn(mainB, testChatId, 'Send_Slack');
					await dropped.saveWorld();

					offset = HELD_ACTIONS_MAX_SESSION_LIFETIME_MS - 60_000;
					await kept.session.saveWorld();
					offset = HELD_ACTIONS_MAX_SESSION_LIFETIME_MS + 60_000;

					const next = await turn(mainB, testChatId, 'Read_Slack');
					expect(messageTexts(next.output)).toContain(MESSAGE);
					expect(detailOf(next.session, next.toolCallId)).toBe(SAVE_LOST_DETAIL);
				},
			);

			it('tells the user about a dropped save after a message about a lost world that still waited', async () => {
				const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
				const testChatId = newTestChat();
				await lockedTurn(mainA, testChatId, 'Send_Slack');
				await store.delete(keyOf(testChatId));
				// Main B starts a new world. Its message waits, because this turn calls no tool.
				const waiting = await startTurn(mainB, testChatId);
				await waiting.saveWorld();
				const dropped = await startTurn(startMain('main-c'), testChatId);
				await waiting.saveWorld();
				await callTool(dropped, 'Send_Slack');
				await dropped.saveWorld();

				const next = await lockedTurn(mainB, testChatId, 'Read_Slack');
				const after = await lockedTurn(mainB, testChatId, 'Read_Slack');

				expect(detailOf(next.session, next.toolCallId)).toBe(LOST_WORLD_DETAILS.world_missing);
				expect(detailOf(after.session, after.toolCallId)).toBe(SAVE_LOST_DETAIL);
			});

			it('tells the user about a dropped turn whose world the next turn on its main replaced', async () => {
				const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
				const testChatId = newTestChat();
				await lockedTurn(mainA, testChatId, 'Send_Slack');
				// A turn that lost the lock, so another main and then its own main go on without it.
				const dropped = await startTurn(mainA, testChatId);
				await callTool(dropped, 'Send_Slack');
				await lockedTurn(mainB, testChatId, 'Read_Slack');
				await lockedTurn(mainA, testChatId, 'Read_Slack');
				await dropped.saveWorld();

				const next = await lockedTurn(mainB, testChatId, 'Read_Slack');

				expect(detailOf(next.session, next.toolCallId)).toBe(SAVE_LOST_DETAIL);
			});

			it('tells the user about a dropped turn whose world was replaced while its save exported it', async () => {
				const gate = () => {
					let open!: () => void;
					const opened = new Promise<void>((resolve) => (open = resolve));
					return { open, opened };
				};
				const [revisionRead, exported] = [gate(), gate()];
				let holdRevision = false;
				const revisionAsked = vi.fn();
				const mainA = startMain('main-a', undefined, store, (connection) =>
					delegateTo(connection, {
						revision: async (key) => {
							const revision = await connection.revision(key);
							if (holdRevision) {
								holdRevision = false;
								revisionAsked();
								await revisionRead.opened;
							}
							return revision;
						},
					}),
				);
				const mainB = startMain('main-b');
				const testChatId = newTestChat();
				await lockedTurn(mainA, testChatId, 'Send_Slack');
				const dropped = await startTurn(mainA, testChatId);
				await callTool(dropped, 'Send_Slack');
				await lockedTurn(mainB, testChatId, 'Read_Slack');

				// The next turn on main A reads the newer revision, then the save of the first turn starts.
				holdRevision = true;
				const replacing = lockedTurn(mainA, testChatId, 'Read_Slack');
				await vi.waitFor(() => expect(revisionAsked).toHaveBeenCalled());
				const saveWorld = mainA.backend.saveWorld.bind(mainA.backend);
				const exporting = vi
					.spyOn(mainA.backend, 'saveWorld')
					.mockImplementationOnce(async (worldId) => {
						const world = await saveWorld(worldId);
						await exported.opened;
						return world;
					});
				const save = dropped.saveWorld();
				await vi.waitFor(() => expect(exporting).toHaveBeenCalled());
				revisionRead.open();
				await replacing;
				exported.open();
				await save;

				const next = await lockedTurn(mainB, testChatId, 'Read_Slack');

				expect(detailOf(next.session, next.toolCallId)).toBe(SAVE_LOST_DETAIL);
			});

			it('does not tell the user about a save that a reset dropped', async () => {
				const [mainA, mainB] = [startMain('main-a'), startMain('main-b')];
				const testChatId = newTestChat();
				await lockedTurn(mainA, testChatId, 'Send_Slack');
				const during = await startTurn(mainA, testChatId);
				await callTool(during, 'Send_Slack');
				await reset(testChatId, [mainB]);
				await during.saveWorld();

				const next = await lockedTurn(mainB, testChatId, 'Read_Slack');

				expect(detailOf(next.session, next.toolCallId)).not.toBe(SAVE_LOST_DETAIL);
			});
		});
	});
}
