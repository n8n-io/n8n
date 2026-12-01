import type { AuthPrincipal, SecurityContext } from '@n8n/permissions';
import type { OAuthResourceGrant } from 'n8n-workflow';

import type { Credential, Extracted, Inbound, RejectReason, Result, Verified } from './pipeline';
import type { AuthorizationServerMetadata, Jwk, TrustedSource } from './trusted-source';
import type { SurfaceId } from './trusted-source-config';

/** What a resource's gate reads from the caller. A `Principal` and the `User` entity both satisfy it. */
export type ResourcePrincipal = AuthPrincipal & { id: string };

/** What the consent screen reads from the user. The `User` entity satisfies it. */
export type ResourceUser = ResourcePrincipal & { createdAt: Date };

export interface ConsentUiHints {
	/** design-system icon name (updatedIconSet) for the consent logo tile; omit to fall back to the generic mcp icon */
	icon?: string;
	/** noun key inserted into first-party consent copy, e.g. 'form' (later 'webhook'); resolved to a localized word on the frontend */
	consentType?: string;
}

/** Facts about a scope that the consent screen shows next to it, such as a spending limit. */
export interface ConsentScopeDetails {
	/** What the grant can spend each day, in USD. */
	dailySpendLimitUsd?: number;
}

/** Why a resource refused a user, for the refusal screen of the consent page. */
export interface ConsentRefusal {
	/** A reason the frontend resolves to copy, for the `consentType` of the resource. */
	reason: string;
	/** The project that owns the resource, when the refusal is about access to the project. */
	projectName?: string;
}

/**
 * Descriptor for an OAuth 2.1 protected resource served by this instance.
 *
 * All resources share a single authorization server (one issuer, one set of
 * `/authorize`/`/token`/`/register` endpoints, one signing key) but each
 * resource has its own canonical RFC 8707 resource URL, accepted audiences,
 * and advertised scopes.
 */
export interface ProtectedResource {
	/** Stable identifier, e.g. `'instance-mcp'`. */
	id: string;

	/** The surface this resource is served on. Every resolver knows which one it serves. */
	readonly surface: SurfaceId;

	/** Human readable name, for consent screen */
	displayName?: string;

	/** Presentational hints for the consent screen; omit for the default generic MCP icon. */
	uiHints?: ConsentUiHints;

	/**
	 * Canonical RFC 8707 resource URL used as the JWT `aud` claim and advertised
	 * as the resource indicator (e.g. `https://instance.example/mcp-server/http`).
	 * Resolved lazily so the instance base URL is read per request.
	 */
	getResourceUrl(): string;

	/**
	 * Every resource URL this resource is served at, canonical URL
	 * (`getResourceUrl()`) first. Treated as `[getResourceUrl()]` when not implemented.
	 */
	getResourceUrls?(): string[];

	/**
	 * All `aud` values accepted at this resource's gate. Must include the
	 * canonical resource URL; may include resource-specific legacy audiences.
	 */
	getAudiences(): string[];

	/** Trusted sources this resource accepts, when it narrows the surface's set (a trigger's selection). */
	getAcceptedSourceIds?(): string[];

	/** OAuth scopes advertised for this resource in discovery documents. */
	scopes: string[];

	/**
	 * Scopes *this user* may actually grant, narrowing {@link scopes}. Omit when
	 * every authenticated user can grant everything the resource supports.
	 */
	getGrantableScopes?(user: ResourceUser): Promise<string[]>;

	/**
	 * Scopes offered on the consent screen only when the client requests them by
	 * name. A client that requests no scopes is offered everything else.
	 */
	requestOnlyScopes?: readonly string[];

	/**
	 * Removes scopes that must not be granted to a client with these registered redirect
	 * URIs. Applied at `/authorize` and to every consent decision, after `getGrantableScopes`.
	 * It reads every registered URI, not only the one of this request, so the result is the
	 * same as at the endpoint that uses the grant.
	 */
	narrowScopesForClient?(
		scopes: string[],
		redirectUris: readonly string[],
	): string[] | Promise<string[]>;
	/** Details the consent screen shows for some scopes, keyed by scope. */
	getScopeDetails?(user: ResourceUser): Promise<Record<string, ConsentScopeDetails>>;

	/** Tool names unlocked by each grantable scope, for display on the consent screen. */
	getScopeTools?(): Record<string, string[]> | Promise<Record<string, string[]>>;

	/**
	 * Fallback audience for token requests that omit an RFC 8707 `resource`
	 * parameter (pre-8707 clients). At most one registered resource may be the default.
	 */
	isDefault?: boolean;

	/**
	 * Optional explicit allowlist of `redirect_uri` values accepted at `/authorize` for this
	 * resource. An empty array means "no additional restriction".
	 */
	getAllowedRedirectUris?(): Promise<string[]>;

	/** First-party resources skip the third-party consent treatment. */
	isFirstParty?: boolean;

	/**
	 * The instance's own authorization server skips the consent screen for the resource's own
	 * client. Only for a first-party resource.
	 */
	skipConsent?: boolean;

	/** Whether the resource is currently served. Treated as `true` when not implemented. */
	isAvailable?(): Promise<boolean>;

	/** Whether `user` may access this resource at all. */
	authorize(user: ResourcePrincipal): Promise<boolean>;

	/**
	 * Why {@link authorize} refuses `user`, for the consent page. Called only after a refusal.
	 * Omit it to keep the generic refusal message.
	 */
	describeRefusal?(user: ResourceUser): Promise<ConsentRefusal | undefined>;

	/** The grant sealed into a run, so the worker re-takes the same decision without the resource. */
	getGrant?(): OAuthResourceGrant;
}

/** What a resource contributes to advertising: RFC 9728 metadata and the 401 challenge. */
export type AdvertisedResource = Pick<Inbound, 'surface' | 'resource' | 'acceptedSourceIds'>;

/**
 * Authenticates, then identifies, in one call. Stops before resource authorization: the
 * caller decides what the returned context may do.
 */
export abstract class AuthenticationPipeline {
	abstract run(extracted: Extracted): Promise<Result<SecurityContext>>;
}

/** Why the caller was turned away: the pipeline's vocabulary, plus the resource's own refusal. */
export type RefusalReason = RejectReason | 'insufficient_scope';

export type Admitted = {
	ok: true;
	context: SecurityContext;
};

export type Refused = {
	ok: false;
	reason: RefusalReason;
	/** The resource as the pipeline saw it. Enough to build the challenge, without the request. */
	advertised: AdvertisedResource;
	/** Present when the pipeline accepted the token and the resource then refused the subject. */
	context?: SecurityContext;
};

export type AdmissionResult = Admitted | Refused;

/** What a challenge needs. A `Refused` fits. Without a reason, the challenge has no error. */
export type Refusal = Pick<Refused, 'advertised'> & { reason?: RefusalReason };

/**
 * What every surface does between taking a credential off the wire and acting as the caller:
 * stamp the inbound with the resource, run the pipeline, ask the resource to authorize the
 * subject, and build the 401 challenge when any of that fails.
 *
 * A surface keeps what is its own: where the credential travels (`Authorization`, a cookie,
 * a custom header, a token it just exchanged) and how it answers a refusal.
 */
export abstract class ResourceAdmission {
	/** Admits an extracted credential, for a surface that inspects it before the pipeline runs. */
	abstract admit(resource: ProtectedResource, extracted: Extracted): Promise<AdmissionResult>;

	/**
	 * Admits a bearer the surface already took out of its own carrier. An empty token is
	 * refused with `no-credential`, so the surface can still answer with the challenge.
	 */
	abstract admitBearer(
		resource: ProtectedResource,
		request: Omit<Inbound['request'], 'headers'>,
		token: string,
	): Promise<AdmissionResult>;

	/**
	 * The `WWW-Authenticate` value for a refusal: the advertised challenge, then the RFC 6750
	 * error. A refusal without a reason, or for a missing credential, gets no error (RFC 6750 §3.1).
	 */
	abstract challenge(refusal: Refusal): Promise<string>;

	/**
	 * Refuses for a reason the surface decides itself, before or after the pipeline, and writes
	 * the one denial line. The line has no token, no external subject and no email.
	 */
	abstract refuse(inbound: Inbound, reason: RefusalReason, context?: SecurityContext): Refused;
}

/** The dispatcher. Owns what every method shares: driver lookup and surface acceptance. */
export abstract class AuthenticationService {
	abstract authenticate(extracted: Extracted): Promise<Result<Verified>>;

	abstract advertise(
		resource: AdvertisedResource,
	): Promise<{ authorizationServers: string[]; challenges: string[] }>;
}

/**
 * One driver per credential kind and protocol family (`bearer` x `oauth2`). How the driver
 * verifies (signed JWT, introspection) is the driver's business, not a boundary.
 */
export abstract class AuthenticationDriver {
	abstract readonly credentialKind: Credential['kind'];

	abstract readonly sourceTypes: Array<TrustedSource['type']>;

	abstract selectSource(extracted: Extracted): Promise<TrustedSource | undefined>;

	abstract verify(extracted: Extracted, source: TrustedSource): Promise<Result<Verified>>;

	abstract advertise(
		resource: AdvertisedResource,
		sources: TrustedSource[],
	): { authorizationServers?: string[]; challenge?: string };
}

export abstract class IdentityService {
	abstract identify(verified: Verified): Promise<Result<SecurityContext>>;
}

/**
 * Reads, plus the one write the authentication pipeline needs. Admin writes stay on the module's
 * own store. Extend here when a second consumer needs one.
 */
export abstract class TrustedSourceStore {
	abstract getById(id: string): Promise<TrustedSource | undefined>;

	abstract getByIssuer(issuer: string): Promise<TrustedSource | undefined>;

	abstract listBySurface(surface: SurfaceId): Promise<TrustedSource[]>;

	/** Stamps the source's first authentication; `true` only for the caller that stamped it. */
	abstract recordFirstAuthentication(source: TrustedSource): Promise<boolean>;
}

/** The running instance's own OAuth2 server, read in process so its source is discovered like any other. */
export abstract class LocalAuthorizationServer {
	abstract getMetadata(): Promise<AuthorizationServerMetadata>;

	abstract getJwks(): Promise<{ keys: Jwk[] }>;

	/** Whether the server still honours an access token it signed: a revoked one verifies, yet is refused. */
	abstract isAccessTokenActive(token: string): Promise<boolean>;
}

export abstract class TrustedSourceGate {
	/** The worker path: re-take the sealed grant and the binding status without a token. */
	abstract authorizeSealed(input: {
		userId: string;
		grant: OAuthResourceGrant;
		binding?: { sourceId: string; subject: string };
	}): Promise<boolean>;
}
