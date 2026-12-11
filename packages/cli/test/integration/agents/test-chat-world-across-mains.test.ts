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
import type { AgentsConfig, ExecutionsConfig, GlobalConfig } from '@n8n/config';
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
import Redis from 'ioredis';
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
import { TsAiGym } from '@/modules/agents/simulation/gym/ts-ai-gym';
import { HeldActionCommitService } from '@/modules/agents/simulation/held-action-commit.service';
import type { SafeTestingFlagGate } from '@/modules/agents/simulation/safe-testing-flag-gate';
import { SimulationBackendRegistry } from '@/modules/agents/simulation/simulation-backend-registry';
import {
	type SimulationSession,
	WORLD_RESET_DETAIL,
} from '@/modules/agents/simulation/simulation-session';
import { RedisSimulationWorldStore } from '@/modules/agents/simulation/redis-simulation-world-store';
import { SimulationSessionService } from '@/modules/agents/simulation/simulation-session.service';
import {
	InMemorySimulationWorldStore,
	type SimulationWorldStore,
} from '@/modules/agents/simulation/simulation-world-store';
import { EphemeralNodeExecutor } from '@/node-execution/ephemeral-node-executor';
import type { NodeTypes } from '@/node-types';
import type { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import type { DeprecatedNodesValidationService } from '@/workflows/deprecated-nodes-validation.service';

import { createOwner } from '../shared/db/users';

const mockGetBase = vi.fn<(...args: unknown[]) => unknown>();
vi.mock('@/workflow-execute-additional-data', () => ({
	getBase: (...args: unknown[]) => mockGetBase(...args),
}));

/** Why the Zig Gym package cannot run here, or `undefined` when it can. */
async function zigGymLoadFailure(): Promise<string | undefined> {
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

const REDIS_HOST = process.env.N8N_TEST_REDIS_HOST;
const REDIS_PORT = Number(process.env.N8N_TEST_REDIS_PORT);
const storeClients: Redis[] = [];

/** The store that the mains share, with what the tests read from it. */
interface SharedStore {
	store: SimulationWorldStore;
	/** The session keys of the saved worlds. */
	keys(): Promise<string[]>;
	/** The time until a saved world expires. */
	ttlMs(key: string): Promise<number>;
}

function sharedStore(): SharedStore {
	if (!REDIS_HOST || !REDIS_PORT) {
		const store = new InMemorySimulationWorldStore();
		return {
			store,
			keys: async () => store.keys(),
			ttlMs: async (key) => (store.expiresAt(key) ?? 0) - Date.now(),
		};
	}
	const client = new Redis({ host: REDIS_HOST, port: REDIS_PORT });
	storeClients.push(client);
	const prefix = `test-${randomUUID()}`;
	const store = new RedisSimulationWorldStore(client, prefix);
	const worldPrefix = store.redisKey('');
	return {
		store,
		keys: async () =>
			(await client.keys(`${worldPrefix}*`)).map((key) => key.slice(worldPrefix.length)),
		ttlMs: async (key) => await client.pttl(store.redisKey(key)),
	};
}

/**
 * One n8n main process: its own Gym, simulation sessions, commit service and reset route, and
 * its own pub/sub publisher and subscriber.
 */
interface Main {
	name: string;
	gym: TsAiGym | PackagedAiGym;
	sessions: SimulationSessionService;
	commit: HeldActionCommitService;
	testRuns: AgentTestRunController;
	publisher: Publisher;
	subscriber: Subscriber;
}

interface GymCase {
	name: string;
	create: (logger: Logger) => TsAiGym | PackagedAiGym;
	loadFailure: () => Promise<string | undefined>;
}

const GYMS: GymCase[] = [
	{
		name: 'gym-ts',
		create: (logger) => new TsAiGym(logger, { simulationGymProviders: '' } as AgentsConfig),
		loadFailure: async () => undefined,
	},
	{
		name: 'gym',
		create: (logger) => new PackagedAiGym(logger),
		loadFailure: zigGymLoadFailure,
	},
];

/**
 * Two mains over one database, as in a multi-main setup. Each main runs the production simulation
 * classes with its own AI Gym, as two processes do. Only the agent run and the LLM are left out:
 * a turn opens the session as the message queue consumer does, calls the real Slack node through
 * the session, and saves the world at its end as the draft run does.
 *
 * The message queue claims each turn in the database, so any main can run the next turn of a
 * test chat (`AgentMessageQueueConsumer`). After each turn the main saves the world and the held
 * actions in the store that the mains share. A main that does not hold the world, or holds an
 * older revision, restores it.
 *
 * The store is `RedisSimulationWorldStore` on a real Redis when `N8N_TEST_REDIS_HOST` and
 * `N8N_TEST_REDIS_PORT` are set, and the in-memory store otherwise. A reset goes through the real
 * reset route, `Publisher` and `Subscriber` of each main, with an in-memory pub/sub double. Each
 * main binds the `@OnPubSubEvent` handlers of its own session service, as `PubSubRegistry` does
 * for the one instance of a process.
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
	let toolCalls = 0;

	const redis = new InMemoryRedis();
	const redisClients = mock<RedisClientService>();
	redisClients.createClient.mockImplementation(() => redis.createClient() as never);
	const executionsConfig = { mode: 'queue' } as ExecutionsConfig;
	const globalConfig = { redis: { prefix: 'n8n' } } as GlobalConfig;

	beforeAll(async () => {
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
	});

	afterAll(async () => {
		await testDb.terminate();
		await Promise.all(storeClients.map(async (client) => await client.quit()));
	});

	beforeEach(() => {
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

	/** Each replay of a held Send_Slack action, on any main. */
	const replays = vi.fn(async () => ({ ok: true }));

	async function buildMain(
		name: string,
		gym: TsAiGym | PackagedAiGym,
		store: SimulationWorldStore,
		storeOptions: { maxBytes?: number } = {},
	): Promise<Main> {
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
		sessions.useWorldStore(store, storeOptions);
		// The replay runs the real draft runtime. Here it is a Send_Slack tool that sends nothing.
		const runtimeCache = mock<AgentRuntimeCacheService>();
		runtimeCache.getRuntime.mockResolvedValue({
			agent: {
				declaredTools: [{ name: 'Send_Slack', description: '', handler: replays }],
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

	const countOf = (items: INodeExecutionData[]) =>
		items.filter((item) => item.json.text === MESSAGE).length;

	describe.each(GYMS)('with $name', ({ create, loadFailure }) => {
		let mainA: Main;
		let mainB: Main;
		let failure: string | undefined;
		const shared = sharedStore();

		beforeAll(async () => {
			failure = await loadFailure();
			mainA = await buildMain('main-a', create(logger), shared.store);
			mainB = await buildMain('main-b', create(logger), shared.store);
		});

		async function closeMains(...mains: Main[]) {
			for (const main of mains) {
				main.subscriber.shutdown();
				main.publisher.shutdown();
				await main.sessions.shutdown();
				await main.gym.shutdown();
			}
		}

		beforeEach((context) => {
			if (failure === undefined) return;
			const reason = `The Gym did not load: ${failure}`;
			if (process.env.CI) throw new Error(reason);
			context.skip(reason);
		});

		afterAll(async () => {
			// Close the worlds of a main before its Gym, in the shutdown order of a process.
			// One main that fails to close does not keep the other main open.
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
		});

		/** One turn: open the session, mark the chat, call the tools, save the world. */
		async function turn(main: Main, testChatId: string, ...tools: ToolName[]) {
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
			const calls = [];
			for (const tool of tools) calls.push(await callTool(session, tool));
			await session.saveWorld();
			return { session, calls };
		}

		async function commitOn(main: Main, testChatId: string, actionIds: string[]) {
			return await main.commit.commitHeldActions({
				agentId,
				projectId,
				user: owner,
				testChatId,
				actionIds,
			});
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

		it('shows the write of turn 1 to turn 2 on one main, and runs the held action', async () => {
			const testChatId = await newTestChat();
			const turn1 = await turn(mainA, testChatId, 'Send_Slack');

			const turn2 = await turn(mainA, testChatId, 'Read_Slack');

			expect(turn2.session).toBe(turn1.session);
			expect(countOf(turn2.calls[0].output)).toBe(1);
			await expect(commitOn(mainA, testChatId, [turn1.calls[0].toolCallId])).resolves.toMatchObject(
				{
					results: [{ actionId: turn1.calls[0].toolCallId, status: 'done' }],
				},
			);
		});

		it('shows a write on main A to turn 2 on main B, and the writes of both to turn 3 on A', async () => {
			// Main B already serves a chat, so the restored tenant does not get a free slot.
			await turn(mainB, await newTestChat(), 'Read_Slack');
			const testChatId = await newTestChat();
			const turn1 = await turn(mainA, testChatId, 'Send_Slack');

			const turn2 = await turn(mainB, testChatId, 'Read_Slack', 'Send_Slack');
			const turn3 = await turn(mainA, testChatId, 'Read_Slack');

			expect(turn2.session.worldId).toBe(turn1.session.worldId);
			expect(countOf(turn2.calls[0].output)).toBe(1);
			expect(countOf(turn3.calls[0].output)).toBe(2);
			expect(turn3.session.listHeldActions().map((action) => action.actionId)).toEqual([
				turn1.calls[0].toolCallId,
				turn2.calls[1].toolCallId,
			]);
		});

		it('runs the held actions of turn 1 from the other main, once', async () => {
			const testChatId = await newTestChat();
			const turn1 = await turn(mainA, testChatId, 'Send_Slack');
			const actionId = turn1.calls[0].toolCallId;

			const onB = await commitOn(mainB, testChatId, [actionId]);
			const againOnA = await commitOn(mainA, testChatId, [actionId]);

			expect(onB.results).toEqual([{ actionId, toolName: 'Send_Slack', status: 'done' }]);
			expect(againOnA.results).toEqual([
				{ actionId, toolName: 'Send_Slack', status: 'already_committed' },
			]);
		});

		it('runs a held action once when two mains commit it at the same time', async () => {
			const testChatId = await newTestChat();
			const turn1 = await turn(mainA, testChatId, 'Send_Slack');
			const actionId = turn1.calls[0].toolCallId;

			const [onA, onB] = await Promise.all([
				commitOn(mainA, testChatId, [actionId]),
				commitOn(mainB, testChatId, [actionId]),
			]);

			const statuses = [...onA.results, ...onB.results].map((result) => result.status).sort();
			expect(statuses).toEqual(['already_committed', 'done']);
			const runs = replays.mock.calls.filter(
				(args: unknown[]) => (args[1] as { toolCallId?: string }).toolCallId === actionId,
			);
			expect(runs).toHaveLength(1);
		});

		it('keeps a saved world 30 minutes after an idle turn, and up to 4 hours while actions wait', async () => {
			const before = new Set(await shared.keys());
			const idle = await newTestChat();
			await turn(mainA, idle, 'Read_Slack');
			const idleKey = (await shared.keys()).find((key) => !before.has(key));
			const held = await newTestChat();
			await turn(mainA, held, 'Send_Slack');
			const heldKey = (await shared.keys()).find((key) => !before.has(key) && key !== idleKey);
			if (!idleKey || !heldKey) throw new Error('A turn saved no world');

			const minutes = async (key: string) => (await shared.ttlMs(key)) / 60_000;
			expect(await minutes(idleKey)).toBeGreaterThan(29);
			expect(await minutes(idleKey)).toBeLessThanOrEqual(30);
			expect(await minutes(heldKey)).toBeGreaterThan(239);
			expect(await minutes(heldKey)).toBeLessThanOrEqual(240);
		});

		it('keeps a world above the size cap on its main, and a turn on another main says that it starts a new world', async () => {
			const small = sharedStore();
			const capped = { maxBytes: 64 };
			const mainC = await buildMain('main-c', create(logger), small.store, capped);
			const mainD = await buildMain('main-d', create(logger), small.store, capped);
			try {
				const testChatId = await newTestChat();
				await turn(mainC, testChatId, 'Send_Slack');
				expect(await small.keys()).toEqual([]);

				const onD = await turn(mainD, testChatId, 'Read_Slack');
				const backOnC = await turn(mainC, testChatId, 'Read_Slack');

				expect(countOf(onD.calls[0].output)).toBe(0);
				expect(onD.session.takeDecision(onD.calls[0].toolCallId)).toMatchObject({
					route: 'simulated',
					detail: WORLD_RESET_DETAIL,
				});
				expect(countOf(backOnC.calls[0].output)).toBe(1);
				expect(logger.warn).toHaveBeenCalledWith(
					'[SafeTesting] The test chat world is too large to save. It stays on this main, and a turn on another main starts a new world.',
					expect.objectContaining({ maxBytes: 64 }),
				);
			} finally {
				await closeMains(mainC, mainD);
			}
		});

		it('says that a turn starts a new world when the store fails, and tells it once', async () => {
			const failing = sharedStore();
			const unreachable = new Error('connect ECONNREFUSED');
			const mainE = await buildMain('main-e', create(logger), failing.store);
			const mainF = await buildMain('main-f', create(logger), failing.store);
			const load = vi.spyOn(failing.store, 'load');
			try {
				const testChatId = await newTestChat();
				await turn(mainE, testChatId, 'Send_Slack');
				load.mockRejectedValue(unreachable);

				const onF = await turn(mainF, testChatId, 'Read_Slack', 'Read_Slack');

				expect(countOf(onF.calls[0].output)).toBe(0);
				expect(onF.session.takeDecision(onF.calls[0].toolCallId)).toMatchObject({
					detail: WORLD_RESET_DETAIL,
				});
				expect(onF.session.takeDecision(onF.calls[1].toolCallId)?.detail).toBeUndefined();
				expect(logger.warn).toHaveBeenCalledWith(
					'[SafeTesting] Failed to restore a simulated world',
					expect.objectContaining({ error: unreachable.message }),
				);
				expect(logger.warn).toHaveBeenCalledWith(
					'[SafeTesting] The saved world of a test chat is missing. The chat continues on a new, empty world.',
					expect.objectContaining({ testChatId }),
				);
			} finally {
				load.mockRestore();
				await closeMains(mainE, mainF);
			}
		});

		it('clears the world on each main when one main relays a reset over pub/sub', async () => {
			const testChatId = await newTestChat();
			const onA = await turn(mainA, testChatId, 'Send_Slack');
			const onB = await turn(mainB, testChatId, 'Send_Slack');

			// Main A clears its own world and the saved world, and publishes the reset. Main B
			// clears its world on receipt.
			await resetOn(mainA, testChatId);

			for (const [main, before] of [
				[mainA, onA],
				[mainB, onB],
			] as const) {
				const after = await turn(main, testChatId, 'Read_Slack');
				expect(after.session.worldId, main.name).not.toBe(before.session.worldId);
				expect(countOf(after.calls[0].output), main.name).toBe(0);
				expect(after.session.listHeldActions(), main.name).toEqual([]);
				// A reset by the user is not a lost world.
				const decision = after.session.takeDecision(after.calls[0].toolCallId);
				expect(decision?.detail, main.name).toBeUndefined();
			}
		});
	});
});
