import { randomBytes } from 'node:crypto';

import {
	authToken,
	basicCredentials,
	bearerToken,
	isAdminPath,
	json,
	parseTarget,
	type RequestTarget,
	textBodyBytes,
	withBody,
} from './http';
import type { ProviderAuth, ProviderDefinition } from './provider';
import { type ServiceContext, type ServiceDefinition, unknownTenant } from './service';
import {
	type ByteBudget,
	type SeedTemplate,
	SnapshotFormatError,
	type StoreSnapshot,
	TenantStore,
} from './store';
import type { CredentialResult, GymEvent, GymLimits, GymRequest, GymResponse } from './types';

export const TENANT_SNAPSHOT_FORMAT = 'ai-gym-ts-tenant';

export const TENANT_SNAPSHOT_VERSION = 1;

/** What a tenant holds for one provider, in a snapshot. */
export interface ProviderSnapshot {
	/** The ID of the provider. */
	id: string;
	/** The version of the provider that wrote the records. */
	version: number;
	/** The services of the provider whose seed records the tenant has. */
	seeded: string[];
	/** Token to service slug. */
	tokens: Array<[token: string, service: string]>;
	/** Service slug to signing secret. */
	secrets: Array<[service: string, secret: string]>;
	store: StoreSnapshot;
}

/**
 * What `Tenant.export()` returns: plain JSON. It holds what the tenant wrote, by provider. It does
 * not hold the shared seed records, which come with the code of a service, or the buffered
 * events: an import continues the event sequence with an empty log.
 */
export interface TenantSnapshot {
	format: typeof TENANT_SNAPSHOT_FORMAT;
	version: typeof TENANT_SNAPSHOT_VERSION;
	id: string;
	/** The key that the tokens of the tenant carry. */
	key: string;
	/** The last value of the ID counter. */
	seq: number;
	/** The sequence number of the last event. */
	eventSeq: number;
	providers: ProviderSnapshot[];
}

/** A snapshot as JSON text, with its size. See `Tenant.exportJson()`. */
export interface TenantExport {
	json: string;
	/** The UTF-8 length of `json`. */
	bytes: number;
	/** The number of records that the tenant wrote, without the shared seed records. */
	records: number;
}

export { SnapshotFormatError };

function field(value: unknown, name: keyof TenantSnapshot): unknown {
	return typeof value === 'object' && value !== null && name in value
		? Reflect.get(value, name)
		: undefined;
}

function isTenantSnapshot(value: unknown): value is TenantSnapshot {
	const key = field(value, 'key');
	const providers = field(value, 'providers');
	return (
		typeof field(value, 'id') === 'string' &&
		typeof key === 'string' &&
		/^[0-9a-f]{14}$/.test(key) &&
		isCounter(field(value, 'seq')) &&
		isCounter(field(value, 'eventSeq')) &&
		Array.isArray(providers) &&
		providers.every(isProviderSnapshot) &&
		new Set(providers.map((provider) => provider.id)).size === providers.length
	);
}

const isText = (value: unknown): value is string => typeof value === 'string';

const isCounter = (value: unknown): value is number =>
	Number.isSafeInteger(value) && typeof value === 'number' && value >= 0;

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/** A list of `[name, value]` pairs whose name is text and whose value passes `isValue`. */
function isPairList(value: unknown, isValue: (item: unknown) => boolean): boolean {
	return (
		Array.isArray(value) &&
		value.every(
			(pair) => Array.isArray(pair) && pair.length === 2 && isText(pair[0]) && isValue(pair[1]),
		)
	);
}

function isStoreSnapshot(value: unknown): value is StoreSnapshot {
	if (!isRecord(value)) return false;
	const { kinds, deleted, indexes } = value;
	return (
		isPairList(kinds, (rows) => isPairList(rows, isRecord)) &&
		Array.isArray(deleted) &&
		deleted.every((key) => isText(key) && key.includes('\u0000')) &&
		isPairList(indexes, () => true)
	);
}

function isProviderSnapshot(value: unknown): value is ProviderSnapshot {
	if (!isRecord(value)) return false;
	const { id, version, seeded, tokens, secrets, store } = value;
	return (
		isText(id) &&
		typeof version === 'number' &&
		Array.isArray(seeded) &&
		seeded.every(isText) &&
		isPairList(tokens, isText) &&
		isPairList(secrets, isText) &&
		isStoreSnapshot(store)
	);
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		throw new SnapshotFormatError('The tenant snapshot is not valid JSON.');
	}
}

/** Checks the format, version and shape of a snapshot, as an object or as JSON text. */
export function parseTenantSnapshot(value: unknown): TenantSnapshot {
	const parsed: unknown = typeof value === 'string' ? parseJson(value) : value;
	if (field(parsed, 'format') !== TENANT_SNAPSHOT_FORMAT) {
		throw new SnapshotFormatError(
			`The value is not a tenant snapshot of this Gym (format ${TENANT_SNAPSHOT_FORMAT}).`,
		);
	}
	const version = field(parsed, 'version');
	if (version !== TENANT_SNAPSHOT_VERSION) {
		throw new SnapshotFormatError(
			`The tenant snapshot has version ${String(version)}. This Gym reads version ${TENANT_SNAPSHOT_VERSION} only.`,
		);
	}
	if (!isTenantSnapshot(parsed)) {
		throw new SnapshotFormatError(
			'The tenant snapshot is missing a field or has one of another shape.',
		);
	}
	return parsed;
}

/** Events that one tenant keeps. Older events are dropped first. */
const MAX_EVENTS = 1_000;

/** A service throws it when the tenant cannot hold one more record. */
export class CapacityExceededError extends Error {
	constructor() {
		super('The tenant is full.');
	}
}

export interface RequestHandlerOptions {
	/** Slugs of the services to simulate. Omit for each service of the Gym. */
	services?: string[];
}

export type RequestHandler = (request: GymRequest) => Promise<GymResponse | undefined>;

/** What a tenant needs from its Gym: the providers, services and their shared seed records. */
export interface TenantServices {
	/** The service when its provider is loaded. */
	get(slug: string): ServiceDefinition | undefined;
	/** The service, loaded with its provider on the first call. */
	load(slug: string): Promise<ServiceDefinition | undefined>;
	/** The first service, of the selected ones, that serves the host, loaded. */
	forHost(host: string, selected?: ReadonlySet<string>): Promise<ServiceDefinition | undefined>;
	/** The shared seed records of the service, built on the first call. */
	seed(service: ServiceDefinition): SeedTemplate;
	providerOf(slug: string): ProviderDefinition | undefined;
	provider(id: string): ProviderDefinition | undefined;
	/** The ID of the provider that owns a store kind or index, by its namespace. */
	providerOfStoreName(name: string): string | undefined;
	auth(slug: string): ProviderAuth | undefined;
}

/**
 * One isolated world. Each test chat gets its own tenant. A tenant does not see or change the
 * records of another tenant, and a write over a shared seed record makes its own copy. The
 * tenants of a Gym share one byte budget (`maxBytes`), so a full Gym refuses writes in each
 * tenant. A service gets its state in the tenant on the first call to it, so a tenant costs
 * nothing for a service that its chat does not use.
 */
export class Tenant {
	private destroyed = false;

	private readonly store: TenantStore;

	private seq = 0;

	private readonly eventLog = new EventLog();

	/** Token to service slug. */
	private readonly tokens = new Map<string, string>();

	/** Service slug to the secret the tenant signs its events with. */
	private readonly secrets = new Map<string, string>();

	/** The services whose shared seed records the store has. */
	private readonly seeded = new Set<string>();

	/**
	 * The records of providers that a snapshot named and this Gym cannot read: a provider that it
	 * does not have, or another version of one. They go back into each export as they came, and
	 * the tenant does not serve the provider.
	 */
	private readonly carried = new Map<string, ProviderSnapshot>();

	private readonly context: ServiceContext;

	/**
	 * @param key 14 random hex digits, unique among the live tenants of the Gym. It is random, not
	 * a counter, so a tenant that another Gym imports does not take the key of one of its tenants.
	 */
	constructor(
		readonly id: string,
		readonly key: string,
		private readonly services: TenantServices,
		readonly limits: Readonly<GymLimits>,
		budget: ByteBudget,
		private readonly onDestroy: (tenant: Tenant) => void,
	) {
		this.store = new TenantStore(limits.maxRecordsPerTenant, limits.maxBytesPerTenant, budget);
		this.context = new TenantContext(this, this.store);
	}

	get isDestroyed(): boolean {
		return this.destroyed;
	}

	/** The bytes of the records of this tenant, as its byte limit counts them. */
	get usedBytes(): number {
		return this.store.byteSize;
	}

	/**
	 * A token names the tenant that minted it, as a token of the reference Gym does. Another tenant of
	 * the Gym, or a later tenant with the same ID, answers it with 401 `unknown_tenant`.
	 */
	async mintCredential(service: string): Promise<CredentialResult> {
		this.assertLive();
		const definition = await this.loadService(service);
		this.assertLive();
		const token = `${definition.tokenPrefix}gym_${this.key}_${randomBytes(16).toString('hex')}`;
		this.tokens.set(token, service);
		let secret = this.secrets.get(service);
		if (!secret) {
			secret = randomBytes(16).toString('hex');
			this.secrets.set(service, secret);
		}
		const auth = this.services.auth(service);
		return { ...definition.mintCredential(this.context, token, secret), ...signInFields(auth) };
	}

	/**
	 * A handler in the shape that n8n calls: a request to a host of a selected service gets a
	 * reply, a request to any other host gets `undefined`.
	 */
	requestHandler(options: RequestHandlerOptions = {}): RequestHandler {
		const selected = options.services ? new Set(options.services) : undefined;
		return async (request) => await this.dispatch(selected, request);
	}

	async state(service: string): Promise<Record<string, unknown>> {
		this.assertLive();
		const definition = await this.loadService(service);
		this.ensureSeeded(definition);
		return definition.stateView(this.context);
	}

	async events(options: { since?: number } = {}): Promise<{ events: GymEvent[] }> {
		return { events: this.eventLog.since(options.since ?? 0, this.id) };
	}

	/** Puts the state back to a new tenant. The tokens and the event log are kept. */
	async reset(): Promise<{ reset: boolean }> {
		this.assertLive();
		this.store.clear();
		this.seeded.clear();
		this.carried.clear();
		this.eventLog.add('admin', 'tenant.reset', '', true);
		return { reset: true };
	}

	/** The IDs of the providers whose saved records this tenant keeps but cannot serve. */
	get carriedProviders(): string[] {
		return [...this.carried.keys()];
	}

	/**
	 * The state of the tenant as plain JSON, for `Gym.importTenant`. The records are the objects
	 * of the tenant, so serialise the snapshot before the next call to the tenant.
	 */
	async export(): Promise<TenantSnapshot> {
		this.assertLive();
		const byProvider = new Map<string, ProviderSnapshot>();
		const entry = (providerId: string): ProviderSnapshot | undefined => {
			if (this.carried.has(providerId)) return undefined;
			let found = byProvider.get(providerId);
			if (!found) {
				const provider = this.services.provider(providerId);
				if (!provider) throw new Error(`The Gym has no provider ${providerId}.`);
				found = {
					id: providerId,
					version: provider.version,
					seeded: [],
					tokens: [],
					secrets: [],
					store: { kinds: [], deleted: [], indexes: [] },
				};
				byProvider.set(providerId, found);
			}
			return found;
		};
		const ofService = (slug: string) => {
			const provider = this.services.providerOf(slug);
			if (!provider) throw new Error(`The Gym has no service ${slug}.`);
			return entry(provider.id);
		};
		const ofStoreName = (name: string) => {
			const provider = this.services.providerOfStoreName(name);
			if (!provider) throw new Error(`No provider owns the store name ${name}.`);
			return entry(provider);
		};

		for (const slug of this.seeded) ofService(slug)?.seeded.push(slug);
		for (const [token, slug] of this.tokens) ofService(slug)?.tokens.push([token, slug]);
		for (const [slug, secret] of this.secrets) ofService(slug)?.secrets.push([slug, secret]);
		const store = this.store.snapshot();
		for (const [kind, rows] of store.kinds) ofStoreName(kind)?.store.kinds.push([kind, rows]);
		for (const deleted of store.deleted) {
			ofStoreName(deleted.slice(0, deleted.indexOf('\u0000')))?.store.deleted.push(deleted);
		}
		for (const [name, value] of store.indexes) {
			ofStoreName(name)?.store.indexes.push([name, value]);
		}
		return {
			format: TENANT_SNAPSHOT_FORMAT,
			version: TENANT_SNAPSHOT_VERSION,
			id: this.id,
			key: this.key,
			seq: this.seq,
			eventSeq: this.eventLog.position,
			providers: [...byProvider.values(), ...this.carried.values()],
		};
	}

	/** The snapshot of `export()` as JSON text, with its size in bytes and its record count. */
	async exportJson(): Promise<TenantExport> {
		const snapshot = await this.export();
		const json = JSON.stringify(snapshot);
		let records = 0;
		for (const provider of snapshot.providers) {
			for (const [, rows] of provider.store.kinds) records += rows.length;
		}
		return { json, bytes: Buffer.byteLength(json, 'utf8'), records };
	}

	/**
	 * Fills a new tenant from a snapshot. For `Gym.importTenant` only, after it loaded the seeded
	 * services. The records of a provider that this Gym does not have, or has in another version,
	 * stay as they are for the next export.
	 */
	restore(snapshot: TenantSnapshot): void {
		for (const saved of snapshot.providers) {
			const provider = this.services.provider(saved.id);
			if (!provider || provider.version !== saved.version) {
				// The records count against the budgets, though the tenant does not serve them.
				if (!this.store.carry(saved.store)) throw new CapacityExceededError();
				this.carried.set(saved.id, saved);
				continue;
			}
			const seeds = saved.seeded.map((slug) => {
				const service = this.services.get(slug);
				if (!service) throw new Error(`The Gym has no service ${slug}.`);
				this.seeded.add(slug);
				return this.services.seed(service);
			});
			if (!this.store.restore(saved.store, seeds)) throw new CapacityExceededError();
			for (const [token, service] of saved.tokens) this.tokens.set(token, service);
			for (const [service, secret] of saved.secrets) this.secrets.set(service, secret);
		}
		this.seq = snapshot.seq;
		this.eventLog.position = snapshot.eventSeq;
	}

	async destroy(): Promise<{ deleted: boolean }> {
		if (this.destroyed) return { deleted: false };
		this.destroyed = true;
		this.store.clear();
		this.tokens.clear();
		this.eventLog.clear();
		this.onDestroy(this);
		return { deleted: true };
	}

	/** For the context of the services. */
	nextSeq(): number {
		return ++this.seq;
	}

	ownsToken(service: string, token: string): boolean {
		return this.tokens.get(token) === service;
	}

	/** The token of the request, where the sign-in type of the service puts it. */
	requestToken(service: string, request: RequestTarget): string {
		const auth = this.services.auth(service);
		return auth ? authToken(request, auth) : bearerToken(request);
	}

	mintUrlToken(prefix: string): string {
		return `${prefix}gymr_${this.key}_${randomBytes(4).toString('hex')}`;
	}

	recordChange(type: string, entity: { type: string; id: string }) {
		this.eventLog.add('state_change', type, '', true, undefined, entity);
	}

	/**
	 * Answers one request. After the service is loaded, the reply runs in one step without an
	 * `await`, so two calls to a tenant never interleave their writes.
	 */
	private async dispatch(
		selected: ReadonlySet<string> | undefined,
		request: GymRequest,
	): Promise<GymResponse | undefined> {
		const target = parseTarget(request);
		if (!target) return undefined;
		const service = await this.services.forHost(target.host, selected);
		if (!service) return undefined;
		// A handler can outlive its tenant. It then answers as the reference Gym, and does not throw.
		if (this.destroyed) return service.replyWithoutTenant(target);
		if (this.isCarried(service.slug)) return undefined;
		if (isAdminPath(target.path)) {
			return this.logged(service.slug, target, '', false, json(404, adminPath));
		}
		if (this.isForeignToken(this.requestToken(service.slug, target))) {
			return this.logged(service.slug, target, '', false, unknownTenant());
		}
		if (this.hasOtherBasicUser(service.slug, target)) {
			return this.logged(service.slug, target, '', false, json(401, otherBasicUser));
		}
		// Refuse a large text body before it is parsed.
		if ((textBodyBytes(request.body) ?? 0) > this.limits.maxBodyBytes) {
			return this.logged(service.slug, target, '', false, json(413, requestTooLarge));
		}
		const parsed = withBody(target, request.body, this.limits.maxJsonDepth);
		if (Buffer.byteLength(parsed.rawBody) > this.limits.maxBodyBytes) {
			return this.logged(service.slug, parsed, '', false, json(413, requestTooLarge));
		}
		this.ensureSeeded(service);
		try {
			const reply = service.handle(this.context, parsed);
			return this.logged(service.slug, parsed, reply.eventType, reply.ok, reply.response);
		} catch (error) {
			if (error instanceof CapacityExceededError) {
				return this.logged(service.slug, parsed, '', false, json(507, capacityExceeded));
			}
			throw error;
		}
	}

	private logged(
		service: string,
		request: { method: string; host: string; path: string },
		type: string,
		ok: boolean,
		response: GymResponse,
	): GymResponse {
		const success = ok && response.statusCode < 400;
		// Only the request line: the headers and the body can hold tokens.
		const line = { method: request.method, host: request.host, path: request.path };
		this.eventLog.add('request', type, service, success, line, undefined, response.statusCode);
		return response;
	}

	/** The seed of a service always fits, so a full Gym can still serve a new tenant. */
	private ensureSeeded(service: ServiceDefinition) {
		if (!service.seedRecords) return;
		const template = this.services.seed(service);
		if (!this.store.hasSeed(template)) {
			this.store.attach(template);
			this.seeded.add(service.slug);
		}
	}

	private isCarried(slug: string): boolean {
		const provider = this.services.providerOf(slug);
		return provider !== undefined && this.carried.has(provider.id);
	}

	private async loadService(slug: string): Promise<ServiceDefinition> {
		const service = await this.services.load(slug);
		if (!service) throw new Error(`The Gym has no service ${slug}.`);
		if (this.isCarried(slug)) {
			throw new Error(`The tenant keeps records of ${slug} from another version of its provider.`);
		}
		return service;
	}

	private assertLive() {
		if (this.destroyed) throw new Error(`tenant ${this.id} was destroyed`);
	}

	/**
	 * `true` when the service uses basic auth and the request signs in with another user name.
	 * The token is then empty, as for a request without a token, so the Gym says why.
	 */
	private hasOtherBasicUser(service: string, request: RequestTarget): boolean {
		const auth = this.services.auth(service);
		if (auth?.type !== 'basic') return false;
		const basic = basicCredentials(request);
		return basic !== undefined && basic.username !== auth.username;
	}

	private isForeignToken(token: string): boolean {
		const minted = GYM_TOKEN.exec(token);
		return minted !== null && minted[1] !== this.key;
	}
}

/** What a service gets for one call: the tenant, without its own methods. */
class TenantContext implements ServiceContext {
	constructor(
		private readonly tenant: Tenant,
		readonly store: TenantStore,
	) {}

	get tenantId(): string {
		return this.tenant.id;
	}

	get limits(): Readonly<GymLimits> {
		return this.tenant.limits;
	}

	now(): number {
		return Date.now();
	}

	nextSeq(): number {
		return this.tenant.nextSeq();
	}

	ownsToken(service: string, token: string): boolean {
		return this.tenant.ownsToken(service, token);
	}

	ownsRequest(service: string, request: RequestTarget): boolean {
		return this.tenant.ownsToken(service, this.tenant.requestToken(service, request));
	}

	mintUrlToken(prefix: string): string {
		return this.tenant.mintUrlToken(prefix);
	}

	recordChange(type: string, entity: { type: string; id: string }): void {
		this.tenant.recordChange(type, entity);
	}
}

type EventKind = GymEvent['kind'];

/**
 * What most events share: the kind, type, service and request line. The Gym keeps one of each,
 * so an event of a tenant holds a reference to it. The cache stops growing at its limit; an
 * event after that gets a shape of its own.
 */
interface EventShape {
	kind: EventKind;
	type: string;
	service: string;
	success: boolean;
	request?: { method: string; host: string; path: string };
	entityType?: string;
}

const SHAPES = new Map<string, EventShape>();
const MAX_SHAPES = 4_096;

function shapeOf(shape: EventShape): EventShape {
	const { kind, type, service, success, request, entityType } = shape;
	const key = [
		kind,
		type,
		service,
		success ? 1 : 0,
		request?.method,
		request?.host,
		request?.path,
		entityType,
	].join('\u0000');
	const known = SHAPES.get(key);
	if (known) return known;
	const frozen = Object.freeze({
		...shape,
		...(request ? { request: Object.freeze({ ...request }) } : {}),
	});
	if (SHAPES.size < MAX_SHAPES) SHAPES.set(key, frozen);
	return frozen;
}

/**
 * The event log of a tenant, in columns: a time, a shared shape, a status and an entity ID for
 * each event. The columns grow to `MAX_EVENTS` and then hold the newest events in a ring, so an
 * event costs the same with a full log. The log builds the `GymEvent` objects, with their ISO
 * times, only when a caller reads them.
 */
class EventLog {
	private times: number[] = [];

	private shapes: EventShape[] = [];

	private statuses: number[] = [];

	private entityIds: Array<string | undefined> = [];

	/** The column position of the oldest event, once the ring is full. */
	private head = 0;

	/** The sequence number of the last event. */
	private last = 0;

	/** The sequence number of the last event. An import sets it on an empty log. */
	get position(): number {
		return this.last;
	}

	set position(seq: number) {
		this.last = seq;
	}

	add(
		kind: EventKind,
		type: string,
		service: string,
		success: boolean,
		request?: { method: string; host: string; path: string },
		entity?: { type: string; id: string },
		status = 0,
	) {
		const shape = shapeOf({ kind, type, service, success, request, entityType: entity?.type });
		this.last++;
		if (this.times.length < MAX_EVENTS) {
			this.times.push(Date.now());
			this.shapes.push(shape);
			this.statuses.push(status);
			this.entityIds.push(entity?.id);
			return;
		}
		const at = this.head;
		this.times[at] = Date.now();
		this.shapes[at] = shape;
		this.statuses[at] = status;
		this.entityIds[at] = entity?.id;
		this.head = (at + 1) % MAX_EVENTS;
	}

	since(seq: number, tenant: string): GymEvent[] {
		const count = this.times.length;
		const first = this.last - count + 1;
		const events: GymEvent[] = [];
		for (let n = Math.max(0, seq - first + 1); n < count; n++) {
			const at = (this.head + n) % count;
			const shape = this.shapes[at];
			const event: GymEvent = {
				outcome: shape.success ? 'success' : 'failure',
				kind: shape.kind,
				type: shape.type,
				service: shape.service,
				seq: first + n,
				ts: new Date(this.times[at]).toISOString(),
				tenant,
			};
			if (shape.request) event.request = { ...shape.request, status: this.statuses[at] };
			if (shape.entityType !== undefined) {
				event.entity = { type: shape.entityType, id: this.entityIds[at] ?? '' };
			}
			events.push(event);
		}
		return events;
	}

	clear() {
		this.times = [];
		this.shapes = [];
		this.statuses = [];
		this.entityIds = [];
		this.head = 0;
	}
}

/** What n8n needs to sign a request in the way of the sign-in type of the service. */
function signInFields(auth: ProviderAuth | undefined): Partial<CredentialResult> {
	if (!auth) return {};
	if (auth.type === 'basic') return { type: 'basic', username: auth.username };
	if (auth.type === 'query') return { type: 'query', param: auth.param };
	return { header: auth.header, prefix: auth.prefix };
}

/** The key of the tenant in a token that a tenant of a Gym minted. */
const GYM_TOKEN = /gym_([0-9a-f]{14})_[0-9a-f]+$/;

const requestTooLarge = {
	ok: false,
	error: 'request_too_large',
	detail: "the request body is larger than the gym's request buffer",
};

const otherBasicUser = {
	ok: false,
	error: 'basic_user_mismatch',
	detail: 'the basic auth user name is not the one that the service declares',
};

const capacityExceeded = { ok: false, error: 'gym_capacity_exceeded' };

const adminPath = {
	ok: false,
	error: 'not_found',
	detail: 'the admin API of the gym is not served here',
};
