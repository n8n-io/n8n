import { randomBytes, randomUUID } from 'node:crypto';

import {
	authProblem,
	manifestOf,
	type ProviderDefinition,
	type ProviderService,
	providerOfService,
} from './provider';
import type { LazyServiceDefinition, SeedOptions, ServiceDefinition } from './service';
import { type ByteBudget, SeedTemplate, SnapshotFormatError } from './store';
import { parseTenantSnapshot, type ProviderSnapshot, Tenant, type TenantServices } from './tenant';
import { DEFAULT_LIMITS, type GymLimits, type GymManifest } from './types';

const MAX_TENANT_ID_LENGTH = 256;

export interface GymOptions {
	/** The providers of the Gym, for example the built-in providers. */
	providers?: ProviderDefinition[];
	/** Services without a provider, for tests. Each gets a provider of its own. */
	services?: Array<ServiceDefinition | LazyServiceDefinition>;
	limits?: Partial<GymLimits>;
	/**
	 * The time zone of the simulated accounts, for example of the primary Google calendar, as an
	 * IANA name. UTC when it is omitted or is not a time zone.
	 */
	timeZone?: string;
}

interface ServiceEntry {
	provider: ProviderDefinition;
	declared: ProviderService;
}

export interface CreateTenantOptions {
	/** Auto-generated when omitted. */
	id?: string;
}

/**
 * The providers and services of a Gym, found by slug and by host without a scan. An exact host
 * wins over a wildcard host (`*.example.com`), and a longer wildcard wins over a shorter one. A
 * host that several services share lists them in the order of the Gym. A provider loads the code
 * of its services on the first use of one of them.
 */
export class ServiceRegistry implements TenantServices {
	private readonly bySlug = new Map<string, ServiceEntry>();

	private readonly loaded = new Map<string, ServiceDefinition>();

	private readonly loading = new Map<string, Promise<void>>();

	private readonly providers = new Map<string, ProviderDefinition>();

	/** The provider of each store namespace. */
	private readonly byNamespace = new Map<string, string>();

	/** The slugs of each exact host. */
	private readonly byHost = new Map<string, string[]>();

	/** The slugs of each wildcard host, by suffix, for example `.example.com`. */
	private readonly bySuffix = new Map<string, string[]>();

	/** The lengths of the wildcard suffixes, longest first. */
	private readonly suffixLengths: number[] = [];

	private readonly seeds = new Map<string, SeedTemplate>();

	constructor(
		providers: Iterable<ProviderDefinition>,
		services: Iterable<ServiceDefinition | LazyServiceDefinition> = [],
		private readonly seedOptions: SeedOptions = { timeZone: 'UTC' },
	) {
		for (const provider of [...providers, ...[...services].map(providerOfService)]) {
			if (this.providers.has(provider.id)) {
				throw new Error(`The Gym has two providers with the ID ${provider.id}.`);
			}
			this.providers.set(provider.id, provider);
			for (const namespace of provider.storeNamespaces) {
				// A store name is `<namespace>.<name>`, so its owner is the text before the first dot.
				if (namespace === '' || namespace.includes('.')) {
					throw new Error(`The provider ${provider.id} has the store namespace "${namespace}".`);
				}
				const owner = this.byNamespace.get(namespace);
				if (owner !== undefined) {
					throw new Error(`The providers ${owner} and ${provider.id} share ${namespace}.`);
				}
				this.byNamespace.set(namespace, provider.id);
			}
			for (const declared of provider.services) {
				if (this.bySlug.has(declared.slug)) {
					throw new Error(`The Gym has two services with the slug ${declared.slug}.`);
				}
				// Check the sign-in type here, so a bad declaration stops the Gym before a request.
				const problem = authProblem(declared.auth);
				if (problem !== undefined) {
					throw new Error(
						`The service ${declared.slug} of the provider ${provider.id} ${problem}.`,
					);
				}
				this.bySlug.set(declared.slug, { provider, declared });
				for (const pattern of declared.hosts) {
					const host = pattern.toLowerCase();
					const [index, key] = host.startsWith('*')
						? [this.bySuffix, host.slice(1)]
						: [this.byHost, host];
					const list = index.get(key);
					if (list) list.push(declared.slug);
					else index.set(key, [declared.slug]);
				}
			}
			checkMcpServers(provider);
		}
		const lengths = new Set([...this.bySuffix.keys()].map((suffix) => suffix.length));
		this.suffixLengths.push(...[...lengths].sort((a, b) => b - a));
	}

	/** The service when its provider is loaded. See `load`. */
	get(slug: string): ServiceDefinition | undefined {
		return this.loaded.get(slug);
	}

	/** The service, loaded with the other services of its provider on the first call. */
	async load(slug: string): Promise<ServiceDefinition | undefined> {
		const known = this.loaded.get(slug);
		if (known) return known;
		const entry = this.bySlug.get(slug);
		if (!entry) return undefined;
		let loading = this.loading.get(entry.provider.id);
		if (!loading) {
			loading = this.loadProvider(entry.provider);
			this.loading.set(entry.provider.id, loading);
		}
		await loading;
		return this.loaded.get(slug);
	}

	/**
	 * Loads the services of a provider. It checks each service against the declaration before it
	 * publishes any, so a failed load leaves no service of the provider in use. A failed load
	 * can be tried again.
	 */
	private async loadProvider(provider: ProviderDefinition): Promise<void> {
		let services: Record<string, ServiceDefinition>;
		try {
			services = await provider.load();
		} catch (error) {
			this.loading.delete(provider.id);
			throw error;
		}
		const checked: ServiceDefinition[] = [];
		for (const declared of provider.services) {
			const service = services[declared.slug];
			let problem: string | undefined;
			if (service?.slug !== declared.slug) problem = 'did not load';
			else if (!sameHosts(service.hosts, declared.hosts)) problem = 'loaded other hosts for';
			if (!service || problem) {
				this.loading.delete(provider.id);
				throw new Error(
					`The provider ${provider.id} ${problem ?? 'did not load'} the service ${declared.slug}.`,
				);
			}
			checked.push(service);
		}
		for (const service of checked) this.loaded.set(service.slug, service);
	}

	/** The provider of a service. */
	providerOf(slug: string): ProviderDefinition | undefined {
		return this.bySlug.get(slug)?.provider;
	}

	/** The ID of the provider that owns a store kind or index, by its namespace. */
	providerOfStoreName(name: string): string | undefined {
		const dot = name.indexOf('.');
		return dot < 0 ? undefined : this.byNamespace.get(name.slice(0, dot));
	}

	provider(id: string): ProviderDefinition | undefined {
		return this.providers.get(id);
	}

	/** How n8n sends the token of a service. */
	auth(slug: string): ProviderService['auth'] | undefined {
		return this.bySlug.get(slug)?.declared.auth;
	}

	/** The slug and hosts of each service, and each provider, without a load. */
	manifest(): GymManifest {
		return {
			vendors: [...this.bySlug.values()].map(({ declared }) => ({
				slug: declared.slug,
				hosts: [...declared.hosts],
			})),
			providers: [...this.providers.values()].map(manifestOf),
		};
	}

	/** The number of services that are loaded. */
	get loadedCount(): number {
		return this.loaded.size;
	}

	/** The slug of the first service, of the selected ones, that serves the host. No load. */
	slugForHost(rawHost: string, selected?: ReadonlySet<string>): string | undefined {
		const host = rawHost.toLowerCase();
		const pick = (list: readonly string[] | undefined) =>
			list && (selected ? list.find((candidate) => selected.has(candidate)) : list[0]);
		const exact = pick(this.byHost.get(host));
		if (exact) return exact;
		for (const length of this.suffixLengths) {
			if (host.length <= length) continue;
			const wildcard = pick(this.bySuffix.get(host.slice(host.length - length)));
			if (wildcard) return wildcard;
		}
		return undefined;
	}

	/** The first service, of the selected ones, that serves the host, loaded. */
	async forHost(
		host: string,
		selected?: ReadonlySet<string>,
	): Promise<ServiceDefinition | undefined> {
		const slug = this.slugForHost(host, selected);
		return slug === undefined ? undefined : await this.load(slug);
	}

	seed(service: ServiceDefinition): SeedTemplate {
		let template = this.seeds.get(service.slug);
		if (!template) {
			template = new SeedTemplate(service.seedRecords?.(this.seedOptions) ?? []);
			this.seeds.set(service.slug, template);
		}
		return template;
	}
}

/** Each MCP server of a provider must be on an exact host of one of its own services. */
function checkMcpServers(provider: ProviderDefinition): void {
	for (const [url, slug] of Object.entries(provider.n8n.mcpServers ?? {})) {
		const service = provider.services.find((declared) => declared.slug === slug);
		let host: string | undefined;
		try {
			const parsed = new URL(url);
			// The router matches the host name without the port.
			if (parsed.protocol === 'https:' || parsed.protocol === 'http:') host = parsed.hostname;
		} catch {
			host = undefined;
		}
		const hosts = service?.hosts.map((pattern) => pattern.toLowerCase()) ?? [];
		if (!host || !hosts.includes(host)) {
			throw new Error(
				`The MCP server ${url} of the provider ${provider.id} is not on a host of its service ${slug}.`,
			);
		}
	}
}

/**
 * The limits of a Gym: the default for each limit that is `undefined`. A limit that is not a
 * positive number, or `Infinity`, is an error, so a typo does not turn a limit off.
 */
function withDefaults(limits: Partial<GymLimits>): GymLimits {
	const merged: GymLimits = { ...DEFAULT_LIMITS };
	for (const name of Object.keys(limits)) {
		if (!isLimitName(name)) throw new Error(`The Gym has no limit ${name}.`);
		const value = limits[name];
		if (value === undefined) continue;
		if (typeof value !== 'number' || Number.isNaN(value) || value <= 0) {
			throw new Error(`The Gym limit ${name} must be a positive number or Infinity.`);
		}
		merged[name] = value;
	}
	return merged;
}

/** The time zone, or UTC for a name that is not a time zone, so a wrong setting stops no chat. */
function knownTimeZone(timeZone: string | undefined): string {
	if (!timeZone) return 'UTC';
	try {
		new Intl.DateTimeFormat('en-US', { timeZone });
		return timeZone;
	} catch {
		return 'UTC';
	}
}

function sameHosts(loaded: readonly string[], declared: readonly string[]): boolean {
	const normal = (hosts: readonly string[]) =>
		[...new Set(hosts.map((host) => host.toLowerCase()))].sort();
	return normal(loaded).join(' ') === normal(declared).join(' ');
}

function isLimitName(name: string): name is keyof GymLimits {
	return Object.hasOwn(DEFAULT_LIMITS, name);
}

/** A Gym in this process. It holds its tenants in memory and sends nothing out of the process. */
export class Gym {
	private readonly tenants = new Map<string, Tenant>();

	/** The token keys of the live tenants, so a new tenant checks its key without a scan. */
	private readonly keys = new Set<string>();

	private readonly services: ServiceRegistry;

	readonly limits: Readonly<GymLimits>;

	private readonly budget: ByteBudget;

	private closed = false;

	constructor(options: GymOptions = {}) {
		this.services = new ServiceRegistry(options.providers ?? [], options.services ?? [], {
			timeZone: knownTimeZone(options.timeZone),
		});
		this.limits = Object.freeze(withDefaults(options.limits ?? {}));
		this.budget = { maxBytes: this.limits.maxBytes, usedBytes: 0 };
	}

	static async create(options: GymOptions = {}): Promise<Gym> {
		return new Gym(options);
	}

	async manifest(): Promise<GymManifest> {
		return this.services.manifest();
	}

	/** The number of services whose code the Gym loaded. A lazy service loads on its first use. */
	get loadedServiceCount(): number {
		return this.services.loadedCount;
	}

	async createTenant(options: CreateTenantOptions = {}): Promise<Tenant> {
		const id = this.freeId(options.id ?? randomUUID());
		let key: string;
		do key = randomBytes(7).toString('hex');
		while (this.keys.has(key));
		return this.add(new Tenant(id, key, ...this.tenantParts()));
	}

	/**
	 * A tenant from the snapshot of `Tenant.export()`, or from the `json` text of
	 * `Tenant.exportJson()`, of this Gym or of another Gym. It
	 * answers each call as the original did: the same records in the same order, the ID counter,
	 * the tokens and secrets, the deleted seed records and the event position. Its event log
	 * starts empty. The records of a provider that this Gym does not have stay in the tenant for
	 * its next export.
	 */
	async importTenant(snapshot: unknown, options: CreateTenantOptions = {}): Promise<Tenant> {
		const parsed = parseTenantSnapshot(snapshot);
		for (const provider of parsed.providers) this.checkOwner(provider);
		// The seed records of a service come with its code.
		for (const provider of parsed.providers) {
			if (this.services.provider(provider.id)?.version !== provider.version) continue;
			for (const slug of provider.seeded) await this.services.load(slug);
		}
		const id = this.freeId(options.id ?? parsed.id);
		// The tokens of the snapshot carry its key, so the key must not name a live tenant.
		if (this.keys.has(parsed.key)) {
			throw new Error(`The Gym already has a tenant with the token key of tenant ${parsed.id}.`);
		}
		const tenant = new Tenant(id, parsed.key, ...this.tenantParts());
		try {
			tenant.restore(parsed);
		} catch (error) {
			await tenant.destroy();
			throw error;
		}
		return this.add(tenant);
	}

	/**
	 * Each service and store name of a provider entry must belong to that provider. A name that
	 * this Gym does not know is allowed only in the entry of a provider that the tenant keeps.
	 */
	private checkOwner(saved: ProviderSnapshot): void {
		const live = this.services.provider(saved.id)?.version === saved.version;
		const check = (name: string, owner: string | undefined) => {
			if (owner === undefined ? live : owner !== saved.id) {
				throw new SnapshotFormatError(
					`The snapshot lists ${name} under the provider ${saved.id}, which does not own it.`,
				);
			}
		};
		const slugs = [
			...saved.seeded,
			...saved.tokens.map(([, slug]) => slug),
			...saved.secrets.map(([slug]) => slug),
		];
		for (const slug of slugs) check(slug, this.services.providerOf(slug)?.id);
		const names = [
			...saved.store.kinds.map(([kind]) => kind),
			...saved.store.deleted.map((key) => key.slice(0, key.indexOf('\u0000'))),
			...saved.store.indexes.map(([name]) => name),
		];
		for (const name of names) check(name, this.services.providerOfStoreName(name));
	}

	private freeId(id: string): string {
		if (this.closed) throw new Error('The Gym is closed.');
		if (id.length === 0 || id.length > MAX_TENANT_ID_LENGTH) {
			throw new Error(`A tenant ID has 1 to ${MAX_TENANT_ID_LENGTH} characters.`);
		}
		if (this.tenants.has(id)) throw new Error(`tenant ${id} already exists`);
		if (this.tenants.size >= this.limits.maxTenants)
			throw new Error('The Gym has no free tenant slot.');
		return id;
	}

	private tenantParts() {
		return [
			this.services,
			this.limits,
			this.budget,
			(closed: Tenant) => {
				if (this.tenants.get(closed.id) !== closed) return;
				this.tenants.delete(closed.id);
				this.keys.delete(closed.key);
			},
		] as const;
	}

	private add(tenant: Tenant): Tenant {
		this.tenants.set(tenant.id, tenant);
		this.keys.add(tenant.key);
		return tenant;
	}

	async tenant(id: string): Promise<Tenant> {
		const tenant = this.tenants.get(id);
		if (!tenant) throw new Error(`tenant ${id} does not exist`);
		return tenant;
	}

	get tenantCount(): number {
		return this.tenants.size;
	}

	/** The bytes of records that the tenants of the Gym hold together. */
	get usedBytes(): number {
		return this.budget.usedBytes;
	}

	/** Destroys each tenant. Safe to call more than once. */
	close(): void {
		if (this.closed) return;
		this.closed = true;
		for (const tenant of [...this.tenants.values()]) void tenant.destroy();
	}
}
