import { Service } from '@n8n/di';

/**
 * What a test chat needs from the in-process AI Gym: `PackagedAiGym` (`@n8n/ai-gym`, backend `gym`)
 * or `TsAiGym` (`@n8n/ai-gym-ts`, backend `gym-ts`). The module that loads the Gym binds it to
 * `AgentSimulationGymProvider`.
 *
 * The port speaks in Gym vendors and requests, never in n8n credentials: the Gym mints the token a
 * tenant accepts and signs the request itself, so no stored secret reaches it.
 */
export interface AgentSimulationGym {
	/**
	 * Resolves when the Gym can serve requests. Rejects when it cannot run on this instance, for
	 * example when its package or its native addon does not load.
	 */
	ready(): Promise<void>;

	/** The Gym vendor that serves an n8n node type, for example `slack` for `n8n-nodes-base.slack`. */
	vendorForNodeType(nodeType: string): Promise<string | undefined>;

	/**
	 * The Gym vendor that serves a host, for example `slack` for `slack.com`. When more than one
	 * vendor has the host, `nodeType` is the node that sends the request and selects its own vendor.
	 * `undefined` when no vendor, or no single vendor, serves the host for that node.
	 */
	vendorForHost(host: string, nodeType?: string): Promise<string | undefined>;

	/**
	 * The field of an n8n credential type that holds the secret its service signs events with,
	 * and the Gym vendor of that service. `undefined` when the credential type has none. A Gym
	 * without this method gets the fixed list of the simulation backend.
	 */
	signingSecretField?(credentialType: string): Promise<SigningSecretField | undefined>;

	/**
	 * The name of a service that the Gym has but this instance turned off, for a node type or a
	 * host. `undefined` when the Gym never had the service. A test chat says so to the user.
	 */
	turnedOff?(target: { nodeType?: string; host?: string }): Promise<string | undefined>;

	/** Opens an empty tenant. Each test chat world gets its own. */
	openTenant(id: string): Promise<AgentSimulationGymTenant>;

	/**
	 * Opens a tenant from the value of `AgentSimulationGymTenant.export`, also of another
	 * process. Rejects when this Gym cannot import a tenant. Optional.
	 */
	importTenant?(id: string, exported: unknown): Promise<AgentSimulationGymTenant>;
}

/**
 * Holds the Gym once a module binds it. Until then the Gym backend reports the simulator as
 * unavailable, so the order in which modules start does not matter.
 */
@Service()
export class AgentSimulationGymProvider {
	private gym: AgentSimulationGym | undefined;

	bind(gym: AgentSimulationGym): void {
		this.gym = gym;
	}

	get(): AgentSimulationGym | undefined {
		return this.gym;
	}
}

export interface AgentSimulationGymTenant {
	readonly id: string;

	/**
	 * Answers one request for a vendor in this tenant, signed with a token the tenant minted.
	 * `signal` aborts when the test run stops or the call times out, so the Gym can drop the work.
	 *
	 * The Gym signals each outcome that is not a served reply as follows:
	 * - `undefined`: the Gym does not simulate the host.
	 * - status 501: the Gym does not support the route yet.
	 * - status 507: the tenant is full.
	 * - status 413: the request is too large.
	 *
	 * Any other status is the simulated service's own reply. A rejected promise means the Gym
	 * failed to answer.
	 */
	handle(
		vendor: string,
		request: GymRequest,
		options?: { signal?: AbortSignal },
	): Promise<GymResponse | undefined>;

	/**
	 * The secret this tenant signs a vendor's events with, for example Slack's signing secret.
	 * `undefined` when the vendor has none.
	 */
	signingSecret(vendor: string): Promise<string | undefined>;

	/**
	 * The state of the tenant as a JSON-safe value for `AgentSimulationGym.importTenant`.
	 * `undefined` when this Gym cannot export a tenant. Optional.
	 */
	export?(): Promise<unknown>;

	/** Frees the tenant. Safe to call more than once. */
	close(): Promise<void>;
}

export interface SigningSecretField {
	vendor: string;
	field: string;
}

/** The subset of n8n's request options the Gym request handler reads. */
export interface GymRequest {
	method: string;
	url: string;
	headers?: Record<string, string>;
	body?: unknown;
}

export interface GymResponse {
	statusCode: number;
	/** `set-cookie` can be a list. */
	headers: Record<string, string | string[]>;
	body: unknown;
}
