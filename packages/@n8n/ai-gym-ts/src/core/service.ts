import type { ParsedRequest, RequestTarget } from './http';
import type { StoredRecord, TenantStore } from './store';
import type { CredentialResult, GymLimits, GymResponse } from './types';

/** What a service gets from its tenant for one call. */
export interface ServiceContext {
	readonly tenantId: string;
	readonly store: TenantStore;
	readonly limits: Readonly<GymLimits>;
	/** Milliseconds since the epoch. The Gym follows the wall clock. */
	now(): number;
	/** A number that grows with each call to the tenant. */
	nextSeq(): number;
	/** `true` when the tenant minted the token for this service. */
	ownsToken(service: string, token: string): boolean;
	/**
	 * `true` when the request carries a token that the tenant minted for this service, in the
	 * place that the sign-in type of the service names.
	 */
	ownsRequest(service: string, request: RequestTarget): boolean;
	/**
	 * A new secret for a URL, for example the last segment of a Slack incoming webhook. It names
	 * the tenant, as a URL token of the reference Gym does.
	 */
	mintUrlToken(prefix: string): string;
	/** Records a change of state in the event log of the tenant. */
	recordChange(type: string, entity: { type: string; id: string }): void;
}

/** What the seed records of a service can depend on: the options of the Gym, not the tenant. */
export interface SeedOptions {
	/** The time zone of the Gym, a valid IANA name. */
	timeZone: string;
}

export interface ServiceReply {
	response: GymResponse;
	/** The type of the event to log, for example `chat_message.sent`. */
	eventType: string;
	/** `false` when the reply reports an error of the simulated service. */
	ok: boolean;
}

/**
 * A simulated service. Each tenant has its own state for each service, so a service holds no
 * state of its own. Data that does not change, such as a tool catalogue, belongs in the module
 * of the service, where each tenant shares it.
 */
export interface ServiceDefinition {
	readonly slug: string;
	readonly hosts: readonly string[];
	/** The start of each token the service mints, for example `xoxb-`. */
	readonly tokenPrefix: string;

	/**
	 * The records that each new tenant has, for example the `#general` channel, as
	 * `[kind, key, record]`. The Gym builds them once and shares them between its tenants, so
	 * they cannot depend on the tenant. A tenant gets them on its first call to the service.
	 */
	seedRecords?(options: SeedOptions): Iterable<[kind: string, key: string, record: StoredRecord]>;

	/**
	 * Builds the credential from the token and the signing secret that the tenant made. The
	 * service does not make them; it adds the fields that its n8n credential needs.
	 */
	mintCredential(context: ServiceContext, token: string, secret: string): CredentialResult;

	handle(context: ServiceContext, request: ParsedRequest): ServiceReply;

	/**
	 * The reply to a call to a tenant that was destroyed, or to a tenant of a closed Gym. It is
	 * the reply of the reference Gym, which no longer finds the tenant of the token.
	 */
	replyWithoutTenant(request: RequestTarget): GymResponse;

	/** A readable view of the state of the service in one tenant. */
	stateView(context: ServiceContext): Record<string, unknown>;
}

/**
 * A service that the Gym knows by slug and hosts, and loads on its first use: the first request
 * to one of its hosts, the first credential, or the first state view. A Gym with many services
 * then starts without the code of the services that no test chat uses.
 */
export interface LazyServiceDefinition {
	readonly slug: string;
	readonly hosts: readonly string[];
	load(): ServiceDefinition;
}

export function isLazyService(
	service: ServiceDefinition | LazyServiceDefinition,
): service is LazyServiceDefinition {
	return 'load' in service && typeof service.load === 'function';
}

/** The reply of the reference Gym to a token of another tenant, or of no tenant that still exists. */
export function unknownTenant(): GymResponse {
	return {
		statusCode: 401,
		headers: { 'content-type': 'application/json' },
		body: { error: 'unknown_tenant' },
	};
}

/**
 * The reply for a route that the Gym does not serve. A 501 tells n8n that the simulator has a
 * gap, so the call is blocked as unsupported. n8n shows `detail` to the model and the user, so
 * `detail` says what is missing and, where it helps, what the service serves instead.
 */
export function notImplemented(service: string, detail: string): ServiceReply {
	return {
		response: {
			statusCode: 501,
			headers: { 'content-type': 'application/json' },
			body: {
				ok: false,
				error: 'not_implemented',
				detail: `${service} in the test world ${detail}.`,
			},
		},
		eventType: '',
		ok: false,
	};
}
