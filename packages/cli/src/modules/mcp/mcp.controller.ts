import { Logger } from '@n8n/backend-common';
import { EventService, TelemetryProxy } from '@n8n/backend-services';
import { AuthenticatedRequest } from '@n8n/db';
import { createIpRateLimit, Get, Head, Post, RootLevelController } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { SYSTEM_TRUSTED_SOURCE_ID } from '@n8n/inbound-auth';
import { lazyImport } from '@n8n/utils/lazy-import';
import type { Request, Response } from 'express';
import { ErrorReporter } from 'n8n-core';

import { OAuthClientRepository } from '@/modules/oauth-server/database/repositories/oauth-client.repository';
import { AiGatewayService } from '@/services/ai-gateway.service';

import { McpProtectedResource } from './mcp-protected-resource';
import { canClientHoldGatewayToken } from './mcp-gateway-token';
import { canIssueGatewayToken } from './mcp-scopes';
import { McpServerMiddlewareService } from './mcp-server-middleware.service';
import { McpConfig } from './mcp.config';
import {
	USER_CONNECTED_TO_MCP_EVENT,
	INTERNAL_SERVER_ERROR_MESSAGE,
	MCP_DISCOVER_METHOD,
	HANDSHAKE_FAILED_ERROR_MESSAGE,
	MISSING_PROTOCOL_VERSION_ERROR_MESSAGE,
	MCP_EMPTY_PREFERENCES_NOTE_FLAG,
} from './mcp.constants';
import { McpService, type McpFeatureFlags } from './mcp.service';
import { McpSettingsService } from './mcp.settings.service';
import { isJSONRPCRequest } from './mcp.typeguards';
import type {
	McpAuthContext,
	McpAuthenticatedRequest,
	UserConnectedToMCPEventPayload,
} from './mcp.types';
import { getClientInfo, getProtocolVersion, isConnectionHandshake } from './mcp.utils';

export type FlushableResponse = Response & { flush: () => void };

const getAuthMiddleware = () => Container.get(McpServerMiddlewareService).getAuthMiddleware();
const getEnabledMiddleware = () => Container.get(McpServerMiddlewareService).getEnabledMiddleware();

const mcpConfig = Container.get(McpConfig);

@RootLevelController('/mcp-server')
export class McpController {
	constructor(
		private readonly errorReporter: ErrorReporter,
		private readonly mcpService: McpService,
		private readonly telemetry: TelemetryProxy,
		private readonly logger: Logger,
		private readonly mcpProtectedResource: McpProtectedResource,
		private readonly aiGatewayService: AiGatewayService,
		private readonly oauthClientRepository: OAuthClientRepository,
		private readonly mcpSettingsService: McpSettingsService,
		private readonly eventService: EventService,
	) {}

	// Add CORS headers helper
	private setCorsHeaders(res: Response) {
		// Allow requests from Claude AI playground and other MCP clients
		res.header('Access-Control-Allow-Origin', '*');
		res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
		// MCP-Protocol-Version, Mcp-Method and Mcp-Name are the 2026-07-28 routing
		// headers. Without listing them here a browser-based client can't send
		// them, so the server would reject its requests with a header mismatch.
		res.header(
			'Access-Control-Allow-Headers',
			'Content-Type, Authorization, X-Requested-With, MCP-Protocol-Version, Mcp-Method, Mcp-Name',
		);
		res.header('Access-Control-Allow-Credentials', 'true');
		res.header('Access-Control-Max-Age', '86400'); // 24 hours
	}

	// // Handle OPTIONS preflight requests
	// @Option('/http', {
	// 	skipAuth: true,
	// })
	// async handlePreflight(req: AuthenticatedRequest, res: Response) {
	// 	this.setCorsHeaders(res);
	// 	res.status(204).send();
	// }

	/**
	 * HEAD endpoint for authentication scheme discovery
	 * Per RFC 6750 Section 3, returns 401 with WWW-Authenticate header
	 * This allows MCP clients to probe the endpoint and discover Bearer token authentication
	 */
	@Head('/http', {
		middlewares: [getEnabledMiddleware()],
		skipAuth: true,
		usesTemplates: true,
	})
	async discoverAuthSchemeHead(_req: Request, res: Response) {
		this.setCorsHeaders(res);
		const prmUrl = this.mcpProtectedResource.getProtectedResourceMetadataUrl();
		res.header('WWW-Authenticate', `Bearer realm="n8n MCP Server", resource_metadata="${prmUrl}"`);
		res.status(401).end();
	}

	/**
	 * GET endpoint (MCP Streamable HTTP spec). The server runs in stateless mode
	 * (a fresh transport per request), so it can never deliver server-initiated
	 * messages on a GET listen stream: routing the request into the transport
	 * leaves the SSE stream open and silent forever, stalling clients during
	 * connection setup. The spec requires servers that don't offer the stream
	 * to respond with 405.
	 */
	@Get('/http', {
		ipRateLimit: createIpRateLimit(mcpConfig.rateLimitServer),
		middlewares: [getEnabledMiddleware(), getAuthMiddleware()],
		skipAuth: true,
		usesTemplates: true,
	})
	async handleGet(_req: AuthenticatedRequest, res: Response) {
		this.setCorsHeaders(res);

		res.header('Allow', 'POST');
		res.status(405).json({
			jsonrpc: '2.0',
			error: {
				code: -32000,
				message: 'Method not allowed.',
			},
			id: null,
		});
	}

	@Post('/http', {
		ipRateLimit: createIpRateLimit(mcpConfig.rateLimitServer),
		middlewares: [getEnabledMiddleware(), getAuthMiddleware()],
		skipAuth: true,
		usesTemplates: true,
	})
	async build(req: AuthenticatedRequest, res: FlushableResponse) {
		// Set CORS headers for all responses
		this.setCorsHeaders(res);

		const body = req.body;
		this.logger.debug('MCP Request', { body });
		// The 2026-07-28 revision drops `initialize`; a modern client's first
		// request is `server/discover`, so both mark the connection handshake for
		// telemetry. Legacy clients on the stateless fallback still send
		// `initialize`.
		const isDiscoverHandshake = isJSONRPCRequest(body) && body.method === MCP_DISCOVER_METHOD;
		const isHandshake = isConnectionHandshake(body);
		const isToolCallRequest = isJSONRPCRequest(body) ? body.method === 'tools/call' : false;
		const clientInfo = getClientInfo(req);

		const featureFlags = await this.mcpService.resolveFeatureFlags(req.user);

		const telemetryPayload: Partial<UserConnectedToMCPEventPayload> = {
			user_id: req.user.id,
			client_name: clientInfo?.name,
			client_version: clientInfo?.version,
			protocol_version: getProtocolVersion(req),
			auth_type: (req as McpAuthenticatedRequest).mcpCaller?.authType,
			[`$feature/${MCP_EMPTY_PREFERENCES_NOTE_FLAG}`]: featureFlags.preferencesNoteVariant,
		};

		// In stateless mode, create a new instance of transport and server for each request
		// to ensure complete isolation. A single instance would cause request ID collisions
		// when multiple clients connect concurrently.
		try {
			const transportError = await this.handleTransportRequest(req, res, featureFlags, req.body);
			if (isHandshake) {
				// The SDK answers a failed handshake with an error response instead of
				// throwing, so a resolved call says nothing about the outcome: the
				// status it wrote is what tells us whether the client connected.
				//
				// One failure does not reach the status. `server/discover` exists only
				// on the modern leg, and a request that declares no protocol version
				// in its `_meta` envelope classifies as legacy, where the method is
				// unknown. That answer is a JSON-RPC method-not-found inside a 200, so
				// a client that adopted the 2026 method name without the envelope would
				// otherwise count as connected.
				const unservableDiscover = isDiscoverHandshake && !telemetryPayload.protocol_version;
				const failed = res.statusCode >= 400 || unservableDiscover;
				// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
				if (!failed && !transportError)
					this.mcpService.recordDiscoveryConnection(
						req.user.id,
						clientInfo?.name,
						(req as McpAuthenticatedRequest).mcpCaller,
					);
				// EOF Experiment cleanup
				this.trackConnectionEvent({
					...telemetryPayload,
					mcp_connection_status: failed ? 'error' : 'success',
					...(failed && {
						error: unservableDiscover
							? MISSING_PROTOCOL_VERSION_ERROR_MESSAGE
							: (transportError ?? HANDSHAKE_FAILED_ERROR_MESSAGE),
						http_status: res.statusCode,
					}),
				});
			} else if (isToolCallRequest) {
				this.logger.debug('MCP Tool Call request', body);
			}
		} catch (error) {
			this.errorReporter.error(error);
			if (isHandshake) {
				this.trackConnectionEvent({
					...telemetryPayload,
					mcp_connection_status: 'error',
					error: error instanceof Error ? error.message : String(error),
					// A throw this far out means the handler never answered, so the
					// response below is the 500 unless something already replied.
					http_status: res.headersSent ? res.statusCode : 500,
				});
			}
			// Return JSON-RPC error response
			if (!res.headersSent) {
				res.status(500).json({
					jsonrpc: '2.0',
					error: {
						code: -32603,
						message: INTERNAL_SERVER_ERROR_MESSAGE,
					},
					id: null,
				});
			}
		}
	}

	/**
	 * Gives the server of an MCP client, such as Nod, a short-lived token to call the AI
	 * Gateway directly, billed to the signed-in user's Gateway credits.
	 *
	 * This is a plain endpoint and not an MCP tool on purpose: a tool result goes into a
	 * model's context, and a model can be told to leak it. An OAuth grant needs the
	 * `aiGateway:token` scope, which the consent screen offers only when the client asks for it.
	 * An MCP API key is refused. The client's redirect URIs must all be on the user's own computer or
	 * on an allowlisted origin. The route sends no CORS headers, so a web page cannot read the token.
	 */
	@Post('/gateway-token', {
		ipRateLimit: createIpRateLimit(mcpConfig.rateLimitServer),
		middlewares: [getEnabledMiddleware(), getAuthMiddleware()],
		skipAuth: true,
		usesTemplates: true,
	})
	async issueGatewayToken(req: AuthenticatedRequest, res: Response) {
		res.header('Cache-Control', 'no-store');
		const { mcpScopes, mcpCaller } = req as McpAuthenticatedRequest;

		// First, so a client learns that Gateway credits are off instead of a missing scope.
		if (!this.aiGatewayService.isEnabled()) {
			res.json({ available: false });
			return;
		}

		// Checked on every call, so an admin who changes the setting stops existing grants. Checked
		// before the scope: a user who may not use Gateway credits is never offered the scope, and
		// must learn why.
		if (!(await this.mcpSettingsService.canUseGatewayCredits(req.user))) {
			res.status(403).json({
				message:
					'Your n8n admin does not allow you to use Gateway credits in apps outside n8n. Ask an owner or admin to allow it in Settings, Instance-level MCP.',
			});
			return;
		}

		if (!canIssueGatewayToken(mcpScopes)) {
			res.header('WWW-Authenticate', 'Bearer error="insufficient_scope", scope="aiGateway:token"');
			res
				.status(403)
				.json({ message: 'An OAuth connection that grants the aiGateway:token scope is required' });
			return;
		}

		// Only a grant that n8n issued passed its consent screen and redirect URI checks. A token
		// from another trusted issuer can carry a client ID that matches a local client.
		const issuedByN8n = req.ctx?.security?.subjectClaim?.sourceId === SYSTEM_TRUSTED_SOURCE_ID;
		// Checked on every call, not only at consent, so removing a URI stops existing grants.
		const client =
			issuedByN8n && mcpCaller?.clientId
				? await this.oauthClientRepository.findById(mcpCaller.clientId, {})
				: null;
		if (
			!client ||
			!canClientHoldGatewayToken(
				client.redirectUris,
				await this.mcpProtectedResource.gatewayCreditsRedirectAllowlist(),
			)
		) {
			res.status(403).json({ message: 'This app is not allowed to use Gateway credits' });
			return;
		}

		try {
			const access = await this.aiGatewayService.issueExternalClientToken(req.user.id, {
				dailySpendLimitUsd: await this.mcpSettingsService.getGatewayCreditsDailyLimitUsd(),
			});
			this.logger.info('Issued a Gateway credits token to an external client', {
				userId: req.user.id,
				authType: mcpCaller?.authType,
				clientId: client.id,
			});
			this.eventService.emit('mcp-gateway-token-issued', {
				userId: req.user.id,
				clientId: client.id,
				clientName: client.name,
				dailySpendLimitUsd: access.dailySpendLimitUsd,
			});
			res.json({ available: true, ...access });
		} catch (error) {
			this.errorReporter.error(error);
			res.status(502).json({ message: 'Could not get a token from Gateway credits' });
		}
	}

	/**
	 * Routes the request into the MCP handler and returns the first error the
	 * handler reported, if any. The handler swallows failures by design (it
	 * answers with an error response rather than throwing), so the caller needs
	 * both this message and the response status to judge the outcome.
	 */
	private async handleTransportRequest(
		req: AuthenticatedRequest,
		res: FlushableResponse,
		featureFlags: McpFeatureFlags,
		body: unknown,
	): Promise<string | undefined> {
		const { createMcpHandler } = await lazyImport<typeof import('@modelcontextprotocol/server')>(
			async () => await import('@modelcontextprotocol/server'),
		);
		const { toNodeHandler } = await lazyImport<typeof import('@modelcontextprotocol/node')>(
			async () => await import('@modelcontextprotocol/node'),
		);
		const mcpReq = req as McpAuthenticatedRequest;
		const auth: McpAuthContext = {
			caller: mcpReq.mcpCaller,
			grantedScopes: mcpReq.mcpScopes,
		};

		let reportedError: string | undefined;

		// The handler builds a fresh server per request (complete isolation, no
		// request-ID collisions across concurrent clients) and serves both the
		// 2026-07-28 protocol and, via the stateless legacy fallback, 2025-era
		// clients on this same endpoint.
		const handler = createMcpHandler(
			async () =>
				await this.mcpService.getServer(
					req.user,
					featureFlags,
					getClientInfo(req),
					auth,
					req.ctx ?? {},
				),
			{
				legacy: 'stateless',
				onerror: (error) => {
					reportedError ??= error.message;
					this.errorReporter.error(error);
				},
			},
		);
		await toNodeHandler(handler)(req, res, body);

		return reportedError;
	}

	private trackConnectionEvent(payload: UserConnectedToMCPEventPayload) {
		this.telemetry.track(USER_CONNECTED_TO_MCP_EVENT, payload);
	}
}
