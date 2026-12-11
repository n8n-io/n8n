import { randomBytes } from 'node:crypto';

import {
	authToken,
	bearerToken,
	isAdminPath,
	json,
	parseTarget,
	type RequestTarget,
	textBodyBytes,
	withBody,
} from './http';
import type { ProviderAuth } from './provider';
import { type ServiceContext, type ServiceDefinition, unknownTenant } from './service';
import { type ByteBudget, type SeedTemplate, TenantStore } from './store';
import type { CredentialResult, GymEvent, GymLimits, GymRequest, GymResponse } from './types';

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
	/** The service, loaded with its provider on the first call. */
	load(slug: string): Promise<ServiceDefinition | undefined>;
	/** The first service, of the selected ones, that serves the host, loaded. */
	forHost(host: string, selected?: ReadonlySet<string>): Promise<ServiceDefinition | undefined>;
	/** The shared seed records of the service, built on the first call. */
	seed(service: ServiceDefinition): SeedTemplate;
	auth(slug: string): ProviderAuth | undefined;
}

/**
 * One isolated world. Each test chat gets its own tenant, and a tenant shares no state with
 * another tenant. A service gets its state in the tenant on the first call to it, so a tenant
 * costs nothing for a service that its chat does not use.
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
		const definition = await this.loadService(service);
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
		this.eventLog.add('admin', 'tenant.reset', '', true);
		return { reset: true };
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
		if (isAdminPath(target.path)) {
			return this.logged(service.slug, target, '', false, json(404, adminPath));
		}
		if (
			this.isForeignToken(bearerToken(target)) ||
			this.isForeignToken(this.requestToken(service.slug, target))
		) {
			return this.logged(service.slug, target, '', false, unknownTenant());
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
		this.eventLog.add('request', type, service, success, request, undefined, response.statusCode);
		return response;
	}

	/** The seed of a service always fits, so a full Gym can still serve a new tenant. */
	private ensureSeeded(service: ServiceDefinition) {
		if (!service.seedRecords) return;
		const template = this.services.seed(service);
		if (!this.store.hasSeed(template)) {
			this.store.attach(template);
		}
	}

	private async loadService(slug: string): Promise<ServiceDefinition> {
		const service = await this.services.load(slug);
		if (!service) throw new Error(`The Gym has no service ${slug}.`);
		return service;
	}

	private assertLive() {
		if (this.destroyed) throw new Error(`tenant ${this.id} was destroyed`);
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
const GYM_TOKEN = /^[a-z0-9_.]+-?gym_([0-9a-f]{14})_[0-9a-f]+$/;

const requestTooLarge = {
	ok: false,
	error: 'request_too_large',
	detail: "the request body is larger than the gym's request buffer",
};

const capacityExceeded = { ok: false, error: 'gym_capacity_exceeded' };

const adminPath = {
	ok: false,
	error: 'not_found',
	detail: 'the admin API of the gym is not served here',
};
