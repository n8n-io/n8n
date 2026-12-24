import {
	InvalidClientError,
	InvalidRequestError,
	OAuthError,
	ServerError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { authorizationHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/authorize.js';
import { clientRegistrationHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/register.js';
import { revocationHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/revoke.js';
import { tokenHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/token.js';
import { inProduction, Logger } from '@n8n/backend-common';
import { GlobalConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import {
	createIpRateLimit,
	Get,
	Options,
	RootLevelController,
	StaticRouterMetadata,
} from '@n8n/decorators';
import { Container } from '@n8n/di';
import { AuthenticationService, type SurfaceId } from '@n8n/inbound-auth';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { isRecord } from '@n8n/utils/is-record';
import type { Response, Request, RequestHandler, Router } from 'express';
import { ipKeyGenerator, rateLimit as expressRateLimit } from 'express-rate-limit';
import { z } from 'zod/v4';

import { isServiceAccountsFeatureEnabled } from '@/services/service-accounts-flag';
import { EventService, UrlService } from '@n8n/backend-services';
import {
	type ProtectedResource,
	ProtectedResourceRegistry,
	advertisedScopesOf,
} from '@n8n/backend-services/auth';

import { OAuthClientCredentialsService } from './oauth-client-credentials.service';
import { OAuthServerLocalAuthorizationServer } from './oauth-local-authorization-server';
import type { OAuthFlowOutcome } from './oauth-server.events';
import { OAuthServerConfig } from './oauth-server.config';
import { OAuthServerService } from './oauth-server.service';
import { oauthFlowContext } from './oauth-flow-context';
import { buildOAuthClientLimitReachedMessage } from './oauth.errors';
import { OAuthHelpers } from './oauth.helpers';

const oauthServerService = Container.get(OAuthServerService);
const globalConfig = Container.get(GlobalConfig);
const oauthServerConfig = Container.get(OAuthServerConfig);
const logger = Container.get(Logger);
const urlService = Container.get(UrlService);
const clientCredentialsService = Container.get(OAuthClientCredentialsService);
const eventService = Container.get(EventService);

/**
 * Records the outcome of each client registration as an OAuth flow step. Consumers keep only
 * the steps of their own resources, from the `resource` the client sent.
 */
const trackRegisterStep: RequestHandler = (req, res, next) => {
	const resourceUrl =
		isRecord(req.body) && typeof req.body.resource === 'string' ? req.body.resource : undefined;
	res.on('finish', () => {
		const outcome: OAuthFlowOutcome =
			res.statusCode >= 200 && res.statusCode < 300
				? 'ok'
				: res.statusCode === 503
					? 'limit_reached'
					: 'error';
		// Telemetry only. A throw in a `finish` handler is an uncaught exception.
		try {
			eventService.emit('oauth-flow-step', {
				step: 'register',
				outcome,
				...(resourceUrl !== undefined && { resourceUrl }),
			});
		} catch (error) {
			logger.warn('Could not record an OAuth flow step', { error: ensureError(error).message });
		}
	});
	next();
};

/**
 * Surfaces that authenticate through the inbound-auth pipeline advertise the trusted sources
 * accepted there. A trigger resource joins through `getAcceptedSourceIds()` instead, which also
 * narrows the advertised issuers to the source its node selected.
 */
const PIPELINE_SURFACES: ReadonlySet<SurfaceId> = new Set<SurfaceId>([
	'public-api',
	'instance-mcp',
]);

/**
 * Pre-check guard for the unauthenticated DCR endpoint. Short-circuits with
 * a structured `server_error` response when the instance is at the
 * registered-client cap and no unconsented client can be deleted to make
 * room. Returns HTTP 503 because limit exhaustion is a temporary capacity
 * condition, not an internal failure.
 *
 * The post-insert rollback in `enforceClientLimit` throws
 * `OAuthClientLimitReachedError` (a `ServerError` subclass) so the SDK
 * surfaces the same body shape on the rare race path; the SDK's register
 * handler hardcodes 500 for `ServerError`, so that path returns 500 with
 * an identical body.
 */
const oauthClientLimitGuard: RequestHandler = async (_req, res, next) => {
	if (!(await oauthServerService.hasRoomForNewClient())) {
		const limit = globalConfig.endpoints.mcpMaxRegisteredClients;
		logger.warn('OAuth client registration rejected: instance limit reached (pre-check)', {
			limit,
		});
		res.status(503).json({
			error: 'server_error',
			error_description: buildOAuthClientLimitReachedMessage(limit),
		});
		return;
	}
	next();
};

/**
 * Mirrors the SDK's `RequestAuthorizationParamsSchema`, which it does not
 * export: the authorization request parameters it checks after it has
 * resolved the client.
 */
const authorizationRequestParamsSchema = z.object({
	response_type: z.literal('code'),
	code_challenge: z.string(),
	code_challenge_method: z.literal('S256'),
	scope: z.string().optional(),
	state: z.string().optional(),
	resource: z.url().optional(),
});

/**
 * Validates the authorization request parameters before the SDK handler runs,
 * so that every invalid request gets a direct error response.
 */
const authorizationRequestValidator: RequestHandler = (req, res, next) => {
	const params: unknown = req.method === 'POST' ? req.body : req.query;
	const resource = isRecord(params) ? params.resource : undefined;
	const context = { reported: false };
	if (typeof resource === 'string') {
		res.on('finish', () => {
			if (context.reported || res.statusCode < 400) return;
			oauthServerService.recordRejectedRequest(
				'authorize',
				res.statusCode === 400 ? 'invalid_request' : 'error',
				resource,
			);
		});
	}
	const result = authorizationRequestParamsSchema.safeParse(params);
	if (result.success) {
		oauthFlowContext.run(context, next);
		return;
	}
	res.setHeader('Cache-Control', 'no-store');
	res.status(400).json(new InvalidRequestError(result.error.message).toResponseObject());
};

/**
 * The SDK's authorization handler redirects request-validation errors (e.g.
 * missing `code_challenge`) back to the client without the RFC 9207 `iss`
 * parameter, while our metadata advertises
 * `authorization_response_iss_parameter_supported`. Wrap `res.location`
 * (which `res.redirect` sets its target through) so every absolute-URL
 * redirect from the authorize route carries `iss` matching the advertised
 * issuer. Internal relative redirects (consent screen) pass through
 * untouched. Remove once `@modelcontextprotocol/sdk` ships
 * `authorizationHandler({ issuerUrl })` (on upstream main, unreleased as of
 * 1.29.0) and the catalog version is bumped past it.
 */
const rfc9207IssuerParam: RequestHandler = (_req, res, next) => {
	const originalLocation = res.location.bind(res);
	res.location = (url: string) =>
		originalLocation(OAuthHelpers.setIssuerParam(url, urlService.getInstanceBaseUrl()));
	next();
};

/**
 * The SDK's token handler serializes every rejection (unknown client, expired
 * or reused code, PKCE mismatch, ...) straight into the HTTP response without
 * logging, which leaves a failed token exchange with no trace in the server
 * logs at all. Wrap `res.json` so the token route reports what it rejected and
 * for which client.
 */
const logTokenFailures: RequestHandler = (req, res, next) => {
	const originalJson = res.json.bind(res);
	res.json = (body?: unknown) => {
		if (res.statusCode >= 400) {
			const errorBody = isRecord(body) ? body : {};
			// The SDK's handler parses the form body before it responds, so the
			// request body is populated by the time this runs.
			const requestBody = isRecord(req.body) ? req.body : {};
			const grantType = requestBody.grant_type;
			if (grantType === 'authorization_code' || grantType === 'refresh_token') {
				const { error } = errorBody;
				oauthServerService.recordRejectedRequest(
					grantType === 'authorization_code' ? 'token' : 'refresh',
					error === 'invalid_grant' || error === 'invalid_request' ? error : 'error',
					requestBody.resource,
				);
			}
			// A `client_secret_basic` request has no `client_id` field; its id is the
			// Basic username.
			const clientId =
				typeof requestBody.client_id === 'string'
					? requestBody.client_id
					: OAuthHelpers.basicAuthClientId(req.headers.authorization);
			logger.warn('OAuth token request failed', {
				statusCode: res.statusCode,
				error: errorBody.error,
				errorDescription: errorBody.error_description,
				grantType: requestBody.grant_type,
				clientId,
			});
		}
		return originalJson(body);
	};
	oauthFlowContext.run({ reported: false }, next);
};

/** A header with the Basic scheme is the authentication method, also when it does not parse. */
const usesBasicScheme = (req: Request) => /^Basic(\s|$)/i.test(req.headers.authorization ?? '');

/**
 * The rate limit key of a token request. A login of the client of a service account counts for
 * the address and the client, so that the service accounts behind one address do not share one
 * limit. Each other request counts for the address.
 */
const tokenRateLimitKey = async (req: Request): Promise<string> => {
	const ip = ipKeyGenerator(req.ip ?? '');
	const body = isRecord(req.body) ? req.body : {};
	if (body.grant_type !== 'client_credentials' || !isServiceAccountsFeatureEnabled()) return ip;

	// The same precedence as the grant.
	const clientId = usesBasicScheme(req)
		? OAuthHelpers.basicAuthClientId(req.headers.authorization)
		: body.client_id;
	if (typeof clientId !== 'string' || clientId === '') return ip;

	return (await clientCredentialsService.isServiceAccountClient(clientId))
		? `${ip} ${clientId}`
		: ip;
};

// One limiter for both token paths, so that a client has one count. It runs in production only,
// like the other rate limits. A limit of 0 turns it off.
const tokenRateLimit: RequestHandler[] =
	inProduction && oauthServerConfig.rateLimitToken > 0
		? [
				expressRateLimit({
					limit: oauthServerConfig.rateLimitToken,
					windowMs: 5 * Time.minutes.toMilliseconds,
					message: { message: 'Too many requests' },
					keyGenerator: tokenRateLimitKey,
				}),
			]
		: [];

const ClientCredentialRequestSchema = z.object({
	grant_type: z.literal('client_credentials'),
	client_id: z.string().optional(),
	client_secret: z.string().optional(),
	scope: z.string().optional(),
	resource: z.string().optional(),
});

/**
 * The client-credentials grant for the client of a service account. The SDK
 * token handler does not offer this grant. A request for another grant, and
 * each request while the feature is off, goes on to the SDK router.
 */
const clientCredentialsGrant: RequestHandler = async (req, res, next) => {
	if (req.method !== 'POST') {
		next();
		return;
	}
	const body = isRecord(req.body) ? req.body : {};
	if (body.grant_type !== 'client_credentials' || !isServiceAccountsFeatureEnabled()) {
		next();
		return;
	}

	// RFC 6749 section 5.1 requires both headers on a token response.
	res.setHeader('Cache-Control', 'no-store');
	res.setHeader('Pragma', 'no-cache');

	const parseResult = ClientCredentialRequestSchema.safeParse(body);

	if (!parseResult.success) {
		res
			.status(400)
			.json(new InvalidRequestError('Invalid client credentials request').toResponseObject());
		return;
	}
	const { client_id: bodyClientId, client_secret: bodyClientSecret } = parseResult.data;

	const usesBasic = usesBasicScheme(req);
	const basic = usesBasic
		? OAuthHelpers.basicAuthCredentials(req.headers.authorization)
		: undefined;

	// RFC 6749 section 2.3: a client uses one authentication method for each request.
	if (
		usesBasic &&
		(bodyClientSecret !== undefined ||
			(bodyClientId !== undefined && bodyClientId !== basic?.clientId))
	) {
		res
			.status(400)
			.json(new InvalidRequestError('Use one client authentication method').toResponseObject());
		return;
	}

	try {
		const loginResult = await clientCredentialsService.login({
			clientId: usesBasic ? basic?.clientId : bodyClientId,
			clientSecret: usesBasic ? basic?.clientSecret : bodyClientSecret,
			scope: parseResult.data.scope,
			resource: parseResult.data.resource,
			clientIp: req.ip ?? 'unknown',
		});

		res.json(loginResult);
	} catch (error) {
		// `logTokenFailures` logs each refusal. An error of another kind needs its own line.
		if (!(error instanceof OAuthError)) {
			logger.error('OAuth client credentials login failed', { error });
		}
		const oauthError =
			error instanceof OAuthError ? error : new ServerError('Internal Server Error');
		if (oauthError instanceof InvalidClientError && usesBasic)
			res.setHeader('WWW-Authenticate', 'Basic realm="n8n"');
		res
			.status(
				oauthError instanceof InvalidClientError
					? 401
					: oauthError instanceof ServerError
						? 500
						: 400,
			)
			.json(oauthError.toResponseObject());
	}
};

// Built once and mounted under both the legacy `/mcp-oauth/*` paths (existing
// DCR clients hold them in their stored discovery metadata) and the neutral
// `/oauth/*` paths that future, non-MCP protected resources will advertise.
const registerRouter = clientRegistrationHandler({
	clientsStore: oauthServerService.clientsStore,
	rateLimit: false,
}) as Router;
const authorizeRouter = authorizationHandler({
	provider: oauthServerService,
	rateLimit: false,
}) as Router;
const tokenRouter = tokenHandler({ provider: oauthServerService, rateLimit: false }) as Router;
const revokeRouter = revocationHandler({
	provider: oauthServerService,
	rateLimit: false,
}) as Router;

const sharedEndpointRouters = (basePath: '/mcp-oauth' | '/oauth'): StaticRouterMetadata[] => [
	{
		path: `${basePath}/register`,
		router: registerRouter,
		skipAuth: true,
		middlewares: [trackRegisterStep, oauthClientLimitGuard],
		ipRateLimit: createIpRateLimit(
			oauthServerConfig.rateLimitRegister,
			5 * Time.minutes.toMilliseconds,
		),
	},
	{
		path: `${basePath}/authorize`,
		router: authorizeRouter,
		skipAuth: true,
		middlewares: [authorizationRequestValidator, rfc9207IssuerParam],
		ipRateLimit: createIpRateLimit(
			oauthServerConfig.rateLimitAuthorize,
			5 * Time.minutes.toMilliseconds,
		),
	},
	{
		path: `${basePath}/token`,
		router: tokenRouter,
		skipAuth: true,
		// The limiter is first, so that a refused login counts.
		middlewares: [...tokenRateLimit, logTokenFailures, clientCredentialsGrant],
	},
	{
		path: `${basePath}/revoke`,
		router: revokeRouter,
		skipAuth: true,
		ipRateLimit: createIpRateLimit(
			oauthServerConfig.rateLimitRevoke,
			5 * Time.minutes.toMilliseconds,
		),
	},
];

const discoverableResource = async (resource?: ProtectedResource) =>
	resource && ((await resource.isAvailable?.()) ?? true) ? resource : undefined;

const wellKnownIpRateLimit = createIpRateLimit(
	oauthServerConfig.rateLimitWellKnown,
	5 * Time.minutes.toMilliseconds,
);

@RootLevelController('/')
export class OAuthController {
	constructor(
		private readonly urlService: UrlService,
		private readonly resourceRegistry: ProtectedResourceRegistry,
		private readonly localServer: OAuthServerLocalAuthorizationServer,
		private readonly authenticationService: AuthenticationService,
	) {}

	// Add CORS headers for OAuth discovery endpoints
	private setCorsHeaders(res: Response) {
		// Allow requests from any origin for OAuth discovery
		res.header('Access-Control-Allow-Origin', '*');
		res.header('Access-Control-Allow-Methods', 'GET, OPTIONS');
		res.header('Access-Control-Allow-Headers', 'Content-Type');
	}

	static routers: StaticRouterMetadata[] = [
		...sharedEndpointRouters('/mcp-oauth'),
		...sharedEndpointRouters('/oauth'),
	];

	@Options('/.well-known/oauth-authorization-server', {
		skipAuth: true,
		usesTemplates: true,
		ipRateLimit: wellKnownIpRateLimit,
	})
	metadataOptions(_req: Request, res: Response) {
		this.setCorsHeaders(res);
		res.status(204).end();
	}

	/** RFC 8414 authorization-server metadata, built by the local authorization server. */
	@Get('/.well-known/oauth-authorization-server', {
		skipAuth: true,
		usesTemplates: true,
		ipRateLimit: wellKnownIpRateLimit,
	})
	async metadata(_req: Request, res: Response) {
		this.setCorsHeaders(res);
		res.json(await this.localServer.getMetadata());
	}

	@Options('/.well-known/oauth-authorization-server/*issuerPath', {
		skipAuth: true,
		usesTemplates: true,
		ipRateLimit: wellKnownIpRateLimit,
	})
	pathInsertedMetadataOptions(_req: Request, res: Response) {
		this.setCorsHeaders(res);
		res.status(204).end();
	}

	/**
	 * RFC 8414 path-inserted probes target issuers with a path component; this
	 * instance's issuer is the bare origin, so answer with a machine-readable
	 * 404 rather than letting the probe fall through to Express's HTML 404.
	 */
	@Get('/.well-known/oauth-authorization-server/*issuerPath', {
		skipAuth: true,
		usesTemplates: true,
		ipRateLimit: wellKnownIpRateLimit,
	})
	pathInsertedMetadata(_req: Request, res: Response) {
		this.setCorsHeaders(res);
		res.status(404).json({ message: 'Unknown authorization server' });
	}

	@Options('/.well-known/oauth-protected-resource/*resourcePath', {
		skipAuth: true,
		usesTemplates: true,
		ipRateLimit: wellKnownIpRateLimit,
	})
	protectedResourceMetadataOptions(_req: Request, res: Response) {
		this.setCorsHeaders(res);
		res.status(204).end();
	}

	/**
	 * RFC 9728 protected-resource metadata, resolved dynamically through the
	 * registry so any registered resource path is served by one route — the
	 * static instance MCP resource today, per-workflow resources later.
	 */
	@Get('/.well-known/oauth-protected-resource/*resourcePath', {
		skipAuth: true,
		usesTemplates: true,
		ipRateLimit: wellKnownIpRateLimit,
	})
	async protectedResourceMetadata(req: Request, res: Response) {
		this.setCorsHeaders(res);

		const resourcePath =
			'/' +
			(Array.isArray(req.params.resourcePath)
				? req.params.resourcePath.join('/')
				: req.params.resourcePath); // Wildcard params are captured as arrays

		// The wildcard param drops the query, which some resources use as a selector
		// (e.g. a webhook trigger's `?method=`), so forward it for the registry to route.
		const queryStart = req.originalUrl?.indexOf('?') ?? -1;
		const search = queryStart === -1 ? '' : req.originalUrl.slice(queryStart);

		const resource = await discoverableResource(
			await this.resourceRegistry.getByResourcePath(resourcePath + search),
		);
		if (!resource) {
			res.status(404).json({ message: 'Unknown protected resource' });
			return;
		}

		res.json(await this.buildProtectedResourceMetadata(resource));
	}

	@Options('/.well-known/oauth-protected-resource', {
		skipAuth: true,
		usesTemplates: true,
		ipRateLimit: wellKnownIpRateLimit,
	})
	defaultProtectedResourceMetadataOptions(_req: Request, res: Response) {
		this.setCorsHeaders(res);
		res.status(204).end();
	}

	/**
	 * RFC 9728 protected-resource metadata for the bare `/.well-known/
	 * oauth-protected-resource` path (no resource-path suffix).
	 *
	 * Per RFC 9728 §3.1, a resource server whose resource identifier has no
	 * path component publishes its metadata at this exact well-known URI.
	 * We also serve it as a courtesy for clients that probe the origin-level
	 * document before (or instead of) the resource-scoped one advertised via
	 * `WWW-Authenticate: resource_metadata=...` — without this route, such a
	 * probe previously fell through to the SPA's catch-all handler, which
	 * answered with `200 text/html` instead of a clean `404`, breaking OAuth
	 * discovery for clients that don't special-case a non-JSON `200`.
	 *
	 * Resolves to this instance's default protected resource (today, always
	 * the single instance-wide MCP resource); returns 404 when no default is
	 * registered, or when the registered one is currently unavailable, so the
	 * caller can fall back to the resource-scoped URL.
	 */
	@Get('/.well-known/oauth-protected-resource', {
		skipAuth: true,
		usesTemplates: true,
		ipRateLimit: wellKnownIpRateLimit,
	})
	async defaultProtectedResourceMetadata(_req: Request, res: Response) {
		this.setCorsHeaders(res);

		const resource = await discoverableResource(this.resourceRegistry.getDefaultResource());
		if (!resource) {
			res.status(404).json({ message: 'Unknown protected resource' });
			return;
		}

		res.json(await this.buildProtectedResourceMetadata(resource));
	}

	private async buildProtectedResourceMetadata(
		resource: ProtectedResource,
	): Promise<Record<string, unknown>> {
		// A trigger narrows the surface to the source its node selected, so it advertises that
		// source's issuer only. Resources outside the pipeline keep this instance.
		const acceptedSourceIds = resource.getAcceptedSourceIds?.();
		const authorizationServers =
			PIPELINE_SURFACES.has(resource.surface) || acceptedSourceIds !== undefined
				? (
						await this.authenticationService.advertise({
							surface: resource.surface,
							resource: {
								url: resource.getResourceUrl(),
								acceptedAudiences: resource.getAudiences(),
							},
							...(acceptedSourceIds !== undefined && { acceptedSourceIds }),
						})
					).authorizationServers
				: [this.urlService.getInstanceBaseUrl()];

		const metadata: Record<string, unknown> = {
			resource: resource.getResourceUrl(),
			bearer_methods_supported: ['header'],
			authorization_servers: authorizationServers,
		};

		const advertisedScopes = await advertisedScopesOf(resource);
		if (advertisedScopes.length > 0) {
			metadata.scopes_supported = advertisedScopes;
		}

		return metadata;
	}
}
