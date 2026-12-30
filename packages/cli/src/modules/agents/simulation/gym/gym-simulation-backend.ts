import { randomUUID } from 'node:crypto';

import type { ToolCallEvidence, ToolCallFallbackReason, ToolTestCapability } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { TelemetryProxy } from '@n8n/backend-services';
import { Service } from '@n8n/di';
import { OperationalError, UnexpectedError } from '@n8n/errors';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { isRecord } from '@n8n/utils/is-record';

import { SharedWork } from '@/utils/shared-work';

import { safeTrack } from '../safe-testing-telemetry';
import { SimulationBackendRegistry } from '../simulation-backend-registry';
import {
	AGENT_MODEL_FAILED_DETAIL,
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
	validReply,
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

/** A Gym call that does not settle in this time is reported as unavailable. */
export const GYM_CALL_TIMEOUT_MS = 30_000;

/**
 * A call that the LLM mock answers in place of the Gym, and that does not settle in this time, is
 * reported as unavailable. The LLM mock opens its world on the first such call, with the same limit. It is the time limit of the first model call of the LLM mock, so its
 * retries cannot hold the tool call. An LLM mock world that still opens then stops too.
 */
export const LLM_MOCK_CALL_TIMEOUT_MS = 120_000;

/** The test chat world that a fallback reply belongs to. */
interface FallbackScope {
	input: OpenWorldInput;
	/** The fallback reasons that this world logged. A chat logs each reason one time. */
	loggedReasons: Set<ToolCallFallbackReason>;
	/** Why the chat lost its earlier world. The first answered request reports it, then it clears. */
	lostWorld?: WorldLostReason;
}

interface GymWorld {
	tenant: AgentSimulationGymTenant;
	/** An MCP request names only its server, so the world keeps the host of each server. */
	mcpHosts: ReadonlyMap<string, string>;
	/** The AI Gym providers of the chat. Absent: all of them. */
	providers: string[] | undefined;
	/** The chat that opened or restored the world. */
	scope: FallbackScope;
	/** The world of the LLM mock that answers what the Gym cannot. Opens on the first such call. */
	fallbackWorld?: SharedWork<SimulationWorld>;
	/** The saved world of the LLM mock, for a restored world. The first such call restores it. */
	savedFallback?: unknown;
}

/**
 * Simulation backend on the in-process AI Gym. Each test chat world is one Gym tenant. A reply
 * comes from the tenant's state, so a later read sees an earlier write. An MCP server goes to the
 * MCP server that a provider declares on its host, in the same tenant as the node tools.
 *
 * When the Gym cannot serve a call, the LLM mock makes up the reply, and the reply carries the
 * reason. When the Gym does not load, the LLM mock answers every call. Such a world stays on the
 * LLM mock when another main restores it, also when the Gym loads there. Without the LLM mock
 * such a call is blocked. Nothing ever goes to the real service.
 *
 * A saved world holds the saved world of its LLM mock, when the LLM mock can save it. So after a
 * restore, the LLM mock answers from the same scenario. A world saved without it gets a new
 * scenario from the chat input.
 *
 * A call falls back only when the Gym has no answer for it: an MCP or web search call, a host or
 * a node that the Gym does not have, a route that the Gym answers with 501, or a sign-in that the
 * Gym does not accept (401). The LLM mock does not read or change the tenant. So a later Gym read
 * does not see a write that the LLM mock answered, and the two worlds can disagree. Each reply of
 * the LLM mock is recorded as made up, with its reason.
 *
 * A held write never goes to the Gym later. When the user runs it from the test chat, it goes to
 * the real service one time, whichever backend answered it during the chat.
 */
@Service()
export class GymSimulationBackend implements SimulationBackend {
	readonly id = 'shared-simulation-layer' as const;

	/** A world knows the host of each MCP server, so a new host needs a new world. */
	readonly worldDependsOnDraftConnections = true;

	private readonly worlds = new Map<string, GymWorld>();

	/**
	 * Worlds of the LLM mock that this backend opened because the Gym did not load: the LLM mock
	 * world ID by world ID. The two differ for a world that this main restored.
	 */
	private readonly fallbackOnlyWorlds = new Map<string, string>();

	/**
	 * The imports that passed their deadline, by world ID. Each one ends when the tenant that it
	 * opens is closed. The Gym cannot import a tenant ID that is in use, so a new import of the
	 * world waits for it.
	 */
	private readonly lateImports = new Map<string, Promise<void>>();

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
		// Each request can go to any host, so the LLM mock can answer some of them.
		const perRequest = this.fallback()
			? { ...simulated, mayUseAgentModel: true as const }
			: simulated;
		if (PER_REQUEST_KINDS.has(tool.kind)) return perRequest;
		if (tool.kind === 'node' && tool.nodeType) {
			if (HTTP_REQUEST_NODE_TYPES.has(tool.nodeType)) return perRequest;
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
		const { signal, ...chat } = input;
		const gym = this.gymProvider.get();
		const unavailable = gym ? await this.loadFailure(gym) : GYM_MISSING;
		if (!gym || unavailable) {
			const fallback = this.fallback();
			if (fallback) return await this.openFallbackOnlyWorld(fallback, chat, { signal });
			if (!gym) throw new UnexpectedError(GYM_MISSING);
			throw new SimulatorUnavailableError(GYM_NOT_LOADED);
		}
		// A new world after a restart must not reuse a tenant a previous world held.
		const tenant = await gym.openTenant(`agent-test-${input.testChatId}-${randomUUID()}`);
		return this.worldOf(gym, tenant, chat.providers, chat);
	}

	/**
	 * Without the Gym, the LLM mock answers each call. Such a world keeps only the scenario of the
	 * LLM mock, and only when the LLM mock can save its worlds.
	 */
	async worldsKeepState(): Promise<boolean> {
		const gym = this.gymProvider.get();
		if (gym !== undefined && (await this.loadFailure(gym)) === undefined) return true;
		return this.fallback()?.saveWorld !== undefined;
	}

	async saveWorld(worldId: string): Promise<string | undefined> {
		const mockWorldId = this.fallbackOnlyWorlds.get(worldId);
		if (mockWorldId !== undefined) {
			const mock = await this.saveFallbackWorld(worldId, Promise.resolve(mockWorldId));
			return withMock(JSON.stringify(FALLBACK_ONLY_WORLD).slice(0, -1), mock);
		}
		const world = this.worlds.get(worldId);
		if (!world) throw new UnexpectedError('The test world is closed.');
		const { tenant } = world;
		const exported = tenant.export ? await beforeDeadline(tenant.export()) : undefined;
		if (exported === undefined) return undefined;
		const mock = world.fallbackWorld
			? await this.saveFallbackWorld(
					worldId,
					world.fallbackWorld.result.then(({ worldId: id }) => id),
					world.savedFallback,
				)
			: world.savedFallback === undefined
				? undefined
				: JSON.stringify(world.savedFallback);
		if (mock === undefined) return exported;
		return withMock(`{"format":"${GYM_WORLD_WITH_MOCK}","tenant":${exported}`, mock);
	}

	/**
	 * Best effort: without the saved LLM mock world, a restore makes a new scenario. The save
	 * waits for the LLM mock world for the time of one LLM mock call at most, so an LLM mock that
	 * does not open its world cannot hold the end of a turn. That world gave no reply yet, so the
	 * save keeps the LLM mock world that it restores (`restoring`), when it has one.
	 */
	private async saveFallbackWorld(
		worldId: string,
		mockWorldId: Promise<string>,
		restoring?: unknown,
	): Promise<string | undefined> {
		const deadline = new AbortController();
		const timer = setTimeout(() => deadline.abort(), LLM_MOCK_CALL_TIMEOUT_MS);
		try {
			const saving = (async () => await this.fallback()?.saveWorld?.(await mockWorldId))();
			return await untilSettled(saving, undefined, deadline.signal);
		} catch (error) {
			if (deadline.signal.aborted) {
				this.logger.warn(
					'The LLM mock world of a test chat did not open in time, so it is not saved',
					{
						worldId,
						timeoutMs: LLM_MOCK_CALL_TIMEOUT_MS,
					},
				);
				return restoring === undefined ? undefined : JSON.stringify(restoring);
			}
			this.logger.warn('Failed to save the LLM mock world of a test chat', {
				error: error instanceof Error ? error.message : String(error),
			});
			return undefined;
		} finally {
			clearTimeout(timer);
		}
	}

	async restoreWorld(
		worldId: string,
		saved: unknown,
		input: OpenWorldInput,
	): Promise<SimulationWorld> {
		if (isFallbackOnlyWorld(saved)) {
			const fallback = this.fallback();
			if (!fallback) throw new OperationalError(CANNOT_RESTORE);
			await this.closeWorld(worldId);
			return await this.openFallbackOnlyWorld(fallback, input, {
				worldId,
				savedMock: savedMockOf(saved),
			});
		}
		const savedMock = savedMockOf(saved);
		const tenantState = isGymWorldWithMock(saved) ? saved.tenant : saved;
		const gym = this.gymProvider.get();
		if (!gym) throw new UnexpectedError(GYM_MISSING);
		const importTenant = gym.importTenant?.bind(gym);
		if (!importTenant) {
			throw new OperationalError(CANNOT_RESTORE);
		}
		// This main can still hold an older copy of the world. The Gym cannot import a tenant ID
		// that is in use, so the older copy closes first.
		await this.closeWorld(worldId);
		// An earlier restore of this world can pass its deadline while its import still runs. That
		// import can still open the tenant ID, so this import starts after its tenant is closed.
		const earlier = this.lateImports.get(worldId);
		const importing = (async () => {
			await earlier;
			return await importTenant(worldId, tenantState);
		})();
		try {
			const tenant = await beforeDeadline(importing);
			return this.worldOf(gym, tenant, input.providers, input, savedMock);
		} catch (error) {
			// The import cannot stop. A tenant that it opens after the deadline is closed at once.
			const late: Promise<void> = importing
				.then(
					async (tenant) => await tenant.close(),
					() => undefined,
				)
				.catch(() => undefined)
				.finally(() => {
					if (this.lateImports.get(worldId) === late) this.lateImports.delete(worldId);
				});
			this.lateImports.set(worldId, late);
			throw error;
		}
	}

	/** `input` lets the LLM mock answer for the world with the agent and the chat of the Gym world. */
	private worldOf(
		gym: AgentSimulationGym,
		tenant: AgentSimulationGymTenant,
		providers: string[] | undefined,
		input: OpenWorldInput,
		savedFallback?: unknown,
	): SimulationWorld {
		const mcpHosts = new Map<string, string>();
		for (const tool of input.agent.tools) {
			const host = tool.kind === 'mcp' ? mcpServerHost(tool.origin) : undefined;
			if (host) mcpHosts.set(tool.toolName, host);
		}
		const world: GymWorld = {
			tenant,
			mcpHosts,
			providers,
			scope: { input, loggedReasons: new Set(), lostWorld: input.lostWorld },
			...(savedFallback === undefined ? {} : { savedFallback }),
		};
		this.worlds.set(tenant.id, world);
		return {
			worldId: tenant.id,
			backend: this.id,
			handleRequest: async (request, call) => await this.handleRequest(gym, world, request, call),
			credentialValues: async (credentialType, call) =>
				await this.credentialValues(gym, tenant, credentialType, input.providers, call?.signal),
		};
	}

	/**
	 * The Gym did not load, so the LLM mock answers each call of this world. `worldId` is the ID of
	 * a restored world. A new world takes the ID of its LLM mock world. `savedMock` is the saved
	 * LLM mock world, so the restored world keeps its scenario.
	 */
	private async openFallbackOnlyWorld(
		fallback: SimulationBackend,
		input: OpenWorldInput,
		{ signal, worldId, savedMock }: { signal?: AbortSignal; worldId?: string; savedMock?: unknown },
	): Promise<SimulationWorld> {
		const mock =
			worldId !== undefined && savedMock !== undefined && fallback.restoreWorld
				? await fallback.restoreWorld(worldId, savedMock, input)
				: await fallback.openWorld({ ...input, ...(signal ? { signal } : {}) });
		const id = worldId ?? mock.worldId;
		this.fallbackOnlyWorlds.set(id, mock.worldId);
		const isOpen = () => this.fallbackOnlyWorlds.get(id) === mock.worldId;
		const scope: FallbackScope = { input, loggedReasons: new Set(), lostWorld: input.lostWorld };
		return {
			worldId: id,
			// This backend closes the world, so the session asks this backend.
			backend: this.id,
			handleRequest: async (request, call) => {
				if (!isOpen()) return WORLD_CLOSED;
				if (call.lookup) return { outcome: 'unavailable', detail: GYM_NOT_LOADED };
				const reply = await mock.handleRequest(request, call);
				// A reply from a world that closed during the request is never served.
				if (!isOpen()) return WORLD_CLOSED;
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
	 * The values that the provider of the vendor declares for a credential type: the fields that
	 * the node builds its URL from, and the secret that the trigger node checks events with.
	 *
	 * A tool waits for these values before it sends a request. So a Gym that fails or never
	 * settles gives no value: the credential keeps its placeholder and the tool call goes on.
	 * A stopped run neither starts nor waits for the lookup.
	 */
	private async credentialValues(
		gym: AgentSimulationGym,
		tenant: AgentSimulationGymTenant,
		credentialType: string,
		providers: string[] | undefined,
		signal: AbortSignal | undefined,
	): Promise<Record<string, string> | undefined> {
		if (signal?.aborted || !this.isOpen(tenant)) return undefined;
		// One deadline for the whole lookup, so a Gym that never settles holds the tool call once.
		const deadline = new AbortController();
		const timer = setTimeout(() => deadline.abort(), GYM_CALL_TIMEOUT_MS);
		try {
			const fields = await untilSettled(
				gym.credentialFields(credentialType, providers),
				signal,
				deadline.signal,
			);
			if (!fields) return undefined;
			const values: Record<string, string> = { ...fields.urlFields };
			if (fields.signingSecretField) {
				// The run can stop, or closeWorld can run, while the Gym looks up the fields.
				if (signal?.aborted || !this.isOpen(tenant)) return undefined;
				// A failed secret lookup must not drop the URL fields: the tool still needs its host.
				try {
					const secret = await untilSettled(
						tenant.signingSecret(fields.vendor),
						signal,
						deadline.signal,
					);
					if (secret) values[fields.signingSecretField] = secret;
				} catch (error) {
					if (signal?.aborted) return undefined;
					this.logger.warn('The test world gave no signing secret', {
						credentialType,
						error: error instanceof Error ? error.message : String(error),
					});
				}
			}
			// closeWorld can run while the tenant looks up the values.
			if (!this.isOpen(tenant) || Object.keys(values).length === 0) return undefined;
			return values;
		} catch (error) {
			if (signal?.aborted) return undefined;
			this.logger.warn('The test world gave no credential value', {
				credentialType,
				error: error instanceof Error ? error.message : String(error),
			});
			return undefined;
		} finally {
			clearTimeout(timer);
		}
	}

	/** The world is closed at once. A tenant that never settles cannot hold the end of the run. */
	async closeWorld(worldId: string): Promise<void> {
		const mockWorldId = this.fallbackOnlyWorlds.get(worldId);
		if (mockWorldId !== undefined) {
			this.fallbackOnlyWorlds.delete(worldId);
			await this.fallback()?.closeWorld?.(mockWorldId);
			return;
		}
		const world = this.worlds.get(worldId);
		this.worlds.delete(worldId);
		if (!world) return;
		if (world.fallbackWorld) void this.closeFallbackWorld(world.fallbackWorld.result);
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
		const { providers } = world;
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

		this.track(world.scope, request, call, { servedBy: 'gym', vendor });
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
		const { scope } = world;
		// A lookup gets only what the world holds, so the LLM mock never fills a dropdown.
		if (!fallback || call.lookup) return unserved;
		// A deadline, so an LLM mock that does not answer cannot hold the tool call. A stopped run
		// ends the wait at once.
		const deadline = new AbortController();
		let timer = setTimeout(() => deadline.abort(), LLM_MOCK_CALL_TIMEOUT_MS);
		const timedOut = () => {
			this.logger.warn('The LLM mock did not answer a test chat call in time', {
				agentId: scope.input.agent.agentId,
				testChatId: scope.input.testChatId,
				reason,
				timeoutMs: LLM_MOCK_CALL_TIMEOUT_MS,
			});
			return LLM_MOCK_TIMED_OUT;
		};
		// The LLM mock gets the deadline too, so it can stop a model call that nobody waits for.
		const mockSignal = call.signal
			? AbortSignal.any([call.signal, deadline.signal])
			: deadline.signal;
		try {
			let mock: SimulationWorld;
			try {
				mock = await this.fallbackWorldOf(world, scope, fallback, mockSignal);
			} catch (error) {
				if (call.signal?.aborted) throw stoppedError();
				if (deadline.signal.aborted) return timedOut();
				this.logger.warn('The LLM mock did not open a world for a test chat', {
					agentId: scope.input.agent.agentId,
					error: error instanceof Error ? error.message : String(error),
				});
				return {
					outcome: 'unavailable',
					detail:
						error instanceof SimulatorUnavailableError
							? error.message
							: 'The LLM mock could not start.',
				};
			}
			if (!this.isOpen(world.tenant)) return WORLD_CLOSED;
			// A slow model can use much of the limit to open the world. The reply gets its own limit.
			clearTimeout(timer);
			timer = setTimeout(() => deadline.abort(), LLM_MOCK_CALL_TIMEOUT_MS);
			let reply: SimulatedReply;
			try {
				reply = await untilSettled(
					mock.handleRequest(request, { ...call, signal: mockSignal }),
					call.signal,
					deadline.signal,
				);
			} catch (error) {
				if (call.signal?.aborted) throw stoppedError();
				if (deadline.signal.aborted) return timedOut();
				throw error;
			}
			if (!this.isOpen(world.tenant)) return WORLD_CLOSED;
			return this.asFallback(reply, scope, request, call, reason, vendor);
		} finally {
			clearTimeout(timer);
		}
	}

	/**
	 * The LLM mock sees the same agent and first message as the Gym world, so its replies fit. A
	 * restored world restores the saved LLM mock world, so it keeps its scenario.
	 */
	private async fallbackWorldOf(
		world: GymWorld,
		scope: FallbackScope,
		fallback: SimulationBackend,
		signal: AbortSignal,
	): Promise<SimulationWorld> {
		const { savedFallback } = world;
		world.fallbackWorld ??= new SharedWork(
			async (stop) => {
				// Each restore gets its own LLM mock world ID. An older copy of this world can restore its
				// LLM mock world after it closed. That late restore and its close must not change the LLM
				// mock world of this copy.
				if (savedFallback !== undefined && fallback.restoreWorld) {
					return await fallback.restoreWorld(
						`${world.tenant.id}-${randomUUID()}`,
						savedFallback,
						scope.input,
					);
				}
				const opened = await fallback.openWorld({ ...scope.input, signal: stop });
				// Each call that waited gave up, so nothing uses this late world.
				if (stop.aborted) void this.closeFallbackWorld(Promise.resolve(opened));
				return opened;
			},
			(work) => {
				// A later call can try again.
				if (world.fallbackWorld === work) world.fallbackWorld = undefined;
			},
		);
		// A restore costs nothing and cannot stop, so it goes on for the next call and for the save.
		const canStop = savedFallback === undefined || fallback.restoreWorld === undefined;
		return canStop
			? await world.fallbackWorld.wait(signal)
			: await untilSettled(world.fallbackWorld.result, signal);
	}

	/**
	 * Labels a reply of the LLM mock as made up, with the reason, and records the fallback. A test
	 * chat logs each reason one time, so a Gym that is down does not log a line for each call. A
	 * reply that the session would reject is not served, so it is neither logged nor recorded.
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
		const labeled = validReply({ ...reply, source: 'made_up', fallbackReason: reason });
		if (labeled.outcome !== 'served') return labeled;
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
		return labeled;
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
		// A lookup is not a request of the agent, and it keeps the lost world to report for one.
		if (call.lookup) return;
		// The MCP client lists the tools of a server at the start of each turn. That is not a tool call.
		if (request.protocol === 'mcp' && !isMcpToolCall(request.body)) return;
		const { input, lostWorld } = scope;
		scope.lostWorld = undefined;
		const common = {
			agent_id: input.agent.agentId,
			thread_id: input.testChatId,
			user_id: input.ownerId,
			...(outcome.vendor ? { vendor: outcome.vendor } : {}),
			...(call.nodeType ? { node_type: call.nodeType } : {}),
			protocol: request.protocol,
			...(lostWorld ? { world_lost_reason: lostWorld } : {}),
		};
		safeTrack(
			this.telemetry,
			this.logger,
			TELEMETRY_EVENT.AGENTS.AGENT_TEST_REQUEST_SIMULATED,
			outcome.servedBy === 'gym'
				? { ...common, served_by: 'gym' }
				: { ...common, served_by: 'llm-mock', fallback_reason: outcome.fallbackReason },
		);
	}
}

/** True for the JSON-RPC body that calls an MCP tool. False for the requests that list the tools. */
function isMcpToolCall(body: unknown): boolean {
	return isRecord(body) && body.method === 'tools/call';
}

/** A tool that the Gym does not have. The LLM mock can answer it in place of the Gym. */
function isGymGap(capability: ToolTestCapability): boolean {
	return capability.testability === 'blocked' && capability.reason === 'unsupported_by_simulator';
}

const GYM_MISSING = 'No module provides the test world.';

const GYM_NOT_LOADED = 'The test world did not load on this instance.';

const CANNOT_RESTORE = 'The test world of this instance cannot restore a saved world.';

/** The saved state of a world that only the LLM mock answers. */
const FALLBACK_ONLY_WORLD = { format: 'n8n-llm-mock-only-world' } as const;

/** The saved state of a Gym world, with the saved world of its LLM mock. */
const GYM_WORLD_WITH_MOCK = 'n8n-gym-world-with-llm-mock';

/** Adds the saved LLM mock world to the JSON text of an object that is not closed yet. */
function withMock(open: string, mock: string | undefined): string {
	return mock === undefined ? `${open}}` : `${open},"mock":${mock}}`;
}

function isGymWorldWithMock(saved: unknown): saved is { tenant: unknown; mock: unknown } {
	return (
		typeof saved === 'object' &&
		saved !== null &&
		'format' in saved &&
		saved.format === GYM_WORLD_WITH_MOCK &&
		'tenant' in saved
	);
}

/** The saved LLM mock world. Absent in a world saved without it. */
function savedMockOf(saved: unknown): unknown {
	return (isFallbackOnlyWorld(saved) || isGymWorldWithMock(saved)) && 'mock' in saved
		? saved.mock
		: undefined;
}

function isFallbackOnlyWorld(saved: unknown): saved is object {
	return (
		typeof saved === 'object' &&
		saved !== null &&
		'format' in saved &&
		saved.format === FALLBACK_ONLY_WORLD.format
	);
}

const WORLD_CLOSED: SimulatedReply = {
	outcome: 'unavailable',
	detail: 'The test world is closed.',
};

const TIMED_OUT: SimulatedReply = {
	outcome: 'unavailable',
	detail: `The test world did not answer within ${GYM_CALL_TIMEOUT_MS / 1000} seconds.`,
};

const LLM_MOCK_TIMED_OUT: SimulatedReply = {
	outcome: 'unavailable',
	detail: AGENT_MODEL_FAILED_DETAIL,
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
 * the signal. A stopped run wins over a deadline that passes at the same time. Without a
 * deadline, only a stopped run ends the wait, and no listener is added for a deadline.
 */
async function untilSettled<T>(
	work: Promise<T>,
	run: AbortSignal | undefined,
	deadline?: AbortSignal,
): Promise<T> {
	return await new Promise<T>((resolve, reject) => {
		const onStop = () => reject(stoppedError());
		const onDeadline = () => reject(new OperationalError('The test world did not answer in time.'));
		run?.addEventListener('abort', onStop, { once: true });
		deadline?.addEventListener('abort', onDeadline, { once: true });
		work.then(resolve, reject).finally(() => {
			run?.removeEventListener('abort', onStop);
			deadline?.removeEventListener('abort', onDeadline);
		});
		// The abort event does not fire again for a signal that is already aborted.
		if (run?.aborted) onStop();
		else if (deadline?.aborted) onDeadline();
	});
}
