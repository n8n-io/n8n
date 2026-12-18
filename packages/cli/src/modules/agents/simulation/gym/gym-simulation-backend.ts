import { randomUUID } from 'node:crypto';

import type { ToolCallEvidence, ToolTestCapability } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import { OperationalError, UnexpectedError } from '@n8n/errors';

import type {
	OpenWorldInput,
	OutboundRequest,
	SimulatedAgent,
	SimulatedReply,
	SimulatedTool,
	SimulationBackend,
	SimulationWorld,
	SimulatorScope,
	ToolCallContext,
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
 * Simulation backend on the in-process AI Gym. Each test chat world is one Gym tenant. A reply
 * comes from the tenant's state, so a later read sees an earlier write. A request the Gym cannot
 * serve is blocked. Nothing falls back to the LLM mock or to the real service.
 */
@Service()
export class GymSimulationBackend implements SimulationBackend {
	readonly id = 'shared-simulation-layer' as const;

	private readonly tenants = new Map<string, AgentSimulationGymTenant>();

	/**
	 * The imports that passed their deadline, by world ID. Each one ends when the tenant that it
	 * opens is closed. The Gym cannot import a tenant ID that is in use, so a new import of the
	 * world waits for it.
	 */
	private readonly lateImports = new Map<string, Promise<void>>();

	constructor(
		private readonly gymProvider: AgentSimulationGymProvider,
		private readonly logger: Logger,
	) {
		this.logger = this.logger.scoped('agents');
	}

	async describeTools(
		agent: SimulatedAgent,
		{ providers }: SimulatorScope = {},
	): Promise<ToolTestCapability[]> {
		const gym = this.gymProvider.get();
		if (!gym) {
			return agent.tools.map((tool) => ({
				toolName: tool.toolName,
				kind: tool.kind,
				testability: 'blocked',
				reason: 'simulator_unavailable',
				detail: GYM_MISSING,
			}));
		}
		return await Promise.all(
			agent.tools.map(async (tool) => await this.describeTool(gym, tool, providers)),
		);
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
		return unsupportedTool(tool, KIND_GAPS[tool.kind] ?? 'The test world cannot run this tool.');
	}

	async openWorld(input: OpenWorldInput): Promise<SimulationWorld> {
		const gym = this.gymProvider.get();
		if (!gym) throw new UnexpectedError(GYM_MISSING);
		// A new world after a restart must not reuse a tenant a previous world held.
		const tenant = await gym.openTenant(`agent-test-${input.testChatId}-${randomUUID()}`);
		return this.worldOf(gym, tenant, input.providers);
	}

	async saveWorld(worldId: string): Promise<string | undefined> {
		const tenant = this.tenants.get(worldId);
		if (!tenant) throw new UnexpectedError('The test world is closed.');
		return tenant.export ? await beforeDeadline(tenant.export()) : undefined;
	}

	async restoreWorld(
		worldId: string,
		saved: unknown,
		{ providers }: SimulatorScope = {},
	): Promise<SimulationWorld> {
		const gym = this.gymProvider.get();
		if (!gym) throw new UnexpectedError(GYM_MISSING);
		const importTenant = gym.importTenant?.bind(gym);
		if (!importTenant) {
			throw new OperationalError('The test world of this instance cannot restore a saved world.');
		}
		// This main can still hold an older copy of the world. The Gym cannot import a tenant ID
		// that is in use, so the older copy closes first.
		await this.closeWorld(worldId);
		// An earlier restore of this world can pass its deadline while its import still runs. That
		// import can still open the tenant ID, so this import starts after its tenant is closed.
		const earlier = this.lateImports.get(worldId);
		const importing = (async () => {
			await earlier;
			return await importTenant(worldId, saved);
		})();
		try {
			return this.worldOf(gym, await beforeDeadline(importing), providers);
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

	private worldOf(
		gym: AgentSimulationGym,
		tenant: AgentSimulationGymTenant,
		providers: string[] | undefined,
	): SimulationWorld {
		this.tenants.set(tenant.id, tenant);
		return {
			worldId: tenant.id,
			backend: this.id,
			handleRequest: async (request, call) =>
				await this.handleRequest(gym, tenant, request, { ...call, providers }),
			credentialValues: async (credentialType, call) =>
				await this.credentialValues(gym, tenant, credentialType, providers, call?.signal),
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
		const tenant = this.tenants.get(worldId);
		this.tenants.delete(worldId);
		if (tenant) await beforeDeadline(tenant.close());
	}

	private isOpen(tenant: AgentSimulationGymTenant): boolean {
		return this.tenants.get(tenant.id) === tenant;
	}

	private async handleRequest(
		gym: AgentSimulationGym,
		tenant: AgentSimulationGymTenant,
		request: OutboundRequest,
		{ signal, actionMode, nodeType, providers }: ToolCallContext & SimulatorScope,
	): Promise<SimulatedReply> {
		// A stopped run neither starts nor waits for a reply. The session then blocks the call.
		if (signal?.aborted) throw stoppedError();
		if (!this.isOpen(tenant)) return WORLD_CLOSED;
		if (request.protocol === 'mcp') {
			return { outcome: 'unsupported', detail: KIND_GAPS.mcp };
		}
		if (request.protocol === 'web_search') {
			return { outcome: 'unsupported', detail: KIND_GAPS.web_search };
		}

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

		const { host, pathname } = url;
		let vendor: string | undefined;
		let response: GymResponse | undefined;
		// One deadline for the whole call, so a Gym that never settles cannot hold the tool call.
		const deadline = new AbortController();
		const timer = setTimeout(() => deadline.abort(), GYM_CALL_TIMEOUT_MS);
		const gymSignal = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
		try {
			vendor = await untilSettled(
				gym.vendorForHost(host, nodeType, providers),
				signal,
				deadline.signal,
			);
			if (signal?.aborted) throw stoppedError();
			// closeWorld can run while the Gym looks up the vendor.
			if (!this.isOpen(tenant)) return WORLD_CLOSED;
			if (!vendor)
				return { outcome: 'unsupported', detail: `The test world does not have ${host}.` };
			response = await untilSettled(
				tenant.handle(
					vendor,
					{
						method: request.method,
						url: request.url,
						headers: request.headers,
						body: request.body,
					},
					{ signal: gymSignal },
				),
				signal,
				deadline.signal,
			);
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

		if (!response || response.statusCode === 501) {
			return {
				outcome: 'unsupported',
				detail: `The test world does not support ${request.method} ${host}${pathname} yet.`,
			};
		}
		if (response.statusCode === 507) {
			return { outcome: 'unavailable', detail: 'The test world is full.' };
		}
		if (response.statusCode === 413) {
			return { outcome: 'unavailable', detail: 'The request is too large for the test world.' };
		}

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
}

const GYM_MISSING = 'No module provides the test world.';

const WORLD_CLOSED: SimulatedReply = {
	outcome: 'unavailable',
	detail: 'The test world is closed.',
};

const TIMED_OUT: SimulatedReply = {
	outcome: 'unavailable',
	detail: `The test world did not answer within ${GYM_CALL_TIMEOUT_MS / 1000} seconds.`,
};

const KIND_GAPS: Partial<Record<SimulatedTool['kind'], string>> = {
	mcp: 'The test world does not have MCP servers yet.',
	web_search: 'The test world does not have web search yet.',
};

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
