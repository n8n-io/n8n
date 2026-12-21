import { Service } from '@n8n/di';

/**
 * What a test chat needs from the in-process AI Gym (`@n8n/ai-gym`). The module that loads the Gym
 * binds it to `AgentSimulationGymProvider`.
 *
 * The port speaks in Gym vendors and requests. The Gym mints the token a tenant accepts and signs
 * the request itself, so no stored credential reaches it. The port gives n8n only the signing
 * secret that a world signs its events with, for example Slack's, and never a stored credential.
 */
export interface AgentSimulationGym {
	/**
	 * Resolves when the Gym can serve requests. Rejects when it cannot run on this instance, for
	 * example when its package does not load.
	 */
	ready(): Promise<void>;

	/**
	 * The Gym vendor that serves an n8n node type, for example `slack` for `n8n-nodes-base.slack`.
	 * With `providers`, only a vendor of these providers counts.
	 */
	vendorForNodeType(nodeType: string, providers?: string[]): Promise<string | undefined>;

	/**
	 * The Gym vendor that serves a host, for example `slack` for `slack.com`. When more than one
	 * vendor has the host, `nodeType` is the node that sends the request and selects its own vendor.
	 * When its own vendor does not serve the host, the shared default of the host serves it.
	 * `undefined` when no vendor, or no single vendor, serves the host for that node. With
	 * `providers`, only a vendor of these providers counts.
	 */
	vendorForHost(host: string, nodeType?: string, providers?: string[]): Promise<string | undefined>;

	/**
	 * The MCP server that the Gym simulates on a host, for example the Linear MCP server on
	 * `mcp.linear.app`. `undefined` when no provider, or more than one, declares an MCP server on
	 * the host. With `providers`, only an MCP server of these providers counts.
	 */
	mcpServerForHost(host: string, providers?: string[]): Promise<GymMcpServer | undefined>;

	/**
	 * The fields of an n8n credential type that the test world fills, as the provider of its vendor
	 * declares them. `undefined` when no vendor, of `providers` when given, serves the type.
	 */
	credentialFields(
		credentialType: string,
		providers?: string[],
	): Promise<GymCredentialFields | undefined>;

	/** Opens an empty tenant. Each test chat world gets its own. */
	openTenant(id: string): Promise<AgentSimulationGymTenant>;

	/**
	 * Opens a tenant from the parsed value of `AgentSimulationGymTenant.export`, also of another
	 * process.
	 * Optional: a Gym without it cannot restore a saved world.
	 */
	importTenant?(id: string, exported: unknown): Promise<AgentSimulationGymTenant>;
}

export interface GymCredentialFields {
	/** The Gym vendor that stands in for the credential. */
	vendor: string;
	/** The field that gets the secret the tenant signs the events of the vendor with. */
	signingSecretField?: string;
	/** The fields that the node builds its URL from, with their values in the test world. */
	urlFields?: Record<string, string>;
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
	 * - status 401: the Gym did not accept the sign-in that the tenant gave the request, so the
	 *   service uses a sign-in type that the tenant does not sign yet.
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
	 * The state of the tenant as JSON text. `AgentSimulationGym.importTenant` takes its parsed
	 * value. `undefined`, or no method, when the tenant cannot be saved.
	 */
	export?(): Promise<string | undefined>;

	/** Frees the tenant. Safe to call more than once. */
	close(): Promise<void>;
}

/** An MCP server of a Gym vendor. It shares the tenant, and so the data, with the vendor API. */
export interface GymMcpServer {
	vendor: string;
	/** The URL that the Gym answers the server on. */
	url: string;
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
