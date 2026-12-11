import { randomUUID } from 'node:crypto';

import type { ToolCallEvidence, ToolTestCapability } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import { OperationalError, UnexpectedError } from '@n8n/errors';
import { isRecord } from '@n8n/utils/is-record';

import {
	type OpenWorldInput,
	type OutboundRequest,
	type SimulatedAgent,
	type SimulatedReply,
	type SimulatedTool,
	type SimulationBackend,
	type SimulationWorld,
	SimulatorUnavailableError,
	type ToolCallContext,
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
 * Credential types with a field for the secret that the service signs its events with, for a
 * Gym that does not name them itself (`PackagedAiGym`). The trigger node of the service checks
 * an event against this field.
 */
const SIGNING_SECRET_FIELDS: Record<string, { vendor: string; field: string }> = {
	slackApi: { vendor: 'slack', field: 'signatureSecret' },
	slackOAuth2Api: { vendor: 'slack', field: 'signatureSecret' },
};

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
		const unavailable = gym ? await this.loadFailure(gym) : GYM_MISSING;
		if (!gym || unavailable) {
			return agent.tools.map((tool) => ({
				toolName: tool.toolName,
				kind: tool.kind,
				testability: 'blocked',
				reason: 'simulator_unavailable',
				detail: unavailable,
			}));
		}
		return await Promise.all(agent.tools.map(async (tool) => await this.describeTool(gym, tool)));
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
			const off = await gym.turnedOff?.({ nodeType: tool.nodeType });
			return unsupportedTool(
				tool,
				off ? turnedOffDetail(off) : `The test world does not have ${tool.nodeType} yet.`,
			);
		}
		return unsupportedTool(tool, KIND_GAPS[tool.kind] ?? 'The test world cannot run this tool.');
	}

	async openWorld({ testChatId }: OpenWorldInput): Promise<SimulationWorld> {
		const gym = this.gymProvider.get();
		if (!gym) throw new UnexpectedError(GYM_MISSING);
		const unavailable = await this.loadFailure(gym);
		if (unavailable) throw new SimulatorUnavailableError(unavailable);
		// A new world after a restart must not reuse a tenant a previous world held.
		const tenant = await gym.openTenant(`agent-test-${testChatId}-${randomUUID()}`);
		return this.worldOf(gym, tenant);
	}

	/** `undefined` when the Gym cannot export its tenants. */
	async saveWorld(worldId: string): Promise<unknown> {
		const tenant = this.tenants.get(worldId);
		if (!tenant) throw new UnexpectedError('The test world is closed.');
		if (!tenant.export) return undefined;
		return await beforeDeadline(tenant.export());
	}

	async restoreWorld(worldId: string, saved: unknown): Promise<SimulationWorld> {
		const gym = this.gymProvider.get();
		if (!gym) throw new UnexpectedError(GYM_MISSING);
		const unavailable = await this.loadFailure(gym);
		if (unavailable) throw new SimulatorUnavailableError(unavailable);
		if (!gym.importTenant) throw new SimulatorUnavailableError(GYM_CANNOT_IMPORT);
		return this.worldOf(gym, await beforeDeadline(gym.importTenant(worldId, saved)));
	}

	private worldOf(gym: AgentSimulationGym, tenant: AgentSimulationGymTenant): SimulationWorld {
		this.tenants.set(tenant.id, tenant);
		return {
			worldId: tenant.id,
			backend: this.id,
			handleRequest: async (request, call) => await this.handleRequest(gym, tenant, request, call),
			credentialValues: async (credentialType) =>
				await this.credentialValues(gym, tenant, credentialType),
		};
	}

	/**
	 * A tool waits for these values before it sends a request. So a Gym that fails or never
	 * settles gives no value: the credential keeps its placeholder and the tool call goes on.
	 */
	private async credentialValues(
		gym: AgentSimulationGym,
		tenant: AgentSimulationGymTenant,
		credentialType: string,
	): Promise<Record<string, string> | undefined> {
		if (!this.isOpen(tenant)) return undefined;
		try {
			const signing = gym.signingSecretField
				? await beforeDeadline(gym.signingSecretField(credentialType))
				: SIGNING_SECRET_FIELDS[credentialType];
			if (!signing) return undefined;
			const secret = await beforeDeadline(tenant.signingSecret(signing.vendor));
			// closeWorld can run while the tenant looks up the secret.
			if (!secret || !this.isOpen(tenant)) return undefined;
			return { [signing.field]: secret };
		} catch (error) {
			this.logger.warn('The test world gave no credential value', {
				credentialType,
				error: error instanceof Error ? error.message : String(error),
			});
			return undefined;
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
		{ signal, actionMode, nodeType }: ToolCallContext,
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
			vendor = await untilSettled(gym.vendorForHost(host, nodeType), signal, deadline.signal);
			if (signal?.aborted) throw stoppedError();
			// closeWorld can run while the Gym looks up the vendor.
			if (!this.isOpen(tenant)) return WORLD_CLOSED;
			if (!vendor) {
				const off = gym.turnedOff
					? await untilSettled(gym.turnedOff({ host, nodeType }), signal, deadline.signal)
					: undefined;
				return {
					outcome: 'unsupported',
					detail: off ? turnedOffDetail(off) : `The test world does not have ${host}.`,
				};
			}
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
				detail:
					(response && gapDetail(response.body)) ??
					`The test world does not support ${request.method} ${host}${pathname} yet.`,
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

const GYM_CANNOT_IMPORT = 'The test world of this instance cannot restore a saved world.';

const GYM_NOT_LOADED =
	'The test world did not load on this instance. The server log shows the cause.';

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

/**
 * The words of a 501 of the Gym: what the service does not support, and what it supports. The
 * model reads them, so it can pick another tool, and the user sees them in the test chat.
 */
function gapDetail(body: unknown): string | undefined {
	if (!isRecord(body)) return undefined;
	const detail = typeof body.detail === 'string' ? body.detail : undefined;
	const message =
		isRecord(body.error) && typeof body.error.message === 'string' ? body.error.message : undefined;
	const text = detail ?? message;
	// A sentence of the Gym, not a stack or a body of unknown size.
	return text && text.length <= 600 && text.includes('test world') ? text : undefined;
}

function turnedOffDetail(service: string): string {
	return `The test world of this instance does not simulate ${service}. An admin can turn it on with N8N_AGENTS_SIMULATION_GYM_PROVIDERS.`;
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

/** Waits for the Gym for the time of one call at most. */
async function beforeDeadline<T>(work: Promise<T>): Promise<T> {
	const deadline = new AbortController();
	const timer = setTimeout(() => deadline.abort(), GYM_CALL_TIMEOUT_MS);
	try {
		return await untilSettled(work, undefined, deadline.signal);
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
