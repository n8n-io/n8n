import { createHash } from 'node:crypto';

import type { AgentJsonConfig, ToolTestCapability } from '@n8n/api-types';
import { AI_GATEWAY_MANAGED_TAG, isCredentialAgentIntegration } from '@n8n/api-types';
import { CredentialsFinderService, TelemetryProxy } from '@n8n/backend-services';
import { Logger } from '@n8n/backend-common';
import { WorkflowRepository, type User } from '@n8n/db';
import { OnPubSubEvent, OnShutdown } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { NotFoundError, UnexpectedError, UserError } from '@n8n/errors';
import { TELEMETRY_EVENT } from '@n8n/telemetry';

import { Time } from '@n8n/constants';
import { nodeNameToToolName } from 'n8n-workflow';

import { TtlMap } from '@/utils/ttl-map';

import { AgentSkillRefsService } from '../agent-skill-refs.service';
import { summarizeTools } from '../evaluation/evaluation-config';
import { sanitizeToolName } from '../json-config/agent-config-composition';
import { toAgentDocument } from '../json-config/agent-document';
import { AgentExecutionThreadRepository } from '../repositories/agent-execution-thread.repository';
import { AgentExecutionRepository } from '../repositories/agent-execution.repository';
import { AgentRepository } from '../repositories/agent.repository';
import { ChatIntegrationRegistry } from '../integrations/agent-chat-integration';
import { getIntegrationToolConnectionDescriptors } from '../integrations/integration-tool-factory';
import { instrumentedRunGap } from '../tools/instrumented-run-guard';
import { findWorkflowToolWorkflows } from '../tools/workflow-tool-workflow-resolver';
import { nodeSimulationGap } from './non-http-node-types';
import { SafeTestingFlagGate } from './safe-testing-flag-gate';
import { countBy, noBlockedReasons, safeTrack, telemetryBackend } from './safe-testing-telemetry';
import { SimulationBackendRegistry } from './simulation-backend-registry';
import { SimulationSession } from './simulation-session';
import { SIMULATOR_BACKENDS, TestChatSimulatorFlag } from './test-chat-simulator-flag';
import {
	type SimulatedAgent,
	type SimulatedTool,
	type SimulationBackend,
	type SimulationWorld,
	SimulatorUnavailableError,
} from './tool-simulation.contracts';
import type { TestChatSimulatorChoice } from '../types/test-chat-simulator';

export interface OpenSimulationInput {
	user: User;
	agentId: string;
	projectId: string;
	/** The thread ID. One world per test chat. */
	testChatId: string;
	/** Seeds a new world. */
	message: string;
	/**
	 * The caller asked for a test run (preview chat in `test` mode). Without it a new chat runs
	 * live even with the flag on, so nothing changes until the panel lets users choose.
	 */
	testRunRequested?: boolean;
}

/**
 * The longest time held actions keep a session past its idle time, counted from when the session
 * opened. After it, an idle session expires and its held actions are lost.
 */
export const HELD_ACTIONS_MAX_SESSION_LIFETIME_MS = 4 * Time.hours.toMilliseconds;

/** The simulator of a test chat that started before n8n saved the simulator of each chat. */
const LEGACY_TEST_CHAT_SIMULATOR: TestChatSimulatorChoice = { simulator: 'llm-mock' };

/** Decides whether a draft run is a test run. A marked test chat stays one, also with the flag off. */
@Service()
export class SimulationSessionService {
	private readonly sessions = new TtlMap<string, CachedSession>(
		30 * Time.minutes.toMilliseconds,
		// A short sweep closes an idle world soon after it expires.
		5 * Time.minutes.toMilliseconds,
		// An expired world is never served again, so the backend can delete what it holds.
		(expired) => {
			void this.closeWorld(expired.session);
		},
		// The held actions exist only in the session, so it stays until they are committed.
		// The cap stops an abandoned chat from keeping its world open for ever.
		(cached) =>
			cached.session.hasPendingHeldActions() &&
			Date.now() - cached.createdAt < HELD_ACTIONS_MAX_SESSION_LIFETIME_MS,
	);

	private readonly opening = new Map<string, Promise<SimulationSession | undefined>>();

	constructor(
		private readonly logger: Logger,
		private readonly flagGate: SafeTestingFlagGate,
		private readonly registry: SimulationBackendRegistry,
		private readonly agentRepository: AgentRepository,
		private readonly skillRefs: AgentSkillRefsService,
		private readonly threadRepository: AgentExecutionThreadRepository,
		private readonly executionRepository: AgentExecutionRepository,
		private readonly workflowRepository: WorkflowRepository,
		private readonly chatIntegrations: ChatIntegrationRegistry,
		private readonly credentialsFinder: CredentialsFinderService,
		private readonly telemetry: TelemetryProxy,
		private readonly simulatorFlag: TestChatSimulatorFlag,
	) {}

	private backendFor(choice: TestChatSimulatorChoice): SimulationBackend | undefined {
		return this.registry.get(SIMULATOR_BACKENDS[choice.simulator]);
	}

	/**
	 * Returns the active simulation session bound to this owner, project, agent, and test chat.
	 * Returns nothing when the test chat was removed or the connections of the draft changed,
	 * so the held actions of that world cannot run.
	 */
	async getSession(params: SessionOwner): Promise<SimulationSession | undefined> {
		const key = sessionKey(params);
		const cached = this.sessions.get(key);
		if (!cached) return undefined;
		const valid = await this.isStillValid(params, cached);
		// A new turn can replace the entry during the lookups. Its world is not the one read here.
		if (this.sessions.get(key) !== cached) return undefined;
		if (!valid) {
			this.dropSession(key, cached);
			return undefined;
		}
		this.sessions.touch(key);
		return cached.session;
	}

	/** The checks of each turn: the thread keeps its marker and the connections did not change. */
	private async isStillValid(params: SessionOwner, cached: CachedSession): Promise<boolean> {
		if (
			cached.marked &&
			!(await this.threadRepository.findTestChatState(params.testChatId))?.testChat
		) {
			return false;
		}
		if (cached.bindingDigest === undefined) return true;
		const { config } = await this.describeAgent(params.agentId, params.projectId);
		return (await this.bindingFor(config, params.user)).digest === cached.bindingDigest;
	}

	async openForDraftRun(input: OpenSimulationInput): Promise<SimulationSession | undefined> {
		const key = sessionKey(input);
		// Such a world belongs to the connections of the draft, so each turn checks them again.
		const cached = this.sessions.get(key);
		const bound = cached
			? this.backendFor(cached.choice)?.worldDependsOnDraftConnections === true
			: false;
		// A session without a world tries to open the world again on each turn.
		const retry = cached?.session.worldId === undefined;
		if (cached && !bound && !retry) {
			this.sessions.touch(key);
			// Keep the same session, so its cached runtime stays valid, but use the current tools.
			cached.session.updateCapabilities(
				await this.capabilitiesFor(
					await this.describeAgent(input.agentId, input.projectId),
					cached.choice,
				),
			);
			return cached.session;
		}
		// Overlapping turns of a new chat share one open, so the chat gets one world.
		const opening = this.opening.get(key);
		if (opening) {
			const shared = await opening;
			const opened = this.sessions.get(key);
			const sharedBound =
				opened !== undefined &&
				this.backendFor(opened.choice)?.worldDependsOnDraftConnections === true;
			// The draft can change during the shared open, so this turn checks the binding itself.
			if (sharedBound && shared) return await this.openForDraftRun(input);
			// A shared open that came back live never answers a caller that asked for a test run.
			if (shared || !input.testRunRequested) return shared;
			return await this.openForDraftRun(input);
		}
		const open = (
			cached && !retry ? this.reuseOrReplace(input, key, cached) : this.openNew(input, cached)
		).finally(() => this.opening.delete(key));
		this.opening.set(key, open);
		return await open;
	}

	/** Only for a backend whose world depends on the connections of the draft. */
	private async reuseOrReplace(
		input: OpenSimulationInput,
		key: string,
		cached: CachedSession,
	): Promise<SimulationSession | undefined> {
		// A session that stored the marker and finds it gone belongs to a thread that was removed.
		if (
			cached.marked &&
			!(await this.threadRepository.findTestChatState(input.testChatId))?.testChat
		) {
			this.dropSession(key, cached);
			return await this.openNew(input);
		}
		const described = await this.describeAgent(input.agentId, input.projectId);
		// Checked every turn: a credential the owner can no longer use changes the binding, so
		// the world that holds data copied through it is dropped.
		const binding = await this.bindingFor(described.config, input.user);
		if (binding.digest === cached.bindingDigest && this.sessions.touch(key)) {
			cached.session.updateCapabilities(
				await this.capabilitiesFor(withBindingGaps(described, binding), cached.choice),
			);
			return cached.session;
		}
		// The old session leaves the cache, so a switch back to its connections opens a new world.
		this.dropSession(key, cached);
		// The thread keeps its marker, so the replacement still detects a removed thread.
		return await this.createSession(input, described, cached.choice, cached.marked, binding);
	}

	/**
	 * The saved MCP connections of the draft and, for each credential, whether the owner can
	 * still use it and its type. Only IDs and types are read, never a secret.
	 */
	private async bindingFor(config: AgentJsonConfig, owner: User): Promise<ConnectionBinding> {
		const servers = config.mcpServers ?? [];
		const credentialIds = [
			...new Set(
				servers
					.filter((server) => (server.authentication ?? 'none') !== 'none')
					.map((server) => server.credential)
					.filter((id): id is string => !!id && id !== AI_GATEWAY_MANAGED_TAG),
			),
		];
		// Stricter than seeing it: a see-only role cannot drive the credential's secret, so a
		// server whose credential the owner can only see stays out of the world.
		const states = new Map(
			await Promise.all(
				credentialIds.map(
					async (id) =>
						[
							id,
							await this.credentialsFinder.findCredentialForUser(id, owner, ['credential:read'], {
								excludeSeeOnlyRoles: true,
							}),
						] as const,
				),
			),
		);
		// Not `updatedAt`: a rename or an OAuth2 token refresh changes it, and would drop the world.
		const credentialState = (id: string | undefined) => {
			if (!id || !states.has(id)) return null;
			return states.get(id)?.type ?? 'unusable';
		};
		const unusableServers = new Set(
			servers
				.filter((server) => credentialState(server.credential) === 'unusable')
				.map((server) => server.name),
		);
		return { digest: bindingDigest(config, credentialState), unusableServers };
	}

	/** An expired entry is already gone and closed by `onExpire`, so it is not closed twice. */
	private dropSession(key: string, cached: CachedSession): void {
		if (this.sessions.delete(key)) void this.closeWorld(cached.session);
	}

	/** The worlds end with the process, so the backend can delete what they hold. */
	@OnShutdown()
	async shutdown(): Promise<void> {
		this.sessions.dispose();
		// The sweep closes the expired entries, so the loop closes only the live ones.
		this.sessions.sweep();
		const sessions = [...this.sessions].map(([, cached]) => cached.session);
		this.sessions.clear();
		await Promise.all(sessions.map(async (session) => await this.closeWorld(session)));
	}

	/** Lets the backend delete what a world holds. Never fails the turn. */
	private async closeWorld(session: SimulationSession): Promise<void> {
		const { worldId } = session;
		const backend = session.backend ? this.registry.get(session.backend) : undefined;
		if (!worldId || !backend?.closeWorld) return;
		// `then` also catches a backend that throws before it returns a promise.
		const closeWorld = backend.closeWorld.bind(backend);
		await Promise.resolve()
			.then(async () => await closeWorld(worldId))
			.catch((error: unknown) => {
				this.logger.warn('[SafeTesting] Failed to close a simulated world', {
					worldId,
					error: error instanceof Error ? error.message : String(error),
				});
			});
	}

	private async openNew(
		input: OpenSimulationInput,
		/** A cached session without a world. It stays when the world fails to open again. */
		worldless?: CachedSession,
	): Promise<SimulationSession | undefined> {
		// A test chat stays one, also with the flag off. A new chat is a test run only when asked for.
		const thread = await this.threadRepository.findTestChatState(input.testChatId);
		if (!thread?.testChat) {
			if (!input.testRunRequested) return undefined;
			// A message that asked for a test run must never run live, so it fails instead.
			if (!(await this.flagGate.isEnabled(input.user))) {
				throw new UserError('Test runs are not available, so this message did not run.');
			}
			// The mode is fixed when the chat starts, so a live chat never turns into a test chat.
			// A running execution is this turn: the message queue claims a preview message only
			// when no turn of the thread runs or waits, so an earlier live turn has finished.
			if (await this.executionRepository.hasFinishedByThread(input.testChatId)) {
				throw new UserError('This chat runs live. Start a new chat to run a test.');
			}
		}

		// The flag decides only when the chat starts. Later turns, a restart and another main use
		// the simulator that the chat saved, also when the flag changed since. A test chat from
		// before the simulator column ran on the LLM mock, so it stays there, and the mark of
		// this turn saves that.
		const choice =
			worldless?.choice ??
			(thread?.testChat
				? (thread.simulator ?? LEGACY_TEST_CHAT_SIMULATOR)
				: await this.simulatorFlag.pick(input.user));
		// After a restart or an expired cache, a test chat gets a new world.
		return await this.createSession(
			input,
			await this.describeAgent(input.agentId, input.projectId),
			choice,
			thread?.testChat === true,
			undefined,
			worldless,
		);
	}

	private async createSession(
		input: OpenSimulationInput,
		describedAgent: DescribedAgent,
		choice: TestChatSimulatorChoice,
		/** True when the thread already holds the test chat marker. */
		marked = false,
		knownBinding?: ConnectionBinding,
		worldless?: CachedSession,
	): Promise<SimulationSession> {
		const backend = this.backendFor(choice);
		const binding = backend?.worldDependsOnDraftConnections
			? (knownBinding ?? (await this.bindingFor(describedAgent.config, input.user)))
			: undefined;
		const described = binding ? withBindingGaps(describedAgent, binding) : describedAgent;
		const capabilities = await this.capabilitiesFor(described, choice);
		const { agent } = described;
		let world: SimulationWorld | undefined;
		let unavailableDetail: string | undefined;
		if (!backend) {
			unavailableDetail = 'No simulator is set up on this instance.';
		} else {
			try {
				world = await backend.openWorld({
					ownerId: input.user.id,
					testChatId: input.testChatId,
					// Tools n8n blocks (SSE MCP servers, custom code) stay out of the world too.
					agent: {
						...agent,
						tools: agent.tools.filter((tool) => !described.hostGaps.has(tool.toolName)),
					},
					firstMessage: input.message,
					...(choice.providers ? { providers: choice.providers } : {}),
				});
			} catch (error) {
				unavailableDetail =
					error instanceof SimulatorUnavailableError
						? error.message
						: 'The simulator could not start.';
				this.logger.warn('[SafeTesting] Failed to open a simulated world', {
					agentId: input.agentId,
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}
		// Keep the same session, so the chat keeps its runtime while the world is missing.
		if (!world && worldless) {
			worldless.session.updateCapabilities(capabilities);
			this.sessions.touch(sessionKey(input));
			return worldless.session;
		}
		const session = new SimulationSession({
			testChatId: input.testChatId,
			world,
			unavailableDetail,
			capabilities,
			// Runs before each turn's agent starts. Without the marker a later turn could run live.
			markTestChat: async () => {
				const saved = await this.threadRepository.markTestChat(input.testChatId, choice);
				if (!saved) {
					throw new UnexpectedError('Could not mark the test chat, so this test run cannot start.');
				}
				const firstMark = !entry.marked;
				entry.marked = true;
				// Another main saved a different simulator first. The next turn opens a session on it.
				if (!sameChoice(saved, choice)) {
					this.dropSession(sessionKey(input), entry);
					throw new UserError('This test chat changed its simulator. Send the message again.');
				}
				// After the check: the main that saved the simulator tracks the start, with its world.
				if (firstMark) this.trackTestRunStarted(input, world, capabilities);
			},
		});
		const entry: CachedSession = {
			session,
			// The binding stays in this process. The backend never receives it.
			...(binding ? { bindingDigest: binding.digest } : {}),
			marked,
			choice,
			createdAt: Date.now(),
		};
		this.sessions.set(sessionKey(input), entry);
		return session;
	}

	private trackTestRunStarted(
		input: OpenSimulationInput,
		world: SimulationWorld | undefined,
		capabilities: ToolTestCapability[],
	): void {
		const blockedReasons = capabilities.flatMap((tool) =>
			tool.testability === 'blocked' ? [tool.reason] : [],
		);
		safeTrack(this.telemetry, this.logger, TELEMETRY_EVENT.AGENTS.AGENT_TEST_RUN_STARTED, {
			agent_id: input.agentId,
			project_id: input.projectId,
			user_id: input.user.id,
			backend: telemetryBackend(world?.backend),
			world_opened: world !== undefined,
			simulated_tool_count: capabilities.length - blockedReasons.length,
			blocked_tool_count: blockedReasons.length,
			blocked_tools_by_reason: countBy(noBlockedReasons(), blockedReasons),
		});
	}

	/** Testability of each tool, before the run starts, with the simulator a new chat would get. */
	async describeTools(
		agentId: string,
		projectId: string,
		user: User,
	): Promise<ToolTestCapability[]> {
		const described = await this.describeAgent(agentId, projectId);
		return await this.capabilitiesFor(described, await this.simulatorFlag.pick(user));
	}

	/**
	 * Drops the cached simulation session for a test chat and closes its backend world. Another
	 * main can hold the world of the chat, so the reset route also relays the reset to them.
	 */
	@OnPubSubEvent('reset-agent-test-run', { instanceType: 'main' })
	resetForTestChat(input: {
		userId: string;
		projectId: string;
		agentId: string;
		testChatId: string;
	}): void {
		const key = sessionKeyFromIds(input);
		const drop = () => {
			const cached = this.sessions.get(key);
			if (cached) this.dropSession(key, cached);
		};
		drop();
		// An open that still runs caches its world after this call, so that world goes too.
		const opening = this.opening.get(key);
		if (opening) void opening.then(drop, () => undefined);
	}

	private async describeAgent(agentId: string, projectId: string): Promise<DescribedAgent> {
		const saved = await this.agentRepository.findByIdAndProjectId(agentId, projectId);
		if (!saved?.schema) throw new NotFoundError(`Agent ${agentId} not found`);
		const refs = await this.skillRefs.refsForDraft(saved, {});
		const config: AgentJsonConfig = toAgentDocument(structuredClone(saved.schema), refs);
		const hostGaps = new Map<string, string>();

		const tools: SimulatedTool[] = [];
		// The runtime leaves disabled tools out, so the list does too.
		const enabledConfig = {
			...config,
			tools: config.tools?.filter((ref) => ref.enabled !== false),
		};
		for (const tool of summarizeTools(enabledConfig, saved.tools ?? {}, sanitizeToolName)) {
			const kind = tool.kind === 'other' && tool.name === 'web_search' ? 'web_search' : tool.kind;
			const server =
				kind === 'mcp' ? config.mcpServers?.find((entry) => entry.name === tool.name) : undefined;
			// An MCP server's URL can hold a key, so the simulator gets its name and origin only.
			const description = server ? (server.description ?? undefined) : tool.description;
			const origin = server ? urlOrigin(server.url) : undefined;
			tools.push({
				toolName: tool.name,
				kind,
				...(description ? { description } : {}),
				...(tool.nodeType ? { nodeType: tool.nodeType } : {}),
				...(origin ? { origin } : {}),
			});
			const gap = this.hostGap(kind, server?.transport);
			if (gap) hostGaps.set(tool.name, gap);
		}
		// Test runs leave out the provider's native search and attach the fallback tool,
		// which summarizeTools does not list when native search is configured.
		if (config.config?.webSearch?.enabled && !tools.some((tool) => tool.kind === 'web_search')) {
			tools.push({
				toolName: 'web_search',
				kind: 'web_search',
				description: 'Web search returning {title, url, snippet} result lists',
			});
		}
		for (const ref of config.tools ?? []) {
			if (ref.type !== 'node' || ref.enabled === false) continue;
			const gap = nodeSimulationGap(ref.node.nodeType, ref.node.nodeParameters);
			if (gap) hostGaps.set(nodeNameToToolName(ref.name), gap);
		}
		for (const [toolName, gap] of await this.workflowRunGaps(enabledConfig, projectId)) {
			if (!hostGaps.has(toolName)) hostGaps.set(toolName, gap);
		}
		// Named as the runtime names them: `slack_context`, `slack_action`, `slack_2_action`,
		// plus the shared conversation tools (`do_not_respond`) the channels declare.
		const integrations = (saved.integrations ?? []).filter(isCredentialAgentIntegration);
		const descriptors = getIntegrationToolConnectionDescriptors(
			integrations,
			agentId,
			(integration) => ({
				conversationTools: this.chatIntegrations.get(integration.type)?.conversationTools,
			}),
		);
		const integrationToolNames = new Set<string>();
		for (const descriptor of descriptors) {
			integrationToolNames.add(descriptor.contextToolName);
			integrationToolNames.add(descriptor.actionToolName);
		}
		for (const descriptor of descriptors) {
			for (const toolName of descriptor.conversationTools ?? []) integrationToolNames.add(toolName);
		}
		for (const toolName of integrationToolNames) {
			tools.push({ toolName, kind: 'integration' });
			hostGaps.set(toolName, 'Chat integration tools cannot run in a test run yet.');
		}

		return {
			config,
			agent: {
				agentId,
				projectId,
				name: config.name,
				instructions: config.instructions ?? '',
				tools,
			},
			hostGaps,
		};
	}

	/**
	 * Workflow tools whose run would leave this main process, where the test run's hooks do not
	 * reach. The same rule refuses the run at call time. Legacy refs without an id are found by
	 * name, as the runtime finds them.
	 */
	private async workflowRunGaps(
		config: AgentJsonConfig,
		projectId: string,
	): Promise<Map<string, string>> {
		const gaps = new Map<string, string>();
		const refs = (config.tools ?? []).flatMap((ref) => (ref.type === 'workflow' ? [ref] : []));
		if (refs.length === 0) return gaps;
		const workflows = await findWorkflowToolWorkflows(this.workflowRepository, refs, projectId);
		for (const ref of refs) {
			const workflow = workflows.get(ref.workflowId ?? ref.workflow);
			const gap = workflow ? instrumentedRunGap(workflow) : undefined;
			if (gap) gaps.set(sanitizeToolName(ref.name ?? ref.workflow), gap);
		}
		return gaps;
	}

	private hostGap(kind: SimulatedTool['kind'], mcpTransport?: string): string | undefined {
		switch (kind) {
			case 'custom':
				return 'Custom code tools can reach any service, so they cannot run in a test run yet.';
			case 'other':
				return 'This kind of tool cannot run in a test run yet.';
			case 'mcp':
				return mcpTransport === 'sse'
					? 'MCP servers that use the SSE transport cannot run in a test run yet.'
					: undefined;
			default:
				return undefined;
		}
	}

	/**
	 * n8n's own rules come first: a tool that no simulator can serve is blocked
	 * before the backend sees it. The backend answers for the rest. A tool that
	 * the backend leaves out is blocked.
	 */
	private async capabilitiesFor(
		{ agent, hostGaps }: DescribedAgent,
		choice: TestChatSimulatorChoice,
	): Promise<ToolTestCapability[]> {
		const forBackend = agent.tools.filter((tool) => !hostGaps.has(tool.toolName));
		const backend = this.backendFor(choice);
		let served = new Map<string, ToolTestCapability>();
		let describeFailed = false;
		if (backend && forBackend.length > 0) {
			try {
				const forDescribe = { ...agent, tools: forBackend };
				const described = choice.providers
					? await backend.describeTools(forDescribe, { providers: choice.providers })
					: await backend.describeTools(forDescribe);
				served = new Map(described.map((tool) => [tool.toolName, tool]));
			} catch (error) {
				describeFailed = true;
				this.logger.warn('[SafeTesting] The simulator failed to describe tools', {
					agentId: agent.agentId,
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}

		return agent.tools.map((tool): ToolTestCapability => {
			const blocked = (
				reason: Extract<ToolTestCapability, { testability: 'blocked' }>['reason'],
				detail: string,
			): ToolTestCapability => ({
				toolName: tool.toolName,
				kind: tool.kind,
				testability: 'blocked',
				reason,
				detail,
			});
			const gap = hostGaps.get(tool.toolName);
			if (gap) return blocked('not_simulatable', gap);
			if (!backend)
				return blocked('simulator_unavailable', 'No simulator is set up on this instance.');
			if (describeFailed) {
				return blocked('simulator_unavailable', 'The simulator could not describe its tools.');
			}
			return (
				served.get(tool.toolName) ??
				blocked('unsupported_by_simulator', 'The simulator does not support this tool yet.')
			);
		});
	}
}

interface ConnectionBinding {
	digest: string;
	/** MCP servers whose credential the owner can no longer use. They stay out of the world. */
	unusableServers: Set<string>;
}

/** Leaves the servers the owner can no longer use out of the world, with a reason. */
function withBindingGaps(described: DescribedAgent, binding: ConnectionBinding): DescribedAgent {
	if (binding.unusableServers.size === 0) return described;
	const hostGaps = new Map(described.hostGaps);
	for (const name of binding.unusableServers) {
		hostGaps.set(name, 'You can no longer use the credential of this MCP server.');
	}
	return { ...described, hostGaps };
}

interface CachedSession {
	session: SimulationSession;
	/** Set only for a backend whose world depends on the connections of the draft. */
	bindingDigest?: string;
	/** True after this session stored the test chat marker of its thread. */
	marked: boolean;
	/** The simulator of the chat. It does not change for the life of the chat. */
	choice: TestChatSimulatorChoice;
	/** When the session opened, in milliseconds since the epoch. */
	createdAt: number;
}

interface DescribedAgent {
	config: AgentJsonConfig;
	agent: SimulatedAgent;
	/** Tools that n8n blocks before any backend sees them, with the reason. */
	hostGaps: Map<string, string>;
}

type SessionOwner = Pick<OpenSimulationInput, 'user' | 'projectId' | 'agentId' | 'testChatId'>;

/** A session belongs to one chat of one agent and user, so a reused chat ID never shares a world. */
function sessionKey({ user, projectId, agentId, testChatId }: SessionOwner): string {
	return sessionKeyFromIds({ userId: user.id, projectId, agentId, testChatId });
}

function sessionKeyFromIds(params: {
	userId: string;
	projectId: string;
	agentId: string;
	testChatId: string;
}): string {
	return `${params.userId}:${params.projectId}:${params.agentId}:${params.testChatId}`;
}

/**
 * Identifies the saved MCP server connections of a draft. It reads the credential reference
 * (an ID) and its state (its type, or `unusable`), never the credential. A URL can hold a key,
 * so only a digest is kept.
 */
function bindingDigest(
	config: AgentJsonConfig,
	credentialState: (id: string | undefined) => string | null,
): string {
	const connections = (config.mcpServers ?? [])
		.map((server) =>
			JSON.stringify([
				server.name,
				server.url,
				server.authentication ?? 'none',
				server.credential ?? null,
				credentialState(server.credential),
			]),
		)
		// The order of the servers in the draft does not change the connections.
		.sort();
	return createHash('sha256').update(JSON.stringify(connections)).digest('hex');
}

function sameChoice(a: TestChatSimulatorChoice, b: TestChatSimulatorChoice): boolean {
	return a.simulator === b.simulator && a.providers?.join(',') === b.providers?.join(',');
}

function urlOrigin(url: string): string | undefined {
	try {
		const { origin } = new URL(url);
		return origin === 'null' ? undefined : origin;
	} catch {
		return undefined;
	}
}
