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

/**
 * Same read set as the held-action classifier, so a request it holds is never shown as a read.
 * A POST read still counts as a write here: only the tool call's action mode can tell them apart.
 */
const READ_METHODS = new Set(['GET', 'HEAD']);

const HTTP_SCHEMES = new Set(['http:', 'https:']);

/** The Gym answers these when a tenant or a request is over its fixed capacity. */
const CAPACITY_STATUSES = new Set([413, 507]);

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

	constructor(
		private readonly gymProvider: AgentSimulationGymProvider,
		private readonly logger: Logger,
	) {
		this.logger = this.logger.scoped('agents');
	}

	async describeTools(agent: SimulatedAgent): Promise<ToolTestCapability[]> {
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
		return await Promise.all(agent.tools.map(async (tool) => await this.describeTool(gym, tool)));
	}

	private async describeTool(
		gym: AgentSimulationGym,
		tool: SimulatedTool,
	): Promise<ToolTestCapability> {
		const simulated = {
			toolName: tool.toolName,
			kind: tool.kind,
			testability: 'simulated',
		} as const;
		if (PER_REQUEST_KINDS.has(tool.kind)) return simulated;
		if (tool.kind === 'node' && tool.nodeType) {
			if (HTTP_REQUEST_NODE_TYPES.has(tool.nodeType)) return simulated;
			if (await gym.vendorForNodeType(tool.nodeType)) return simulated;
			return unsupportedTool(tool, `The test world does not have ${tool.nodeType} yet.`);
		}
		return unsupportedTool(tool, KIND_GAPS[tool.kind] ?? 'The test world cannot run this tool.');
	}

	async openWorld({ testChatId }: OpenWorldInput): Promise<SimulationWorld> {
		const gym = this.gymProvider.get();
		if (!gym) throw new UnexpectedError(GYM_MISSING);
		// A new world after a restart must not reuse a tenant a previous world held.
		const tenant = await gym.openTenant(`agent-test-${testChatId}-${randomUUID()}`);
		this.tenants.set(tenant.id, tenant);
		return {
			worldId: tenant.id,
			backend: this.id,
			handleRequest: async (request, call) =>
				await this.handleRequest(gym, tenant, request, call.signal),
		};
	}

	async closeWorld(worldId: string): Promise<void> {
		const tenant = this.tenants.get(worldId);
		this.tenants.delete(worldId);
		await tenant?.close();
	}

	private isOpen(tenant: AgentSimulationGymTenant): boolean {
		return this.tenants.get(tenant.id) === tenant;
	}

	private async handleRequest(
		gym: AgentSimulationGym,
		tenant: AgentSimulationGymTenant,
		request: OutboundRequest,
		signal: AbortSignal | undefined,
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
			vendor = await untilSettled(gym.vendorForHost(host), signal, deadline.signal);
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
		if (CAPACITY_STATUSES.has(response.statusCode)) {
			return { outcome: 'unavailable', detail: 'The test world is full.' };
		}

		const evidence: ToolCallEvidence = READ_METHODS.has(request.method.toUpperCase())
			? 'world_read'
			: 'world_write';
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
