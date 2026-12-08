import type { BuiltTool } from '@n8n/agents';
import { AgentTestRunResetDto, type StoredAgentConfig } from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import {
	CredentialsFinderService,
	Publisher,
	PubSubEventBus,
	type RedisClientService,
	Subscriber,
} from '@n8n/backend-services';
import { testDb, testModules } from '@n8n/backend-test-utils';
import type { ExecutionsConfig, GlobalConfig } from '@n8n/config';
import {
	type AuthenticatedRequest,
	type CredentialAccessRepository,
	type CredentialsEntity,
	type CredentialsRepository,
	ProjectRepository,
	type User,
	WorkflowRepository,
} from '@n8n/db';
import { PubSubMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import type { Response } from 'express';
import type { InstanceSettings } from 'n8n-core';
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
import { randomUUID } from 'node:crypto';
import { mock } from 'vitest-mock-extended';

import { createAgent } from '@test-integration/db/agents';

import { AgentTestRunController } from '@/modules/agents/agent-test-run.controller';
import type { AgentRuntimeCacheService } from '@/modules/agents/agent-runtime-cache.service';
import { AgentSkillRefsService } from '@/modules/agents/agent-skill-refs.service';
import { ChatIntegrationRegistry } from '@/modules/agents/integrations/agent-chat-integration';
import { AgentExecutionRepository } from '@/modules/agents/repositories/agent-execution.repository';
import { AgentExecutionThreadRepository } from '@/modules/agents/repositories/agent-execution-thread.repository';
import { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import { AgentSimulationGymProvider } from '@/modules/agents/simulation/gym/agent-simulation-gym';
import { GymSimulationBackend } from '@/modules/agents/simulation/gym/gym-simulation-backend';
import { PackagedAiGym } from '@/modules/agents/simulation/gym/packaged-ai-gym';
import { HeldActionCommitService } from '@/modules/agents/simulation/held-action-commit.service';
import type { SafeTestingFlagGate } from '@/modules/agents/simulation/safe-testing-flag-gate';
import { SimulationBackendRegistry } from '@/modules/agents/simulation/simulation-backend-registry';
import type { SimulationSession } from '@/modules/agents/simulation/simulation-session';
import { SimulationSessionService } from '@/modules/agents/simulation/simulation-session.service';
import { EphemeralNodeExecutor } from '@/node-execution/ephemeral-node-executor';
import type { NodeTypes } from '@/node-types';
import type { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import type { DeprecatedNodesValidationService } from '@/workflows/deprecated-nodes-validation.service';

import { createOwner } from '../shared/db/users';

const mockGetBase = vi.fn<(...args: unknown[]) => unknown>();
vi.mock('@/workflow-execute-additional-data', () => ({
	getBase: (...args: unknown[]) => mockGetBase(...args),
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

const GENERAL_CHANNEL = 'C01GENERAL1';
const SLACK_VERSION = 2.3;
const MESSAGE = 'The release is out';
const slackChannel = { __rl: true, mode: 'id', value: GENERAL_CHANNEL };
const slackCredential = { slackApi: { id: 'cred-1', name: 'Slack' } };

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
} as unknown as StoredAgentConfig;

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
 * Stands in for the Redis server of a multi-main setup. A publish reaches each client that
 * subscribed to the channel, also the client of the sender, as in Redis. Delivery is async.
 */
class InMemoryRedis {
	private readonly clients = new Set<{
		channels: Set<string>;
		listeners: Array<(channel: string, message: string) => void>;
	}>();

	createClient() {
		const client = {
			channels: new Set<string>(),
			listeners: [] as Array<(channel: string, message: string) => void>,
		};
		this.clients.add(client);
		return {
			on: (event: string, listener: (channel: string, message: string) => void) => {
				if (event === 'message') client.listeners.push(listener);
			},
			subscribe: async (...args: unknown[]) => {
				for (const arg of args) if (typeof arg === 'string') client.channels.add(arg);
				return client.channels.size;
			},
			publish: async (channel: string, message: string) => {
				const receivers = [...this.clients].filter((other) => other.channels.has(channel));
				await new Promise((resolve) => setImmediate(resolve));
				for (const receiver of receivers) {
					for (const listener of receiver.listeners) listener(channel, message);
				}
				return receivers.length;
			},
			disconnect: () => {
				this.clients.delete(client);
			},
		};
	}
}

/**
 * One n8n main process: its own Gym, simulation sessions, commit service and reset route, and
 * its own pub/sub publisher and subscriber.
 */
interface Main {
	name: string;
	gym: PackagedAiGym;
	sessions: SimulationSessionService;
	commit: HeldActionCommitService;
	testRuns: AgentTestRunController;
	publisher: Publisher;
	subscriber: Subscriber;
}

/**
 * TRUST-1526. Two mains over one database, as in a multi-main setup. Each main runs the
 * production simulation classes with its own packaged AI Gym, as two processes do. Only the
 * agent run and the LLM are left out: a turn opens the session as the message queue consumer
 * does, and calls the real Slack node through the session.
 *
 * The message queue claims each turn in the database, so any main can run the next turn of a
 * test chat (`AgentMessageQueueConsumer`). The world of the chat stays in the process memory of
 * the main that ran the first turn. These tests show what the other main sees.
 *
 * A reset goes through the real reset route, `Publisher` and `Subscriber` of each main. Only the
 * Redis server is an in-memory double. Each main binds the `@OnPubSubEvent` handlers of its own
 * session service, as `PubSubRegistry` does for the one instance of a process.
 *
 * This file pins a known bug until the fix lands. The fix pins each test chat to the main that
 * opened it (TRUST-1526).
 * - The tests that end with "(today, TRUST-1526)" assert the current, wrong behaviour exactly.
 *   Delete them with the fix.
 * - The tests that start with "TRUST-1526 known bug" use `it.fails`. They assert the correct
 *   behaviour, so they fail today. When the fix lands, Vitest reports them as failed because
 *   they pass. Then change them to `it` and remove the prefix.
 * `it.fails` accepts any failure, so the "(today, TRUST-1526)" tests pin the exact error.
 */
describe('a Gym test chat across two mains', () => {
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	const nodeTypes = mock<NodeTypes>();
	const credentialsRepository = mock<CredentialsRepository>();
	const executor = new EphemeralNodeExecutor(
		nodeTypes,
		credentialsRepository,
		logger,
		mock<PolicyEnforcementService>(),
		mock<CredentialAccessRepository>(),
		mock<DeprecatedNodesValidationService>(),
	);
	const flagGate = mock<SafeTestingFlagGate>();
	flagGate.isEnabled.mockResolvedValue(true);

	let owner: User;
	let projectId: string;
	let agentId: string;
	let mainA: Main;
	let mainB: Main;
	let loadFailure: string | undefined;
	let toolCalls = 0;

	const redis = new InMemoryRedis();
	const redisClients = mock<RedisClientService>();
	redisClients.createClient.mockImplementation(() => redis.createClient() as never);
	const executionsConfig = { mode: 'queue' } as ExecutionsConfig;
	const globalConfig = { redis: { prefix: 'n8n' } } as GlobalConfig;

	async function buildMain(name: string): Promise<Main> {
		const gym = new PackagedAiGym(logger);
		const provider = new AgentSimulationGymProvider();
		provider.bind(gym);
		const registry = new SimulationBackendRegistry();
		registry.register(new GymSimulationBackend(provider, logger));
		const sessions = new SimulationSessionService(
			logger,
			flagGate,
			registry,
			Container.get(AgentRepository),
			Container.get(AgentSkillRefsService),
			Container.get(AgentExecutionThreadRepository),
			Container.get(AgentExecutionRepository),
			Container.get(WorkflowRepository),
			Container.get(ChatIntegrationRegistry),
			Container.get(CredentialsFinderService),
		);
		// The replay runs the real draft runtime. Here it is a Send_Slack tool that sends nothing.
		const runtimeCache = mock<AgentRuntimeCacheService>();
		runtimeCache.getRuntime.mockResolvedValue({
			agent: {
				declaredTools: [
					{ name: 'Send_Slack', description: '', handler: async () => ({ ok: true }) },
				],
				listMcpTools: async () => [],
			},
			toolGuardrails: [],
			toolRegistry: {},
		} as never);
		const commit = new HeldActionCommitService(logger, sessions, runtimeCache);

		const instanceSettings = { hostId: name, instanceType: 'main' } as InstanceSettings;
		const publisher = new Publisher(
			logger,
			redisClients,
			instanceSettings,
			executionsConfig,
			globalConfig,
		);
		const eventBus = new PubSubEventBus();
		const subscriber = new Subscriber(
			logger,
			instanceSettings,
			eventBus,
			redisClients,
			executionsConfig,
			globalConfig,
		);
		await subscriber.subscribe(subscriber.getCommandChannel());
		const handlers = Container.get(PubSubMetadata)
			.getHandlers()
			.filter(
				({ eventHandlerClass, filter }) =>
					Object.is(eventHandlerClass, SimulationSessionService) && filter?.instanceType === 'main',
			);
		if (handlers.length === 0) throw new Error('SimulationSessionService has no pub/sub handler');
		const bound = sessions as unknown as Record<string, (payload: unknown) => unknown>;
		for (const { eventName, methodName } of handlers) {
			eventBus.on(eventName, async (payload: unknown) => await bound[methodName](payload));
		}
		const testRuns = new AgentTestRunController(flagGate, sessions, commit, publisher, logger);
		return { name, gym, sessions, commit, testRuns, publisher, subscriber };
	}

	/** A user resets the test chat through the reset route of one main. */
	async function resetOn(main: Main, testChatId: string) {
		await main.testRuns.resetTestRun(
			{ user: owner } as AuthenticatedRequest<{ projectId: string }>,
			{} as Response,
			projectId,
			agentId,
			AgentTestRunResetDto.parse({ sessionId: testChatId }),
		);
	}

	beforeAll(async () => {
		loadFailure = await gymLoadFailure();
		await testModules.loadModules(['agents']);
		await testDb.init();
		owner = await createOwner();
		projectId = (await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(owner.id))
			.id;
		agentId = randomUUID();
		await createAgent({
			id: agentId,
			name: 'Release bot',
			projectId,
			schema: agentConfig,
			integrations: [],
			tools: {},
		});

		const slack = new Slack();
		const httpRequest = new HttpRequest();
		nodeTypes.getByNameAndVersion.mockImplementation((type, version) =>
			NodeHelpers.getVersionedNodeType(
				type === 'n8n-nodes-base.slack' ? slack : httpRequest,
				version,
			),
		);
		mainA = await buildMain('main-a');
		mainB = await buildMain('main-b');
	});

	afterAll(async () => {
		try {
			// Close the worlds of a main before its Gym, in the shutdown order of a process.
			// One main that fails to close does not keep the other main or the database open.
			await Promise.allSettled(
				[mainA, mainB]
					.filter((main): main is Main => main !== undefined)
					.map(async (main) => {
						try {
							main.subscriber.shutdown();
							main.publisher.shutdown();
							await main.sessions.shutdown();
						} finally {
							await main.gym.shutdown();
						}
					}),
			);
		} finally {
			await testDb.terminate();
		}
	});

	beforeEach((context) => {
		if (loadFailure !== undefined) {
			const reason = `The addon of @n8n/ai-gym did not load: ${loadFailure}`;
			if (process.env.CI) throw new Error(reason);
			context.skip(reason);
		}
		credentialsRepository.findCredentialsUsableInProject.mockResolvedValue([
			mock<CredentialsEntity>({ id: 'cred-1', name: 'Slack', type: 'slackApi' }),
		]);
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

	async function newTestChat(): Promise<string> {
		const testChatId = randomUUID();
		await Container.get(AgentExecutionThreadRepository).save({
			id: testChatId,
			agentId,
			agentName: 'Release bot',
			projectId,
			ownerId: owner.id,
			accessScope: 'user',
			sessionNumber: 1,
		});
		return testChatId;
	}

	/** The part of a turn that the simulation sees: open the session, then mark the chat. */
	async function startTurn(main: Main, testChatId: string): Promise<SimulationSession> {
		const session = await main.sessions.openForDraftRun({
			user: owner,
			agentId,
			projectId,
			testChatId,
			message: 'Post the release note',
			testRunRequested: true,
		});
		if (!session) throw new Error(`The turn on ${main.name} did not open as a test run`);
		await session.markTestChat();
		return session;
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
					projectId,
					nodeName: name,
					credentialDetails: slackCredential,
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

	const messageTexts = (items: INodeExecutionData[]) => items.map((item) => item.json.text);

	async function commitOn(main: Main, testChatId: string, actionIds: string[]) {
		return await main.commit.commitHeldActions({
			agentId,
			projectId,
			user: owner,
			testChatId,
			actionIds,
		});
	}

	describe('on one main (the baseline)', () => {
		it('shows the write of turn 1 to turn 2, and runs the held action', async () => {
			const testChatId = await newTestChat();
			const turn1 = await startTurn(mainA, testChatId);
			const post = await callTool(turn1, 'Send_Slack');

			const turn2 = await startTurn(mainA, testChatId);
			const read = await callTool(turn2, 'Read_Slack');

			expect(turn2).toBe(turn1);
			expect(messageTexts(read.output)).toContain(MESSAGE);
			await expect(commitOn(mainA, testChatId, [post.toolCallId])).resolves.toMatchObject({
				results: [{ actionId: post.toolCallId, status: 'done' }],
			});
		});
	});

	describe('when another main runs the next turn', () => {
		it('gives that main a new, empty world (today, TRUST-1526)', async () => {
			const testChatId = await newTestChat();
			const turn1 = await startTurn(mainA, testChatId);
			await callTool(turn1, 'Send_Slack');

			const turn2 = await startTurn(mainB, testChatId);
			const read = await callTool(turn2, 'Read_Slack');

			expect(turn2.worldId).toBeDefined();
			expect(turn2.worldId).not.toBe(turn1.worldId);
			expect(messageTexts(read.output)).not.toContain(MESSAGE);
			expect(turn2.listHeldActions()).toEqual([]);
		});

		it('cannot run the held actions of turn 1 from that main (today, TRUST-1526)', async () => {
			const testChatId = await newTestChat();
			const turn1 = await startTurn(mainA, testChatId);
			const post = await callTool(turn1, 'Send_Slack');

			await expect(commitOn(mainB, testChatId, [post.toolCallId])).rejects.toThrow(
				'Test chat session not found.',
			);
		});

		// TRUST-1526: known bug. Change `it.fails` to `it` with the fix.
		it.fails(
			'TRUST-1526 known bug: shows the write of turn 1 to turn 2 on the other main',
			async () => {
				const testChatId = await newTestChat();
				const turn1 = await startTurn(mainA, testChatId);
				await callTool(turn1, 'Send_Slack');

				const turn2 = await startTurn(mainB, testChatId);
				const read = await callTool(turn2, 'Read_Slack');

				expect(messageTexts(read.output)).toContain(MESSAGE);
			},
		);

		// TRUST-1526: known bug. Change `it.fails` to `it` with the fix.
		it.fails(
			'TRUST-1526 known bug: shows the write of turn 1 to turn 3, whichever main runs each turn',
			async () => {
				const testChatId = await newTestChat();
				const turn1 = await startTurn(mainA, testChatId);
				await callTool(turn1, 'Send_Slack');
				// Turn 2 on the other main opens its own world.
				await startTurn(mainB, testChatId);

				const turn3 = await startTurn(mainB, testChatId);
				const read = await callTool(turn3, 'Read_Slack');

				expect(messageTexts(read.output)).toContain(MESSAGE);
			},
		);

		// TRUST-1526: known bug. Change `it.fails` to `it` with the fix.
		it.fails(
			'TRUST-1526 known bug: runs the held actions of turn 1 from the other main',
			async () => {
				const testChatId = await newTestChat();
				const turn1 = await startTurn(mainA, testChatId);
				const post = await callTool(turn1, 'Send_Slack');

				const result = await commitOn(mainB, testChatId, [post.toolCallId]);

				expect(result.results).toEqual([
					{ actionId: post.toolCallId, toolName: 'Send_Slack', status: 'done' },
				]);
			},
		);
	});

	it('clears the world on each main when one main relays a reset over pub/sub', async () => {
		const testChatId = await newTestChat();
		const onA = await startTurn(mainA, testChatId);
		await callTool(onA, 'Send_Slack');
		const onB = await startTurn(mainB, testChatId);
		await callTool(onB, 'Send_Slack');

		// Main A clears its own world and publishes the reset. Main B clears its world on receipt.
		await resetOn(mainA, testChatId);

		for (const [main, before] of [
			[mainA, onA],
			[mainB, onB],
		] as const) {
			const after = await startTurn(main, testChatId);
			expect(after.worldId, main.name).not.toBe(before.worldId);
			expect(messageTexts((await callTool(after, 'Read_Slack')).output)).not.toContain(MESSAGE);
		}
	});
});
