/**
 * TRUST-1526 spike: the load of Gym test chats on one main.
 *
 * Uses the harness of `src/modules/agents/simulation/__tests__/packaged-ai-gym-test-chat.test.ts`:
 * the published `@n8n/ai-gym` package and its native addon, the real Slack node, the real node
 * executor, and the production `SimulationSessionService` and `GymSimulationBackend`. No LLM runs:
 * a "turn" is the fixed tool calls an agent would make, here a Slack post (a write) and a Slack
 * channel history read. A stub LLM step yields the event loop once before each tool call and
 * before the reply, as a network call would. The database is mocked.
 *
 * Not part of any suite. Run from packages/cli:
 *
 *   pnpm test --config test/scratch/trust-1526/vitest.config.ts --silent=false
 *
 * The numbers are printed as JSON lines that start with `TRUST-1526`.
 */
import type { BuiltTool } from '@n8n/agents';
import type { Gym as AiGym } from '@n8n/ai-gym';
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
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { mock } from 'vitest-mock-extended';

import type { AgentSkillRefsService } from '@/modules/agents/agent-skill-refs.service';
import type { ProjectAgent } from '@/modules/agents/entities/agent.entity';
import type { ChatIntegrationRegistry } from '@/modules/agents/integrations/agent-chat-integration';
import type { AgentExecutionThreadRepository } from '@/modules/agents/repositories/agent-execution-thread.repository';
import type { AgentExecutionRepository } from '@/modules/agents/repositories/agent-execution.repository';
import type { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import { AgentSimulationGymProvider } from '@/modules/agents/simulation/gym/agent-simulation-gym';
import { GymSimulationBackend } from '@/modules/agents/simulation/gym/gym-simulation-backend';
import { PackagedAiGym } from '@/modules/agents/simulation/gym/packaged-ai-gym';
import type { SafeTestingFlagGate } from '@/modules/agents/simulation/safe-testing-flag-gate';
import { SimulationBackendRegistry } from '@/modules/agents/simulation/simulation-backend-registry';
import type { SimulationSession } from '@/modules/agents/simulation/simulation-session';
import { SimulationSessionService } from '@/modules/agents/simulation/simulation-session.service';
import { EphemeralNodeExecutor } from '@/node-execution/ephemeral-node-executor';
import { NodeTypes } from '@/node-types';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { DeprecatedNodesValidationService } from '@/workflows/deprecated-nodes-validation.service';

const mockGetBase = vi.fn();
vi.mock('@/workflow-execute-additional-data', () => ({
	getBase: (...args: unknown[]) => mockGetBase(...args),
}));
vi.mock('@/modules/agents/json-config/agent-document', () => ({
	toAgentDocument: (schema: AgentJsonConfig) => schema,
}));

const GENERAL_CHANNEL = 'C01GENERAL1';
const MESSAGE = 'The release is out';
const slackChannel = { __rl: true, mode: 'id', value: GENERAL_CHANNEL };
const slackCredential = { slackApi: { id: 'cred-1', name: 'Slack' } };
const nodeTools = {
	Send_Slack: {
		nodeType: 'n8n-nodes-base.slack',
		nodeTypeVersion: 2.3,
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
		nodeTypeVersion: 2.3,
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
} as unknown as AgentJsonConfig;

const slackCredentialProperties: INodeProperties[] = [
	{ displayName: 'Access Token', name: 'accessToken', type: 'string', default: '' },
	{ displayName: 'Signature Secret', name: 'signatureSecret', type: 'string', default: '' },
];

const MB = 1024 * 1024;
const round = (value: number, digits = 1) => Number(value.toFixed(digits));

function report(name: string, data: Record<string, unknown>) {
	// eslint-disable-next-line no-console
	console.log(`TRUST-1526 ${JSON.stringify({ name, ...data })}`);
}

function gc() {
	(globalThis as { gc?: () => void }).gc?.();
}

function memory() {
	const usage = process.memoryUsage();
	return {
		rssMb: round(usage.rss / MB),
		heapUsedMb: round(usage.heapUsed / MB),
		externalMb: round(usage.external / MB),
		arrayBuffersMb: round(usage.arrayBuffers / MB),
	};
}

/** Wall time, CPU time and event-loop delay of one scenario, with the memory after it. */
async function measure<T>(run: () => Promise<T>) {
	gc();
	const before = memory();
	const histogram = monitorEventLoopDelay({ resolution: 1 });
	histogram.enable();
	const cpu = process.cpuUsage();
	const start = performance.now();
	const result = await run();
	const wallMs = performance.now() - start;
	const { user, system } = process.cpuUsage(cpu);
	// The histogram records a blocked stretch only when its next timer fires.
	await new Promise((resolve) => setTimeout(resolve, 20));
	histogram.disable();
	const after = memory();
	gc();
	const afterGc = memory();
	const cpuMs = (user + system) / 1000;
	return {
		result,
		stats: {
			wallMs: round(wallMs),
			cpuMs: round(cpuMs),
			cpuPercent: round((cpuMs / wallMs) * 100),
			loopDelayP50Ms: round(histogram.percentile(50) / 1e6, 2),
			loopDelayP99Ms: round(histogram.percentile(99) / 1e6, 2),
			loopDelayMaxMs: round(histogram.max / 1e6, 2),
			rssBeforeMb: before.rssMb,
			rssAfterMb: after.rssMb,
			rssAfterGcMb: afterGc.rssMb,
			heapUsedAfterGcMb: afterGc.heapUsedMb,
			externalAfterGcMb: afterGc.externalMb,
		},
	};
}

function percentile(values: number[], p: number) {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

describe('TRUST-1526: load of Gym test chats on one main', () => {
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
	let gym: PackagedAiGym;
	let service: SimulationSessionService;
	let chats = 0;
	let toolCalls = 0;

	beforeAll(() => {
		const slack = new Slack();
		const httpRequest = new HttpRequest();
		nodeTypes.getByNameAndVersion.mockImplementation((type, version) =>
			NodeHelpers.getVersionedNodeType(
				type === 'n8n-nodes-base.slack' ? slack : httpRequest,
				version,
			),
		);
		credentialsRepository.findCredentialsUsableInProject.mockResolvedValue([
			mock<CredentialsEntity>({ id: 'cred-1', name: 'Slack', type: 'slackApi' }),
		]);
		const credentialsHelper = mock<ICredentialsHelper>();
		credentialsHelper.getParentTypes.mockReturnValue([]);
		credentialsHelper.isCredentialUsableByNode.mockReturnValue(true);
		credentialsHelper.getDecrypted.mockResolvedValue({ accessToken: 'x', signatureSecret: 'y' });
		credentialsHelper.getCredentialsProperties.mockReturnValue(slackCredentialProperties);
		credentialsHelper.authenticate.mockImplementation(
			async (_credentials, _type, options) => options as IHttpRequestOptions,
		);
		mockGetBase.mockResolvedValue({ credentialsHelper, variables: {}, restApiUrl: '' });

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
		await service.shutdown();
		await gym.shutdown();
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
		return (await session.interceptor(
			{ tool, toolCallId, input: {} },
			async () => await tool.handler!({}, {}),
		)) as INodeExecutionData[];
	}

	/**
	 * The stubbed LLM call before each tool call and before the reply. A real LLM call waits on
	 * the network, so the event loop runs other work in between. The stub only yields once.
	 */
	const llmStep = async () => await new Promise((resolve) => setImmediate(resolve));

	const turnMs: number[] = [];

	/** One simulated turn: a write and a read through the Gym. */
	async function turn(testChatId: string) {
		const start = performance.now();
		const session = await openTestChat(testChatId);
		await llmStep();
		await callTool(session, 'Send_Slack');
		await llmStep();
		const read = await callTool(session, 'Read_Slack');
		await llmStep();
		if (!read.some((item) => item.json.text === MESSAGE)) {
			throw new Error('The read did not see the write');
		}
		turnMs.push(performance.now() - start);
	}

	function turnStats() {
		const values = turnMs.splice(0);
		return {
			turnP50Ms: round(percentile(values, 50), 2),
			turnP99Ms: round(percentile(values, 99), 2),
			turnMaxMs: round(Math.max(...values), 2),
		};
	}

	/** The counters of the Gym engine of this main. */
	async function gymMetrics() {
		const loaded = await (gym as unknown as { loading: Promise<{ gym: AiGym }> }).loading;
		const { body } = await loaded.gym.admin('GET', '/_sim/v1/metrics');
		const metrics = body as Record<string, number>;
		return {
			gymTenantsLive: metrics.tenants_live,
			gymRecordsLive: metrics.records_live,
			gymPermanentMb: round(metrics.permanent_bytes / MB),
			gymChunksReclaimed: metrics.chunks_reclaimed,
		};
	}

	function closeChats(ids: string[]) {
		for (const testChatId of ids) {
			service.resetForTestChat({
				userId: user.id,
				projectId: 'project-1',
				agentId: 'agent-1',
				testChatId,
			});
		}
	}

	it('measures', async () => {
		report('environment', {
			node: process.version,
			platform: `${process.platform}-${process.arch}`,
			gcExposed: typeof (globalThis as { gc?: unknown }).gc === 'function',
		});

		// The first load of the Gym: the JS module, the native addon and its preallocated engine.
		const load = await measure(async () => await gym.ready());
		report('gym-first-load', load.stats);

		report('gym-after-load', await gymMetrics());

		// Warm the node and executor paths once, so the first scenario does not pay for them.
		const warm = `warm-${++chats}`;
		await turn(warm);
		closeChats([warm]);
		turnStats();

		for (const count of [1, 10, 50]) {
			const ids = Array.from({ length: count }, () => `chat-${++chats}`);
			const { stats } = await measure(async () => {
				for (const id of ids) await turn(id);
			});
			report(`open-chats-${count}-one-turn-each`, {
				openChats: count,
				...stats,
				...turnStats(),
				cpuMsPerTurn: round(stats.cpuMs / count, 2),
				...(await gymMetrics()),
			});
			// A second turn on each open chat reuses its world.
			const again = await measure(async () => {
				for (const id of ids) await turn(id);
			});
			report(`open-chats-${count}-second-turn-each`, {
				openChats: count,
				...again.stats,
				...turnStats(),
				cpuMsPerTurn: round(again.stats.cpuMs / count, 2),
				...(await gymMetrics()),
			});
			closeChats(ids);
			// The close of a world does not wait, so let the tenants go before the next read.
			await new Promise((resolve) => setTimeout(resolve, 50));
			gc();
			report(`open-chats-${count}-after-close`, { ...memory(), ...(await gymMetrics()) });
		}

		for (const concurrent of [3, 10, 50]) {
			const ids = Array.from({ length: concurrent }, () => `chat-${++chats}`);
			const rounds = 10;
			const { stats } = await measure(async () => {
				for (let r = 0; r < rounds; r++) await Promise.all(ids.map(async (id) => await turn(id)));
			});
			report(`concurrent-${concurrent}-chats-${rounds}-rounds`, {
				concurrentTurns: concurrent,
				rounds,
				...stats,
				...turnStats(),
				wallMsPerRound: round(stats.wallMs / rounds, 2),
				cpuMsPerTurn: round(stats.cpuMs / (rounds * concurrent), 2),
				...(await gymMetrics()),
			});
			closeChats(ids);
			await new Promise((resolve) => setTimeout(resolve, 50));
		}

		await probeRawGym();
	});
});

/**
 * Probes the package directly: whether a request runs on the JS thread, how long one native call
 * holds it, the native memory of one engine, and whether a tenant can move to another process.
 */
async function probeRawGym() {
	const { Gym } = await import('@n8n/ai-gym');
	const options = {
		clock: 'wall' as const,
		autoDeliverWebhooks: false,
		outboundFetch: async () => {
			throw new Error('no outbound');
		},
	};

	// The native memory of one more engine. The module is already loaded.
	gc();
	const before = memory();
	const raw = await Gym.create(options);
	gc();
	const after = memory();
	const addon = (raw as unknown as { _addon: Record<string, unknown> })._addon;
	report('gym-second-engine', {
		rssDeltaMb: round(after.rssMb - before.rssMb),
		externalDeltaMb: round(after.externalMb - before.externalMb),
		addonExports: Object.keys(addon).sort(),
	});
	const metrics = await raw.admin('GET', '/_sim/v1/metrics');
	report('gym-metrics-endpoint', { status: metrics.status, body: metrics.body });

	const tenant = await raw.createTenant({ id: 'probe' });
	const credential = await tenant.mintCredential('slack');
	const handler = tenant.requestHandler({
		services: ['slack'],
		authorization: `Bearer ${credential.token}`,
	});
	// An async function runs its body up to the first `await` when it is called.
	const post = async (text: string) =>
		await handler({
			method: 'POST',
			url: 'https://slack.com/api/chat.postMessage',
			headers: { 'content-type': 'application/json' },
			body: { channel: GENERAL_CHANNEL, text },
		});

	// The state changes before the caller awaits the promise: the native call ran on this thread.
	const hashBefore = raw.stateHash();
	let immediateRan = false;
	setImmediate(() => {
		immediateRan = true;
	});
	const pending = post('sync probe');
	const hashAfterCall = raw.stateHash();
	const ranBeforeAwait = hashBefore !== hashAfterCall && !immediateRan;
	await pending;
	report('handler-runs-on-js-thread', {
		stateChangedBeforeAwait: hashBefore !== hashAfterCall,
		immediateRanFirst: immediateRan,
		synchronous: ranBeforeAwait,
	});

	// The export of a small tenant, as a test chat after a turn or two has.
	const smallExportStart = performance.now();
	const smallState = await tenant.state('slack');
	report('snapshot-export-small-tenant', {
		messages: 1,
		exportMs: round(performance.now() - smallExportStart, 2),
		exportKb: round(JSON.stringify(smallState).length / 1024),
	});

	// The time one call holds the thread, for writes and for a read of a growing channel.
	const writeMs: number[] = [];
	for (let i = 0; i < 2000; i++) {
		const start = performance.now();
		await post(`message ${i}`);
		writeMs.push(performance.now() - start);
	}
	const readMs: Record<string, number> = {};
	for (const limit of [100, 1000]) {
		const start = performance.now();
		const reply = await handler({
			method: 'GET',
			url: `https://slack.com/api/conversations.history?channel=${GENERAL_CHANNEL}&limit=${limit}`,
		});
		readMs[`history${limit}Ms`] = round(performance.now() - start, 3);
		readMs[`history${limit}Messages`] = (
			(reply?.body as { messages?: unknown[] })?.messages ?? []
		).length;
	}
	report('native-call-duration', {
		writes: writeMs.length,
		writeP50Ms: round(percentile(writeMs, 50), 3),
		writeP99Ms: round(percentile(writeMs, 99), 3),
		writeMaxMs: round(Math.max(...writeMs), 3),
		...readMs,
		rssAfter2000MessagesMb: memory().rssMb,
	});

	// Option (b): export the tenant, then seed a new tenant from the export.
	const exportStart = performance.now();
	const state = await tenant.state('slack');
	const exportMs = performance.now() - exportStart;
	const exported = JSON.stringify(state);
	const restore: Record<string, unknown> = {
		exportMs: round(exportMs, 2),
		exportKb: round(exported.length / 1024),
		topLevelKeys: Object.keys(state).slice(0, 20),
	};
	for (const [label, seedWorld] of [
		['seedWorld={slack:state}', { slack: state }],
		['seedWorld=state', state],
	] as const) {
		try {
			const start = performance.now();
			const copy = await raw.createTenant({
				id: `restore-${label.length}-${Math.random()}`,
				seedWorld,
			});
			const restoreMs = performance.now() - start;
			const copyCredential = await copy.mintCredential('slack');
			const read = await copy.requestHandler({
				services: ['slack'],
				authorization: `Bearer ${copyCredential.token}`,
			})({
				method: 'GET',
				url: `https://slack.com/api/conversations.history?channel=${GENERAL_CHANNEL}&limit=5`,
			});
			const messages = (read?.body as { messages?: Array<{ text?: string }> })?.messages ?? [];
			restore[label] = {
				restoreMs: round(restoreMs, 2),
				messagesSeen: messages.length,
				sawLatest: messages.some((message) => message.text === 'message 1999'),
			};
			await copy.destroy();
		} catch (error) {
			restore[label] = {
				error: error instanceof Error ? error.message.slice(0, 300) : String(error),
			};
		}
	}
	report('snapshot-restore-probe', restore);

	await tenant.destroy();
	raw.close();
}
