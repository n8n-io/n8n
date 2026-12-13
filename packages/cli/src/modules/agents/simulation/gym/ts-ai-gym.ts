import type { Gym, GymManifest } from '@n8n/ai-gym-ts';
import { Logger } from '@n8n/backend-common';
import { LOWEST_SHUTDOWN_PRIORITY, OnShutdown } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { OperationalError } from '@n8n/errors';

import type {
	AgentSimulationGym,
	AgentSimulationGymTenant,
	GymMcpServer,
} from './agent-simulation-gym';
import { InProcessGymTenantAdapter } from './in-process-gym-tenant';

/**
 * What n8n reads from the providers of the Gym: which service serves a node type or a host, and
 * the provider of each service. The providers declare it, so n8n keeps no list.
 */
interface ProviderIndex {
	byNodeType: Map<string, string>;
	byHost: Map<string, string[]>;
	byHostSuffix: Array<{ suffix: string; vendor: string }>;
	/** The service that answers a host that several services share, whatever the node. */
	sharedHostDefaults: Set<string>;
	providerOf: Map<string, string>;
	/** The MCP servers on each host, in the order of the providers. */
	mcpServersByHost: Map<string, GymMcpServer[]>;
}

interface LoadedGym {
	gym: Gym;
	index: ProviderIndex;
}

/**
 * The TypeScript AI Gym (`@n8n/ai-gym-ts`) in this process, with all its built-in providers. A
 * test chat can limit the providers it uses. The package loads on the first test chat.
 */
@Service()
export class TsAiGym implements AgentSimulationGym {
	private loading: Promise<LoadedGym> | undefined;

	constructor(private readonly logger: Logger) {
		this.logger = this.logger.scoped('agents');
	}

	async ready(): Promise<void> {
		await this.load();
	}

	async vendorForNodeType(nodeType: string, providers?: string[]): Promise<string | undefined> {
		const { index } = await this.load();
		const vendor = index.byNodeType.get(nodeType);
		return vendor && inScope(index, vendor, providers) ? vendor : undefined;
	}

	async vendorForHost(
		host: string,
		nodeType?: string,
		providers?: string[],
	): Promise<string | undefined> {
		const { index } = await this.load();
		const candidates = candidatesFor(index, normalizeHost(host)).filter((vendor) =>
			inScope(index, vendor, providers),
		);
		if (candidates.length < 2) return candidates[0];
		const shared = candidates.find((vendor) => index.sharedHostDefaults.has(vendor));
		if (shared) return shared;
		// Each vendor has its own world. The world of a different vendor must not answer for the node.
		const own = nodeType ? index.byNodeType.get(nodeType) : undefined;
		return own && candidates.includes(own) ? own : undefined;
	}

	async mcpServerForHost(host: string, providers?: string[]): Promise<GymMcpServer | undefined> {
		const { index } = await this.load();
		const servers = (index.mcpServersByHost.get(normalizeHost(host)) ?? []).filter((server) =>
			inScope(index, server.vendor, providers),
		);
		// The request names no server URL, so the Gym cannot choose between two servers on a host.
		return servers.length === 1 ? servers[0] : undefined;
	}

	async openTenant(id: string): Promise<AgentSimulationGymTenant> {
		const { gym } = await this.load();
		// This Gym has no management routes on the vendor hosts: a tenant answers them with 404.
		return new InProcessGymTenantAdapter(await gym.createTenant({ id }), () => false);
	}

	async importTenant(id: string, exported: unknown): Promise<AgentSimulationGymTenant> {
		const { gym } = await this.load();
		return new InProcessGymTenantAdapter(await gym.importTenant(exported, { id }), () => false);
	}

	/** Runs after the test chats closed their tenants. */
	@OnShutdown(LOWEST_SHUTDOWN_PRIORITY)
	async shutdown(): Promise<void> {
		if (!this.loading) return;
		try {
			(await this.loading).gym.close();
		} catch {
			// A Gym that did not load has nothing to close.
		}
	}

	/** A failed load is final: the package does not change while the process runs. */
	private async load(): Promise<LoadedGym> {
		this.loading ??= this.start();
		return await this.loading;
	}

	private async start(): Promise<LoadedGym> {
		try {
			const { createAiGym } = await import('@n8n/ai-gym-ts');
			const gym = await createAiGym();
			return { gym, index: indexProviders(await gym.manifest()) };
		} catch (error) {
			this.logger.error(
				'The TypeScript AI Gym did not load. Agent test chats cannot simulate tools.',
				{ error: error instanceof Error ? error.message : String(error) },
			);
			throw new OperationalError('The TypeScript AI Gym did not load on this instance.', {
				cause: error,
			});
		}
	}
}

/** Without `providers`, every provider of the Gym is in scope. */
function inScope(index: ProviderIndex, vendor: string, providers: string[] | undefined): boolean {
	if (!providers) return true;
	const provider = index.providerOf.get(vendor);
	return provider !== undefined && providers.includes(provider);
}

function normalizeHost(host: string): string {
	return host.toLowerCase().replace(/:\d+$/, '');
}

function candidatesFor(index: ProviderIndex, name: string): string[] {
	const exact = index.byHost.get(name);
	if (exact) return exact;
	// The longest wildcard suffix wins, as in the Gym.
	const wildcards = index.byHostSuffix.filter(
		({ suffix }) => name.length > suffix.length && name.endsWith(suffix),
	);
	const longest = Math.max(0, ...wildcards.map(({ suffix }) => suffix.length));
	return wildcards.filter(({ suffix }) => suffix.length === longest).map(({ vendor }) => vendor);
}

function indexProviders(manifest: GymManifest): ProviderIndex {
	const index: ProviderIndex = {
		byNodeType: new Map(),
		byHost: new Map(),
		byHostSuffix: [],
		sharedHostDefaults: new Set(),
		providerOf: new Map(),
		mcpServersByHost: new Map(),
	};
	for (const provider of manifest.providers) {
		for (const [nodeType, service] of Object.entries(provider.n8n.nodeTypes)) {
			index.byNodeType.set(nodeType, service);
		}
		// The Gym checks that each URL is on a host of its service.
		for (const [url, vendor] of Object.entries(provider.n8n.mcpServers ?? {})) {
			const host = normalizeHost(new URL(url).host);
			const servers = index.mcpServersByHost.get(host) ?? [];
			index.mcpServersByHost.set(host, [...servers, { vendor, url }]);
		}
		for (const service of provider.services) {
			index.providerOf.set(service.slug, provider.id);
			if (service.sharedHostDefault) index.sharedHostDefaults.add(service.slug);
			for (const pattern of service.hosts) {
				const host = pattern.toLowerCase();
				if (host.startsWith('*')) {
					index.byHostSuffix.push({ suffix: host.slice(1), vendor: service.slug });
				} else {
					index.byHost.set(host, [...(index.byHost.get(host) ?? []), service.slug]);
				}
			}
		}
	}
	return index;
}
