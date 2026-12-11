import { isLazyService, type LazyServiceDefinition, type ServiceDefinition } from './service';

/** How n8n sends the token that a tenant minted for a service. */
export interface ProviderAuth {
	/** The request header that carries the token, in lower case. */
	header: string;
	/** The text before the token, for example `Bearer `. */
	prefix: string;
}

/** A service of a provider, known without loading its code. */
export interface ProviderService {
	/** The slug of the service, unique in the Gym. A tenant mints a credential for it. */
	slug: string;
	/** The hosts the service answers. `*.example.com` matches each subdomain. */
	hosts: string[];
	auth: ProviderAuth;
	/**
	 * `true` when this service answers a host that several services share, whatever the node.
	 * Its tokens are valid for each API on the shared hosts. At most one service of a Gym sets it
	 * for a host.
	 */
	sharedHostDefault?: boolean;
}

/** A credential type of n8n that a provider serves. */
export interface ProviderCredentialType {
	/** The slug of the service whose token stands in for the credential. */
	service: string;
	/**
	 * The field of the credential that holds the secret the service signs its events with, for
	 * example `signatureSecret` of `slackApi`. The test world fills it with the secret of the tenant.
	 */
	signingSecretField?: string;
}

/**
 * One simulated product, for example Slack. A provider declares what n8n needs to route a tool
 * call to it, and loads the code of its services on first use. See `PROVIDERS.md`.
 */
export interface ProviderDefinition {
	/** The name of the folder in `src/providers`, for example `google-sheets`. Unique in a Gym. */
	id: string;
	/** A name for people, for example `Google Sheets`. */
	title: string;
	/**
	 * The version of the records that the provider saves in a tenant snapshot. Raise it when a
	 * record or an index of the provider changes shape. A Gym does not read the records of another
	 * version: it keeps them as they are and does not serve the provider in that tenant.
	 */
	version: number;
	services: ProviderService[];
	/**
	 * The namespaces of the store kinds and indexes of the provider: each kind and index name
	 * starts with one of them and a dot, for example `slack.message`.
	 */
	storeNamespaces: string[];
	n8n: {
		/** n8n node type to the slug of the service, for example `n8n-nodes-base.slack: slack`. */
		nodeTypes: Record<string, string>;
		/** n8n credential type to what the provider serves for it. */
		credentialTypes: Record<string, ProviderCredentialType>;
		/**
		 * The URL of each MCP server of the product to the slug of the service that answers it, for
		 * example `https://mcp.linear.app/mcp: linear`. The host must be a host of the service. An
		 * agent MCP server on this host goes to the service in a test chat.
		 */
		mcpServers?: Record<string, string>;
	};
	/**
	 * The code of the services, by slug, with a dynamic `import()`. The Gym calls it once, on the
	 * first use of a service of the provider.
	 */
	load(): Promise<Record<string, ServiceDefinition>>;
}

/** What a Gym tells n8n about a provider: its definition without the code. */
export type ProviderManifest = Omit<ProviderDefinition, 'load'>;

/** A provider of one service that has no provider of its own, for tests and ad hoc services. */
export function providerOfService(
	service: ServiceDefinition | LazyServiceDefinition,
): ProviderDefinition {
	return {
		id: service.slug,
		title: service.slug,
		version: 1,
		services: [
			{
				slug: service.slug,
				hosts: [...service.hosts],
				auth: { header: 'authorization', prefix: 'Bearer ' },
			},
		],
		storeNamespaces: [service.slug],
		n8n: { nodeTypes: {}, credentialTypes: {} },
		load: async () => ({ [service.slug]: isLazyService(service) ? service.load() : service }),
	};
}

export function manifestOf(provider: ProviderDefinition): ProviderManifest {
	const { load: _load, ...manifest } = provider;
	return manifest;
}
