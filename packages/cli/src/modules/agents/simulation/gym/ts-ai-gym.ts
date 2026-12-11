import type { Gym, GymManifest, ProviderManifest } from '@n8n/ai-gym-ts';
import { Logger } from '@n8n/backend-common';
import { AgentsConfig } from '@n8n/config';
import { LOWEST_SHUTDOWN_PRIORITY, OnShutdown } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { OperationalError } from '@n8n/errors';

import type {
	AgentSimulationGym,
	AgentSimulationGymTenant,
	SigningSecretField,
} from './agent-simulation-gym';
import { InProcessGymTenantAdapter } from './in-process-gym-tenant';

/**
 * What n8n reads from the providers of the Gym: which service serves a node type, a host and a
 * credential type. The providers declare it (`ProviderDefinition.n8n`), so n8n keeps no list.
 */
interface ProviderIndex {
	byNodeType: Map<string, string>;
	byHost: Map<string, string[]>;
	byHostSuffix: Array<{ suffix: string; vendor: string }>;
	/** The service that answers a host that several services share, whatever the node. */
	sharedHostDefaults: Set<string>;
	signingSecrets: Map<string, SigningSecretField>;
	/** Built-in providers that this instance turned off, by node type and by host. */
	offByNodeType: Map<string, string>;
	offByHost: Map<string, string>;
}

interface LoadedGym {
	gym: Gym;
	index: ProviderIndex;
}

/**
 * The TypeScript AI Gym (`@n8n/ai-gym-ts`) in this process, for
 * `N8N_AGENTS_SIMULATION_BACKEND=gym-ts`. It has no native code and never loads `@n8n/ai-gym`.
 * Its lookups come from the providers of the Gym, not from the lists of `PackagedAiGym`. The
 * package loads on the first use. `N8N_AGENTS_SIMULATION_GYM_PROVIDERS` selects the providers.
 */
@Service()
export class TsAiGym implements AgentSimulationGym {
	private loading: Promise<LoadedGym> | undefined;

	constructor(
		private readonly logger: Logger,
		private readonly agentsConfig: AgentsConfig,
	) {
		this.logger = this.logger.scoped('agents');
	}

	async ready(): Promise<void> {
		await this.load();
	}

	async vendorForNodeType(nodeType: string): Promise<string | undefined> {
		return (await this.load()).index.byNodeType.get(nodeType);
	}

	async vendorForHost(host: string, nodeType?: string): Promise<string | undefined> {
		const { index } = await this.load();
		const candidates = candidatesFor(index, normalizeHost(host));
		if (candidates.length < 2) return candidates[0];
		const shared = candidates.find((vendor) => index.sharedHostDefaults.has(vendor));
		if (shared) return shared;
		// Each vendor has its own world. The world of a different vendor must not answer for the node.
		const own = nodeType ? index.byNodeType.get(nodeType) : undefined;
		return own && candidates.includes(own) ? own : undefined;
	}

	async signingSecretField(credentialType: string): Promise<SigningSecretField | undefined> {
		return (await this.load()).index.signingSecrets.get(credentialType);
	}

	async turnedOff({ nodeType, host }: { nodeType?: string; host?: string }) {
		const { index } = await this.load();
		const title =
			(nodeType ? index.offByNodeType.get(nodeType) : undefined) ??
			(host ? index.offByHost.get(normalizeHost(host)) : undefined);
		return title;
	}

	async openTenant(id: string): Promise<AgentSimulationGymTenant> {
		const { gym } = await this.load();
		return new InProcessGymTenantAdapter(await gym.createTenant({ id }));
	}

	async importTenant(id: string, exported: unknown): Promise<AgentSimulationGymTenant> {
		const { gym } = await this.load();
		// The Gym checks the format and the version of the value itself.
		return new InProcessGymTenantAdapter(await gym.importTenant(exported, { id }));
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

	/** A failed load is final: the package and the setting do not change while the process runs. */
	private async load(): Promise<LoadedGym> {
		this.loading ??= this.start();
		return await this.loading;
	}

	private async start(): Promise<LoadedGym> {
		try {
			const { BUILT_IN_PROVIDERS, createAiGym } = await import('@n8n/ai-gym-ts');
			const enabledProviders = enabledProviderIds(this.agentsConfig.simulationGymProviders);
			const gym = await createAiGym({ enabledProviders });
			const manifest = await gym.manifest();
			const enabled = new Set(manifest.providers.map((provider) => provider.id));
			const off = BUILT_IN_PROVIDERS.filter((provider) => !enabled.has(provider.id));
			return { gym, index: indexProviders(manifest, off) };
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

/** `undefined` (every built-in provider) for an empty setting. */
function enabledProviderIds(setting: string): string[] | undefined {
	const ids = setting
		.split(',')
		.map((id) => id.trim())
		.filter((id) => id !== '');
	return ids.length > 0 ? ids : undefined;
}

function normalizeHost(host: string): string {
	return host.toLowerCase().replace(/:\d+$/, '');
}

function candidatesFor(
	index: Pick<ProviderIndex, 'byHost' | 'byHostSuffix'>,
	name: string,
): string[] {
	const exact = index.byHost.get(name);
	if (exact) return exact;
	// The longest wildcard suffix wins, as in the Gym.
	const wildcards = index.byHostSuffix.filter(
		({ suffix }) => name.length > suffix.length && name.endsWith(suffix),
	);
	const longest = Math.max(0, ...wildcards.map(({ suffix }) => suffix.length));
	return wildcards.filter(({ suffix }) => suffix.length === longest).map(({ vendor }) => vendor);
}

function indexProviders(manifest: GymManifest, off: readonly ProviderManifest[]): ProviderIndex {
	const index: ProviderIndex = {
		byNodeType: new Map(),
		byHost: new Map(),
		byHostSuffix: [],
		sharedHostDefaults: new Set(),
		signingSecrets: new Map(),
		offByNodeType: new Map(),
		offByHost: new Map(),
	};
	for (const provider of manifest.providers) {
		for (const [nodeType, service] of Object.entries(provider.n8n.nodeTypes)) {
			index.byNodeType.set(nodeType, service);
		}
		for (const [credentialType, { service, signingSecretField }] of Object.entries(
			provider.n8n.credentialTypes,
		)) {
			if (signingSecretField) {
				index.signingSecrets.set(credentialType, { vendor: service, field: signingSecretField });
			}
		}
		for (const service of provider.services) {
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
	for (const provider of off) {
		for (const nodeType of Object.keys(provider.n8n.nodeTypes)) {
			index.offByNodeType.set(nodeType, provider.title);
		}
		for (const service of provider.services) {
			for (const host of service.hosts) {
				// A host that an enabled provider serves is not off.
				if (!host.startsWith('*') && !index.byHost.has(host)) {
					index.offByHost.set(host, provider.title);
				}
			}
		}
	}
	return index;
}
