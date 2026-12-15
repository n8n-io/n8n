// ---------------------------------------------------------------------------
// Client for the admin API of the AI Gym that runs in the eval instance.
//
// The gym fakes vendor APIs (Slack, Gmail, Notion, ...) behind their real
// hostnames: it answers a run's vendor requests inside the eval instance, as
// the real services would. Everything the harness needs to know about the
// fakes (hosts, credential types, example worlds) is read from the gym at run
// time, so the harness keeps no list of services.
// ---------------------------------------------------------------------------

import { isRecord } from '@n8n/utils/is-record';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * The slug of the AI Gym's generic HTTP service. It answers for the hosts that no vendor
 * service covers (a company's own API, a web page), from routes that the tenant seeds.
 */
export const GENERIC_HTTP = 'http';

/** The seed form of the generic HTTP service. The gym serves no example for it. */
const GENERIC_HTTP_EXAMPLE = {
	world_version: 1,
	native: {
		http: {
			routes: [
				{
					host: 'api.acme-shop.test',
					method: 'GET',
					path: '/v1/orders',
					status: 200,
					body: { orders: [{ id: 'SO-1041', total: 24.5, status: 'paid' }], next_page: 2 },
				},
				{
					host: 'api.acme-shop.test',
					method: 'GET',
					path: '/v1/orders',
					query: { page: '2' },
					status: 200,
					body: { orders: [{ id: 'SO-1042', total: 61, status: 'refunded' }], next_page: null },
				},
				{
					host: 'api.acme-shop.test',
					method: 'GET',
					path: '/v1/orders/{id}',
					status: 200,
					body: { id: 'SO-1041', total: 24.5, status: 'paid' },
				},
				{
					host: 'api.acme-shop.test',
					method: 'POST',
					path: '/v1/orders/{id}/refunds',
					status: 201,
					body: { refunded: true },
				},
				{
					host: 'api.acme-shop.test',
					method: 'POST',
					path: '/v1/orders/{id}/refunds',
					body_contains: 'store_credit',
					status: 422,
					body: { refunded: false, error: 'An order paid with store credit has no refund' },
				},
				{
					host: 'www.acme-shop.test',
					method: 'GET',
					path: '/pricing',
					status: 200,
					content_type: 'text/html',
					body: '<html><body><h1>Pricing</h1><p>Pro plan: 49 EUR a month</p></body></html>',
				},
			],
		},
	},
};

/** The routes of a world of the generic HTTP service. */
export function httpRoutes(world: unknown): unknown[] {
	const native = isRecord(world) && isRecord(world.native) ? world.native[GENERIC_HTTP] : undefined;
	return isRecord(native) && Array.isArray(native.routes) ? native.routes : [];
}

/** The hosts that a world of the generic HTTP service has routes for. */
export function routeHosts(world: unknown): string[] {
	return [
		...new Set(
			httpRoutes(world).flatMap((route) =>
				isRecord(route) && typeof route.host === 'string' ? [route.host.toLowerCase()] : [],
			),
		),
	];
}

export interface SimCredentialInfo {
	id: string;
	/** n8n credential type the credential renders to, when the service declares it. */
	n8nType?: string;
	isDefault: boolean;
	/** Who the credential signs in as, from the manifest. */
	doc?: string;
}

export interface SimService {
	slug: string;
	hosts: string[];
	credentialInfo: SimCredentialInfo[];
	/** The service is an AI model provider: the eval instance answers its model calls itself. */
	modelProvider: boolean;
	/** The n8n node types that the service names as its own, without their versions. */
	nodeTypes?: string[];
	/** Faults the service can inject, with the HTTP status each one answers. */
	faultFlags: Array<{ name: string; status: number }>;
	/** Example world document, when one is known. */
	example?: unknown;
	/** Simulated-user actions the service accepts on a live tenant (a delivered message). */
	events?: SimServiceEvent[];
}

export interface SimServiceEvent {
	name: string;
	doc?: string;
	schema?: unknown;
}

/** A simulated-user action, as the world writer writes it. */
export interface SimArrival {
	service: string;
	type: string;
	params: Record<string, unknown>;
}

export interface SimCredential {
	data: Record<string, unknown>;
}

/** One entry of a tenant's event log: the requests n8n sent and what the service did. */
export interface SimEvent {
	ts?: string;
	kind?: string;
	service?: string;
	request?: {
		method?: string;
		path?: string;
		status?: number;
		op?: string;
		listed?: boolean;
		/** Why a call failed (status 400 or more), in the vendor's words. */
		error?: string;
	};
}

export type SimAdminMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** Sends one admin request to the simulation and returns its status and JSON body. */
export type SimAdminTransport = (
	method: SimAdminMethod,
	path: string,
	body?: unknown,
) => Promise<{ status: number; body: unknown }>;

// Event logs are read field by field (`kind`, `request.status`), so any object is accepted.
const isSimEvent = (value: unknown): value is SimEvent => isRecord(value);

const strings = (value: unknown): string[] =>
	Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];

/** Every `ref` an entity of a world document declares. */
function entityRefs(world: unknown): string[] {
	if (!isRecord(world) || !Array.isArray(world.entities)) return [];
	return world.entities.flatMap((entity) =>
		isRecord(entity) && typeof entity.ref === 'string' ? [entity.ref] : [],
	);
}

export class SimAdminClient {
	constructor(
		private readonly send: SimAdminTransport,
		/**
		 * Folder of `<service>.json` files (`{ example, events }`) for services whose example
		 * world the server does not serve yet. Optional.
		 */
		private readonly examplesDir?: string,
	) {}

	private async ok(method: SimAdminMethod, target: string, body?: unknown): Promise<unknown> {
		const result = await this.send(method, target, body);
		if (result.status >= 300) {
			const detail = JSON.stringify(result.body ?? '').slice(0, 600);
			throw new Error(`${method} ${target}: HTTP ${result.status} ${detail}`);
		}
		return result.body;
	}

	private tenantPath(tenant: string): string {
		return `/_sim/v1/tenants/${encodeURIComponent(tenant)}`;
	}

	/** Every service the server fakes right now, read from its own discovery API. */
	async discover(): Promise<SimService[]> {
		const resources = await this.ok('GET', '/_gym/v1/resources');
		const uris =
			isRecord(resources) && Array.isArray(resources.resources) ? resources.resources : [];
		const slugs = new Set<string>();
		for (const resource of uris) {
			const uri = isRecord(resource) && typeof resource.uri === 'string' ? resource.uri : '';
			const match = /^gym:\/\/services\/([^/]+)\/manifest$/.exec(uri);
			if (match) slugs.add(match[1]);
		}
		const services: SimService[] = [];
		for (const slug of [...slugs].sort()) services.push(await this.describe(slug));
		if (await this.hasGenericHttp()) {
			services.push({
				slug: GENERIC_HTTP,
				hosts: [],
				credentialInfo: [],
				modelProvider: false,
				faultFlags: [],
				example: GENERIC_HTTP_EXAMPLE,
			});
		}
		return services;
	}

	/** The generic service is not in the list of services: a tenant that names it shows whether the gym has it. */
	private async hasGenericHttp(): Promise<boolean> {
		const tenant = `ev-probe-${Date.now().toString(36)}`;
		const made = await this.send('POST', '/_sim/v1/tenants', {
			id: tenant,
			services: [GENERIC_HTTP],
		});
		// The gym refuses a service it does not have with a 400. Any other failure would drop the
		// service for the whole run, so it fails the discovery.
		if (made.status === 429 || made.status >= 500) {
			throw new Error(`POST /_sim/v1/tenants: HTTP ${made.status}`);
		}
		if (made.status >= 300) return false;
		await this.deleteTenant(tenant).catch(() => {});
		return true;
	}

	private async describe(slug: string): Promise<SimService> {
		const manifest = await this.ok(
			'GET',
			`/_gym/v1/resources?uri=${encodeURIComponent(`gym://services/${slug}/manifest`)}`,
		);
		const m = isRecord(manifest) ? manifest : {};
		const served = await this.send('GET', `/_gym/v1/examples/${encodeURIComponent(slug)}`);
		const known = await this.knownExample(slug);
		const example =
			served.status === 200 && isRecord(served.body) && Object.keys(served.body).length > 0
				? served.body
				: known?.example;
		const eventSchemas = known?.events ?? [];
		return {
			slug,
			hosts: strings(m.hosts).map((h) => h.toLowerCase()),
			credentialInfo: (Array.isArray(m.credential_info) ? m.credential_info : [])
				.filter(isRecord)
				.map((c) => ({
					id: String(c.id),
					n8nType: typeof c.n8n_type === 'string' && c.n8n_type ? c.n8n_type : undefined,
					isDefault: c.default === true,
					...(typeof c.doc === 'string' ? { doc: c.doc } : {}),
				})),
			modelProvider: strings(m.n8n_nodes).some((node) =>
				/^@n8n\/n8n-nodes-langchain\.(lm|embeddings)/.test(node),
			),
			nodeTypes: [...new Set(strings(m.n8n_nodes).map((node) => node.replace(/@[\d.]+$/, '')))],
			faultFlags: (Array.isArray(m.fault_flags) ? m.fault_flags : [])
				.filter(isRecord)
				.flatMap((f) =>
					typeof f.name === 'string' && typeof f.status === 'number'
						? [{ name: f.name, status: f.status }]
						: [],
				),
			example,
			events: eventSchemas
				.filter(isRecord)
				.filter((e) => typeof e.name === 'string')
				.map((e) => ({
					name: String(e.name),
					...(typeof e.doc === 'string' ? { doc: e.doc } : {}),
					schema: e.schema,
				})),
		};
	}

	private async knownExample(
		slug: string,
	): Promise<{ example?: unknown; events?: unknown[] } | undefined> {
		if (!this.examplesDir) return undefined;
		const parsed: unknown = await readFile(
			path.join(this.examplesDir, `${slug}.json`),
			'utf8',
		).then(JSON.parse, () => undefined);
		if (!isRecord(parsed)) return undefined;
		return { example: parsed.example, events: Array.isArray(parsed.events) ? parsed.events : [] };
	}

	/** Creates an empty tenant that serves the given services. One tenant holds one run's data. */
	async createTenant(tenant: string, services: string[]): Promise<void> {
		await this.ok('POST', '/_sim/v1/tenants', { id: tenant, services });
	}

	/**
	 * Seeds one service of a tenant from a world document and returns the tenant's ref map
	 * (world ref -> native id). An entity the service did not store is an error: the
	 * server accepts fields it does not know and then drops the record.
	 */
	async seedWorld(
		tenant: string,
		service: string,
		world: unknown,
	): Promise<Record<string, string>> {
		await this.ok('POST', `${this.tenantPath(tenant)}/seed`, {
			world,
			strict: true,
			services: [service],
		});
		const refs = await this.refs(tenant);
		const missing = entityRefs(world).filter((ref) => refs[ref] === undefined);
		if (missing.length > 0) {
			throw new Error(
				`the service stored no record for ${missing.join(', ')}: these entities do not follow the service's world format`,
			);
		}
		return refs;
	}

	async refs(tenant: string): Promise<Record<string, string>> {
		const body = await this.ok('POST', '/_gym/v1/ops/get_refs', { tenant });
		const refs: Record<string, string> = {};
		if (isRecord(body) && isRecord(body.refs)) {
			for (const [ref, id] of Object.entries(body.refs)) {
				// A record that the service stored without an id is not seeded.
				if ((typeof id === 'string' && id !== '') || typeof id === 'number') refs[ref] = String(id);
			}
		}
		return refs;
	}

	/**
	 * Each service's own id for each world ref. One ref can have a different id on each
	 * service: a person is an address on Gmail and a user id on Slack.
	 */
	async refsByService(tenant: string): Promise<Record<string, Record<string, string>>> {
		const body = await this.ok('POST', '/_gym/v1/ops/get_refs', { tenant });
		const byService: Record<string, Record<string, string>> = {};
		if (isRecord(body) && isRecord(body.by_service)) {
			for (const [service, refs] of Object.entries(body.by_service)) {
				if (!isRecord(refs)) continue;
				byService[service] = Object.fromEntries(
					Object.entries(refs).map(([ref, id]) => [ref, String(id)]),
				);
			}
		}
		return byService;
	}

	async issueCredential(tenant: string, request: Record<string, unknown>): Promise<SimCredential> {
		const body = await this.ok('POST', `${this.tenantPath(tenant)}/credentials`, request);
		const credential = isRecord(body) && isRecord(body.credential) ? body.credential : undefined;
		if (!credential || !isRecord(credential.data)) {
			throw new Error(`${String(request.service)}: credential response has no data`);
		}
		return { data: credential.data };
	}

	/** Tenant settings such as `force_429` and `force_status`. */
	async patchSettings(tenant: string, settings: Record<string, unknown>): Promise<void> {
		await this.ok('PATCH', `${this.tenantPath(tenant)}/settings`, settings);
	}

	/** Makes the next `count` requests to one service fail with the flag's status. */
	async setFault(tenant: string, flag: string, count: number): Promise<void> {
		await this.ok('PUT', `${this.tenantPath(tenant)}/faults`, { flag, count });
	}

	async state(tenant: string, service: string): Promise<unknown> {
		return await this.ok('GET', `${this.tenantPath(tenant)}/state/${encodeURIComponent(service)}`);
	}

	/** The tenant's event log, every service in one list. */
	async events(tenant: string): Promise<SimEvent[]> {
		const body = await this.ok('GET', `${this.tenantPath(tenant)}/monitor?limit=10000`);
		// The monitor answers with a plain array of events. Anything else is a failed read, not "no requests".
		if (!Array.isArray(body)) throw new Error(`tenant ${tenant}: the request log is not a list`);
		return body.filter(isSimEvent);
	}

	/** Applies simulated-user actions to a live tenant, in order; the server stops at the first error. */
	async applyEvents(
		tenant: string,
		service: string,
		events: Array<Omit<SimArrival, 'service'>>,
	): Promise<void> {
		await this.ok(
			'POST',
			`${this.tenantPath(tenant)}/events`,
			events.map((event) => ({ service, ...event })),
		);
	}

	async deleteTenant(tenant: string): Promise<void> {
		const result = await this.send('DELETE', this.tenantPath(tenant));
		if (result.status >= 300 && result.status !== 404) {
			throw new Error(`DELETE tenant ${tenant}: HTTP ${result.status}`);
		}
	}
}
