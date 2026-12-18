import { randomUUID } from 'node:crypto';

import type { ToolCallEvidence, ToolCallFallbackReason, ToolTestCapability } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { TelemetryProxy } from '@n8n/backend-services';
import { Service } from '@n8n/di';
import { OperationalError, UnexpectedError } from '@n8n/errors';
import { TELEMETRY_EVENT } from '@n8n/telemetry';

import { SimulationBackendRegistry } from '../simulation-backend-registry';
import {
	type OpenWorldInput,
	type OutboundRequest,
	type SimulatedAgent,
	type SimulatedReply,
	type SimulatedTool,
	type SimulationBackend,
	type SimulationWorld,
	SimulatorUnavailableError,
	type SimulatorScope,
	type ToolCallContext,
	type WorldLostReason,
} from '../tool-simulation.contracts';
import {
	type AgentSimulationGym,
	AgentSimulationGymProvider,
	type AgentSimulationGymTenant,
	type GymResponse,
} from './agent-simulation-gym';

/** The node reaches whatever host its URL names, so the Gym decides per request. */
const HTTP_REQUEST_NODE_TYPES = new Set([
	'n8n-nodes-base.httpRequest',
	'n8n-nodes-base.httpRequestTool',
]);

/** Its nodes run in this process, and each request they send goes through the world. */
const PER_REQUEST_KINDS = new Set<SimulatedTool['kind']>(['workflow']);

const HTTP_SCHEMES = new Set(['http:', 'https:']);

/**
 * Credential types with a field for the secret that the service signs its events with. The
 * trigger node of the service checks an event against this field.
 */
const SIGNING_SECRET_FIELDS: Record<string, { vendor: string; field: string }> = {
	slackApi: { vendor: 'slack', field: 'signatureSecret' },
	slackOAuth2Api: { vendor: 'slack', field: 'signatureSecret' },
};

/** A Gym call that does not settle in this time is reported as unavailable. */
export const GYM_CALL_TIMEOUT_MS = 30_000;

/** A signal that never aborts, for a wait that only a stopped run ends. */
const NEVER = new AbortController().signal;

/** The test chat world that a fallback reply belongs to. */
interface FallbackScope {
	input: OpenWorldInput;
	/** The fallback reasons that this world logged. A chat logs each reason one time. */
	loggedReasons: Set<ToolCallFallbackReason>;
	/** Why the chat lost its earlier world. The first answered request reports it, then it clears. */
	lostWorld?: WorldLostReason;
}

interface GymWorld extends FallbackScope {
	tenant: AgentSimulationGymTenant;
	/** An MCP request names only its server, so the world keeps the host of each server. */
	mcpHosts: ReadonlyMap<string, string>;
	/** The world of the LLM mock that answers what the Gym cannot. Opens on the first such call. */
	fallbackWorld?: Promise<SimulationWorld>;
}

/**
 * Simulation backend on the in-process AI Gym. Each test chat world is one Gym tenant. A reply
 * comes from the tenant's state, so a later read sees an earlier write. An MCP server goes to the
 * MCP server that a provider declares on its host, in the same tenant as the node tools.
 *
 * When the Gym cannot serve a call, the LLM mock makes up the reply, and the reply carries the
 * reason. When the Gym does not load, the LLM mock answers every call. Without the LLM mock such
 * a call is blocked. Nothing ever goes to the real service.
 */
@Service()
export class GymSimulationBackend implements SimulationBackend {
	readonly id = 'shared-simulation-layer' as const;

	/** A world knows the host of each MCP server, so a new host needs a new world. */
	readonly worldDependsOnDraftConnections = true;

	private readonly worlds = new Map<string, GymWorld>();

	/** Worlds of the LLM mock that this backend opened because the Gym did not load. */
	private readonly fallbackOnlyWorlds = new Set<string>();

	constructor(
		private readonly gymProvider: AgentSimulationGymProvider,
		private readonly logger: Logger,
		private readonly registry: SimulationBackendRegistry,
		private readonly telemetry: TelemetryProxy,
	) {
		this.logger = this.logger.scoped('agents');
	}

	/** The LLM mock, when this instance has it. */
	private fallback(): SimulationBackend | undefined {
		return this.registry.get('llm-mock');
	}

	async describeTools(
		agent: SimulatedAgent,
		scope: SimulatorScope = {},
	): Promise<ToolTestCapability[]> {
		const gym = this.gymProvider.get();
		const unavailable = gym ? await this.loadFailure(gym) : GYM_MISSING;
		const fallback = this.fallback();
		if (!gym || unavailable) {
			if (fallback) return await fallback.describeTools(agent, scope);
			return agent.tools.map((tool) => ({
				toolName: tool.toolName,
				kind: tool.kind,
				testability: 'blocked',
				reason: 'simulator_unavailable',
				detail: unavailable,
			}));
		}
		const own = await Promise.all(
			agent.tools.map(async (tool) => await this.describeTool(gym, tool, scope.providers)),
		);
		const gaps = agent.tools.filter((_tool, index) => isGymGap(own[index]));
		if (!fallback || gaps.length === 0) return own;
		let mocked: Map<string, ToolTestCapability>;
		try {
			const described = await fallback.describeTools({ ...agent, tools: gaps }, scope);
			mocked = new Map(described.map((tool) => [tool.toolName, tool]));
		} catch (error) {
			this.logger.warn('The LLM mock failed to describe the tools the test world does not have', {
				agentId: agent.agentId,
				error: error instanceof Error ? error.message : String(error),
			});
			return own;
		}
		return own.map((capability) =>
			isGymGap(capability) ? (mocked.get(capability.toolName) ?? capability) : capability,
		);
	}

	/** The detail to show when the Gym cannot run on this instance. The Gym logs the cause. */
	private async loadFailure(gym: AgentSimulationGym): Promise<string | undefined> {
		try {
			await gym.ready();
			return undefined;
		} catch {
			return GYM_NOT_LOADED;
		}
	}

	private async describeTool(
		gym: AgentSimulationGym,
		tool: SimulatedTool,
		providers: string[] | undefined,
	): Promise<ToolTestCapability> {
		const simulated = {
			toolName: tool.toolName,
			kind: tool.kind,
			testability: 'simulated',
		} as const;
		if (PER_REQUEST_KINDS.has(tool.kind)) return simulated;
		if (tool.kind === 'node' && tool.nodeType) {
			if (HTTP_REQUEST_NODE_TYPES.has(tool.nodeType)) return simulated;
			if (await gym.vendorForNodeType(tool.nodeType, providers)) return simulated;
			return unsupportedTool(tool, `The test world does not have ${tool.nodeType} yet.`);
		}
		if (tool.kind === 'mcp') {
			const host = mcpServerHost(tool.origin);
			if (!host) return unsupportedTool(tool, MCP_SERVER_WITHOUT_HOST);
			if (await gym.mcpServerForHost(host, providers)) return simulated;
			return unsupportedTool(tool, mcpServerGap(host));
		}
		return unsupportedTool(tool, KIND_GAPS[tool.kind] ?? 'The test world cannot run this tool.');
	}

	async openWorld(input: OpenWorldInput): Promise<SimulationWorld> {
		const gym = this.gymProvider.get();
		const unavailable = gym ? await this.loadFailure(gym) : GYM_MISSING;
		if (!gym || unavailable) {
			const fallback = this.fallback();
			if (fallback) return await this.openFallbackOnlyWorld(fallback, input);
			if (!gym) throw new UnexpectedError(GYM_MISSING);
			throw new SimulatorUnavailableError(GYM_NOT_LOADED);
		}
		// A new world after a restart must not reuse a tenant a previous world held.
		const tenant = await gym.openTenant(`agent-test-${input.testChatId}-${randomUUID()}`);
		return this.worldOf(gym, tenant, input);
	}

	/** Without the Gym, the LLM mock answers each call, so a world keeps no state. */
	async worldsKeepState(): Promise<boolean> {
		const gym = this.gymProvider.get();
		return gym !== undefined && (await this.loadFailure(gym)) === undefined;
	}

	async saveWorld(worldId: string): Promise<string | undefined> {
		// The LLM mock answers each call of such a world, so it has no state to save.
		if (this.fallbackOnlyWorlds.has(worldId)) return undefined;
		const world = this.worlds.get(worldId);
		if (!world) throw new UnexpectedError('The test world is closed.');
		const { tenant } = world;
		return tenant.export ? await beforeDeadline(tenant.export()) : undefined;
	}

	async restoreWorld(
		worldId: string,
		saved: unknown,
		input: OpenWorldInput,
	): Promise<SimulationWorld> {
		const gym = this.gymProvider.get();
		if (!gym) throw new UnexpectedError(GYM_MISSING);
		if (!gym.importTenant) {
			throw new OperationalError('The test world of this instance cannot restore a saved world.');
		}
		// This main can still hold an older copy of the world. The Gym cannot import a tenant ID
		// that is in use, so the older copy closes first.
		await this.closeWorld(worldId);
		const importing = gym.importTenant(worldId, saved);
		try {
			return this.worldOf(gym, await beforeDeadline(importing), input);
		} catch (error) {
			// The import cannot stop. A tenant that it opens after the deadline is closed at once.
			void importing.then(
				async (late) => await late.close(),
				() => undefined,
			);
			throw error;
		}
	}

	private worldOf(
		gym: AgentSimulationGym,
		tenant: AgentSimulationGymTenant,
		input: OpenWorldInput,
	): SimulationWorld {
		const mcpHosts = new Map<string, string>();
		for (const tool of input.agent.tools) {
			const host = tool.kind === 'mcp' ? mcpServerHost(tool.origin) : undefined;
			if (host) mcpHosts.set(tool.toolName, host);
		}
		const world: GymWorld = {
			tenant,
			mcpHosts,
			input,
			loggedReasons: new Set(),
			lostWorld: input.lostWorld,
		};
		this.worlds.set(tenant.id, world);
		return {
			worldId: tenant.id,
			backend: this.id,
			handleRequest: async (request, call) => await this.handleRequest(gym, world, request, call),
			credentialValues: async (credentialType, call) =>
				await this.credentialValues(tenant, credentialType, call?.signal),
		};
	}

	/** The Gym did not load, so the LLM mock answers each call of this world. */
	private async openFallbackOnlyWorld(
		fallback: SimulationBackend,
		input: OpenWorldInput,
	): Promise<SimulationWorld> {
		const mock = await fallback.openWorld(input);
		this.fallbackOnlyWorlds.add(mock.worldId);
		const scope: FallbackScope = { input, loggedReasons: new Set(), lostWorld: input.lostWorld };
		return {
			worldId: mock.worldId,
			// This backend closes the world, so the session asks this backend.
			backend: this.id,
			handleRequest: async (request, call) => {
				if (!this.fallbackOnlyWorlds.has(mock.worldId)) return WORLD_CLOSED;
				const reply = await mock.handleRequest(request, call);
				// A reply from a world that closed during the request is never served.
				if (!this.fallbackOnlyWorlds.has(mock.worldId)) return WORLD_CLOSED;
				return this.asFallback(reply, scope, request, call, 'gym_not_loaded');
			},
			...(mock.credentialValues
				? {
						credentialValues: async (credentialType: string, call?: { signal?: AbortSignal }) =>
							await mock.credentialValues?.(credentialType, call),
					}
				: {}),
		};
	}

	/**
	 * A tool waits for these values before it sends a request. So a Gym that fails or never
	 * settles gives no value: the credential keeps its placeholder and the tool call goes on.
	 * A stopped run neither starts nor waits for the lookup.
	 */
	private async credentialValues(
		tenant: AgentSimulationGymTenant,
		credentialType: string,
		signal: AbortSignal | undefined,
	): Promise<Record<string, string> | undefined> {
		const signing = SIGNING_SECRET_FIELDS[credentialType];
		if (!signing || signal?.aborted || !this.isOpen(tenant)) return undefined;
		try {
			const secret = await beforeDeadline(tenant.signingSecret(signing.vendor), signal);
			// closeWorld can run while the tenant looks up the secret.
			if (!secret || !this.isOpen(tenant)) return undefined;
			return { [signing.field]: secret };
		} catch (error) {
			if (signal?.aborted) return undefined;
			this.logger.warn('The test world gave no credential value', {
				credentialType,
				error: error instanceof Error ? error.message : String(error),
			});
			return undefined;
		}
	}

	/** The world is closed at once. A tenant that never settles cannot hold the end of the run. */
	async closeWorld(worldId: string): Promise<void> {
		if (this.fallbackOnlyWorlds.delete(worldId)) {
			await this.fallback()?.closeWorld?.(worldId);
			return;
		}
		const world = this.worlds.get(worldId);
		this.worlds.delete(worldId);
		if (!world) return;
		if (world.fallbackWorld) void this.closeFallbackWorld(world.fallbackWorld);
		await beforeDeadline(world.tenant.close());
	}

	/** Best effort, so a failure of the LLM mock does not fail the close of the tenant. */
	private async closeFallbackWorld(opening: Promise<SimulationWorld>): Promise<void> {
		try {
			const { worldId } = await opening;
			await this.fallback()?.closeWorld?.(worldId);
		} catch (error) {
			this.logger.warn('Failed to close the LLM mock world of a test chat', {
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	private isOpen(tenant: AgentSimulationGymTenant): boolean {
		return this.worlds.get(tenant.id)?.tenant === tenant;
	}

	private async handleRequest(
		gym: AgentSimulationGym,
		world: GymWorld,
		request: OutboundRequest,
		call: ToolCallContext,
	): Promise<SimulatedReply> {
		const { tenant } = world;
		const { signal, actionMode, nodeType } = call;
		const { providers } = world.input;
		// A stopped run neither starts nor waits for a reply. The session then blocks the call.
		if (signal?.aborted) throw stoppedError();
		if (!this.isOpen(tenant)) return WORLD_CLOSED;
		if (request.protocol === 'web_search') {
			return await this.fallBack(world, request, call, 'gym_unsupported_tool', {
				outcome: 'unsupported',
				detail: KIND_GAPS.web_search,
			});
		}

		let host: string;
		let route: () => Promise<GymRoute | undefined>;
		let missingDetail: string;
		let missing: ToolCallFallbackReason;
		if (request.protocol === 'mcp') {
			const serverHost = world.mcpHosts.get(request.server);
			if (!serverHost) {
				return await this.fallBack(world, request, call, 'gym_unsupported_tool', {
					outcome: 'unsupported',
					detail: MCP_SERVER_WITHOUT_HOST,
				});
			}
			host = serverHost;
			// The URL of the server can hold a key, so the request goes to the URL that the Gym has.
			route = async () => await gym.mcpServerForHost(serverHost, providers);
			missingDetail = mcpServerGap(serverHost);
			missing = 'gym_unsupported_tool';
		} else {
			let url: URL;
			try {
				url = new URL(request.url);
			} catch {
				return { outcome: 'unsupported', detail: 'The request has no valid URL.' };
			}
			if (!HTTP_SCHEMES.has(url.protocol)) {
				return {
					outcome: 'unsupported',
					detail: `The test world does not serve ${url.protocol} URLs.`,
				};
			}
			host = url.host;
			route = async () => {
				const vendor = await gym.vendorForHost(url.host, nodeType, providers);
				return vendor ? { vendor, url: request.url } : undefined;
			};
			missingDetail = `The test world does not have ${url.host}.`;
			missing = 'gym_unknown_host';
		}

		let target: GymRoute | undefined;
		let response: GymResponse | undefined;
		// One deadline for the whole call, so a Gym that never settles cannot hold the tool call.
		const deadline = new AbortController();
		const timer = setTimeout(() => deadline.abort(), GYM_CALL_TIMEOUT_MS);
		const gymSignal = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
		try {
			target = await untilSettled(route(), signal, deadline.signal);
			if (
				!target &&
				request.protocol !== 'mcp' &&
				nodeType &&
				!HTTP_REQUEST_NODE_TYPES.has(nodeType)
			) {
				// A node whose service the Gym lacks is a missing tool, not a missing host.
				const own = await untilSettled(
					gym.vendorForNodeType(nodeType, providers),
					signal,
					deadline.signal,
				);
				if (!own) missing = 'gym_unsupported_tool';
			}
			if (signal?.aborted) throw stoppedError();
			// closeWorld can run while the Gym looks up the vendor.
			if (!this.isOpen(tenant)) return WORLD_CLOSED;
			if (target) {
				response = await untilSettled(
					tenant.handle(
						target.vendor,
						{
							method: request.method,
							url: target.url,
							headers: request.headers,
							body: request.body,
						},
						{ signal: gymSignal },
					),
					signal,
					deadline.signal,
				);
			}
		} catch (error) {
			if (signal?.aborted) throw stoppedError();
			// A world that closed during the request reports closed, not a failure.
			if (!this.isOpen(tenant)) return WORLD_CLOSED;
			if (deadline.signal.aborted) {
				this.logger.warn('The test world did not answer a request in time', {
					host,
					timeoutMs: GYM_CALL_TIMEOUT_MS,
				});
				return TIMED_OUT;
			}
			this.logger.warn('The test world failed to answer a request', {
				host,
				error: error instanceof Error ? error.message : String(error),
			});
			return { outcome: 'unavailable', detail: 'The test world failed to answer.' };
		} finally {
			clearTimeout(timer);
		}
		// A reply from a world that closed during the request is never served.
		if (!this.isOpen(tenant)) return WORLD_CLOSED;

		if (!target) {
			return await this.fallBack(world, request, call, missing, {
				outcome: 'unsupported',
				detail: missingDetail,
			});
		}
		const { vendor } = target;
		const unsupportedRoute: SimulatedReply = {
			outcome: 'unsupported',
			detail: `The test world does not support ${request.method} ${host}${new URL(target.url).pathname} yet.`,
		};
		// No reply: a host that the vendor does not simulate after all. Not a gap to fill.
		if (!response) return unsupportedRoute;
		if (response.statusCode === 501) {
			return await this.fallBack(
				world,
				request,
				call,
				'gym_unsupported_tool',
				unsupportedRoute,
				vendor,
			);
		}
		if (response.statusCode === 401) {
			return await this.fallBack(
				world,
				request,
				call,
				'gym_auth_unsupported',
				{
					outcome: 'unsupported',
					detail: `The test world does not accept the sign-in of ${vendor} yet.`,
				},
				vendor,
			);
		}
		if (response.statusCode === 507) {
			return { outcome: 'unavailable', detail: 'The test world is full.' };
		}
		if (response.statusCode === 413) {
			return { outcome: 'unavailable', detail: 'The request is too large for the test world.' };
		}

		this.track(world, request, call, { servedBy: 'gym', vendor });
		// The tool call's action mode decides, not the HTTP method: a search can use POST. So
		// `world_write` shows only on a call that n8n holds as a send or change.
		const evidence: ToolCallEvidence = actionMode === 'write_hold' ? 'world_write' : 'world_read';
		return {
			outcome: 'served',
			source: 'world_state',
			evidence: [evidence],
			status: response.statusCode,
			headers: response.headers,
			body: response.body,
		};
	}

	/**
	 * The LLM mock answers a call that the Gym cannot serve. Without the LLM mock the call gets
	 * `unserved`, so it is blocked.
	 */
	private async fallBack(
		world: GymWorld,
		request: OutboundRequest,
		call: ToolCallContext,
		reason: ToolCallFallbackReason,
		unserved: SimulatedReply,
		vendor?: string,
	): Promise<SimulatedReply> {
		const fallback = this.fallback();
		if (!fallback) return unserved;
		let mock: SimulationWorld;
		try {
			mock = await untilSettled(this.fallbackWorldOf(world, fallback), call.signal, NEVER);
		} catch (error) {
			if (call.signal?.aborted) throw stoppedError();
			this.logger.warn('The LLM mock did not open a world for a test chat', {
				agentId: world.input.agent.agentId,
				error: error instanceof Error ? error.message : String(error),
			});
			return { outcome: 'unavailable', detail: 'The LLM mock could not start.' };
		}
		if (!this.isOpen(world.tenant)) return WORLD_CLOSED;
		const reply = await mock.handleRequest(request, call);
		if (!this.isOpen(world.tenant)) return WORLD_CLOSED;
		return this.asFallback(reply, world, request, call, reason, vendor);
	}

	/** The LLM mock sees the same agent and first message as the Gym world, so its replies fit. */
	private async fallbackWorldOf(
		world: GymWorld,
		fallback: SimulationBackend,
	): Promise<SimulationWorld> {
		world.fallbackWorld ??= fallback.openWorld(world.input).catch((error: unknown) => {
			// A later call can try again.
			world.fallbackWorld = undefined;
			throw error;
		});
		return await world.fallbackWorld;
	}

	/**
	 * Labels a reply of the LLM mock as made up, with the reason, and records the fallback. A test
	 * chat logs each reason one time, so a Gym that is down does not log a line for each call.
	 */
	private asFallback(
		reply: SimulatedReply,
		scope: FallbackScope,
		request: OutboundRequest,
		call: ToolCallContext,
		reason: ToolCallFallbackReason,
		vendor?: string,
	): SimulatedReply {
		if (reply.outcome !== 'served') return reply;
		const { input, loggedReasons } = scope;
		if (!loggedReasons.has(reason)) {
			loggedReasons.add(reason);
			this.logger.info('The LLM mock made up the reply of a test chat call', {
				agentId: input.agent.agentId,
				testChatId: input.testChatId,
				reason,
				vendor,
				nodeType: call.nodeType,
			});
		}
		this.track(scope, request, call, { servedBy: 'llm-mock', fallbackReason: reason, vendor });
		return { ...reply, source: 'made_up', fallbackReason: reason };
	}

	/** Names, service and reasons only: never the request, the reply or the host. */
	private track(
		scope: FallbackScope,
		request: OutboundRequest,
		call: ToolCallContext,
		outcome:
			| { servedBy: 'gym'; vendor: string }
			| { servedBy: 'llm-mock'; fallbackReason: ToolCallFallbackReason; vendor?: string },
	): void {
		const { input, lostWorld } = scope;
		scope.lostWorld = undefined;
		const common = {
			agent_id: input.agent.agentId,
			user_id: input.ownerId,
			...(outcome.vendor ? { vendor: outcome.vendor } : {}),
			...(call.nodeType ? { node_type: call.nodeType } : {}),
			protocol: request.protocol,
			...(lostWorld ? { world_lost_reason: lostWorld } : {}),
		};
		this.telemetry.track(
			TELEMETRY_EVENT.AGENTS.AGENT_TEST_REQUEST_SIMULATED,
			outcome.servedBy === 'gym'
				? { ...common, served_by: 'gym' }
				: { ...common, served_by: 'llm-mock', fallback_reason: outcome.fallbackReason },
		);
	}
}

/** A tool that the Gym does not have. The LLM mock can answer it in place of the Gym. */
function isGymGap(capability: ToolTestCapability): boolean {
	return capability.testability === 'blocked' && capability.reason === 'unsupported_by_simulator';
}

const GYM_MISSING = 'No module provides the test world.';

const GYM_NOT_LOADED = 'The test world did not load on this instance.';

const WORLD_CLOSED: SimulatedReply = {
	outcome: 'unavailable',
	detail: 'The test world is closed.',
};

const TIMED_OUT: SimulatedReply = {
	outcome: 'unavailable',
	detail: `The test world did not answer within ${GYM_CALL_TIMEOUT_MS / 1000} seconds.`,
};

const KIND_GAPS: Partial<Record<SimulatedTool['kind'], string>> = {
	web_search: 'The test world does not have web search yet.',
};

const MCP_SERVER_WITHOUT_HOST = 'The test world cannot find the host of this MCP server.';

/** Where the Gym sends a request: the vendor that answers, and the URL it answers on. */
type GymRoute = { vendor: string; url: string };

function mcpServerGap(host: string): string {
	return `The test world does not have an MCP server for ${host} yet.`;
}

/** The host of an MCP server, from the origin of its URL. */
function mcpServerHost(origin: string | undefined): string | undefined {
	if (!origin) return undefined;
	try {
		const url = new URL(origin);
		return HTTP_SCHEMES.has(url.protocol) && url.host ? url.host : undefined;
	} catch {
		return undefined;
	}
}

function unsupportedTool(tool: SimulatedTool, detail: string): ToolTestCapability {
	return {
		toolName: tool.toolName,
		kind: tool.kind,
		testability: 'blocked',
		reason: 'unsupported_by_simulator',
		detail,
	};
}

function stoppedError() {
	return new OperationalError('The test run was stopped.');
}

/** Waits for the Gym for the time of one call at most, and not after the run stops. */
async function beforeDeadline<T>(work: Promise<T>, run?: AbortSignal): Promise<T> {
	const deadline = new AbortController();
	const timer = setTimeout(() => deadline.abort(), GYM_CALL_TIMEOUT_MS);
	try {
		return await untilSettled(work, run, deadline.signal);
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Stops waiting for the Gym when the run stops or the deadline passes, even if the Gym ignores
 * the signal. A stopped run wins over a deadline that passes at the same time.
 */
async function untilSettled<T>(
	work: Promise<T>,
	run: AbortSignal | undefined,
	deadline: AbortSignal,
): Promise<T> {
	return await new Promise<T>((resolve, reject) => {
		const onStop = () => reject(stoppedError());
		const onDeadline = () => reject(new OperationalError('The test world did not answer in time.'));
		run?.addEventListener('abort', onStop, { once: true });
		deadline.addEventListener('abort', onDeadline, { once: true });
		work.then(resolve, reject).finally(() => {
			run?.removeEventListener('abort', onStop);
			deadline.removeEventListener('abort', onDeadline);
		});
		// The abort event does not fire again for a signal that is already aborted.
		if (run?.aborted) onStop();
		else if (deadline.aborted) onDeadline();
	});
}
