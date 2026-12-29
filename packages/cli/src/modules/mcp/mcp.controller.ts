import { Logger } from '@n8n/backend-common';
import {
	clientDeclarationOf,
	McpObservability,
	responseOutcome,
	rpcCodeOf,
	type RpcSignals,
} from '@n8n/backend-services/observability';
import { AuthenticatedRequest } from '@n8n/db';
import { createIpRateLimit, Get, Head, Post, RootLevelController } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { lazyImport } from '@n8n/utils/lazy-import';
import type { Request, Response } from 'express';
import { ErrorReporter } from 'n8n-core';

import { McpConnectionTelemetry } from './mcp-connection-telemetry.service';
import { McpProtectedResource } from './mcp-protected-resource';
import {
	isUnknownToolError,
	requestTraceOf,
	tracedClientName,
	traceMcpRequest,
} from './mcp-request-trace';
import { McpServerMiddlewareService } from './mcp-server-middleware.service';
import { McpConfig } from './mcp.config';
import {
	INTERNAL_SERVER_ERROR_MESSAGE,
	HANDSHAKE_FAILED_ERROR_MESSAGE,
	MISSING_PROTOCOL_VERSION_ERROR_MESSAGE,
	MCP_EMPTY_PREFERENCES_NOTE_FLAG,
	MCP_MINIFIED_INSTRUCTIONS_FLAG,
} from './mcp.constants';
import { McpService, type McpFeatureFlags } from './mcp.service';
import { isJSONRPCRequest } from './mcp.typeguards';
import type { McpAuthContext, McpAuthenticatedRequest } from './mcp.types';
import {
	getClientInfo,
	getProtocolVersion,
	getRequestCategory,
	isConnectionHandshake,
} from './mcp.utils';

export type FlushableResponse = Response & { flush: () => void };

const getAuthMiddleware = () => Container.get(McpServerMiddlewareService).getAuthMiddleware();
const getEnabledMiddleware = () => Container.get(McpServerMiddlewareService).getEnabledMiddleware();

const mcpConfig = Container.get(McpConfig);

@RootLevelController('/mcp-server')
export class McpController {
	constructor(
		private readonly errorReporter: ErrorReporter,
		private readonly mcpService: McpService,
		private readonly telemetry: McpConnectionTelemetry,
		private readonly logger: Logger,
		private readonly mcpProtectedResource: McpProtectedResource,
		private readonly observability: McpObservability,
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
		middlewares: [traceMcpRequest, getEnabledMiddleware()],
		skipAuth: true,
		usesTemplates: true,
	})
	async discoverAuthSchemeHead(req: Request, res: Response) {
		requestTraceOf(req)?.setOutcome('no_credential');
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
		middlewares: [traceMcpRequest, getEnabledMiddleware(), getAuthMiddleware()],
		skipAuth: true,
		usesTemplates: true,
	})
	async handleGet(req: AuthenticatedRequest, res: Response) {
		requestTraceOf(req)?.setOutcome('bad_request');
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
		middlewares: [traceMcpRequest, getEnabledMiddleware(), getAuthMiddleware()],
		skipAuth: true,
		usesTemplates: true,
	})
	async build(req: AuthenticatedRequest, res: FlushableResponse) {
		const answer = async () => await this.answer(req, res);
		// The outcome is known only after the answer, and the response can close before that.
		await (requestTraceOf(req)?.holdOpen(answer) ?? answer());
	}

	private async answer(req: AuthenticatedRequest, res: FlushableResponse) {
		// Set CORS headers for all responses
		this.setCorsHeaders(res);

		const body = req.body;
		this.logger.debug('MCP Request', { body });
		// The 2026-07-28 revision drops `initialize`; a modern client's first
		// request is `server/discover`, so both mark the connection handshake for
		// telemetry. Legacy clients on the stateless fallback still send
		// `initialize`.
		const category = getRequestCategory(req);
		const isHandshake = isConnectionHandshake(category);
		const isToolCallRequest = isJSONRPCRequest(body) ? body.method === 'tools/call' : false;
		const clientInfo = getClientInfo(req);

		const featureFlags = await this.mcpService.resolveFeatureFlags(req.user);

		const mcpReq = req as McpAuthenticatedRequest;
		const telemetryPayload = {
			request_category: category,
			user_id: req.user.id,
			user_kind: req.user.kind,
			client_name: clientInfo?.name,
			client_version: clientInfo?.version,
			protocol_version: getProtocolVersion(req),
			auth_type: mcpReq.mcpCaller?.authType,
			[`$feature/${MCP_EMPTY_PREFERENCES_NOTE_FLAG}`]: featureFlags.preferencesNoteVariant,
			[`$feature/${MCP_MINIFIED_INSTRUCTIONS_FLAG}`]: featureFlags.minifiedInstructionsVariant,
		} as const;

		// In stateless mode, create a new instance of transport and server for each request
		// to ensure complete isolation. A single instance would cause request ID collisions
		// when multiple clients connect concurrently.
		try {
			const { servedHandshake, reportedError, registeredClientName } =
				await this.handleTransportRequest(req, res, featureFlags, category);
			if (isHandshake) {
				// JSON-RPC errors can arrive with HTTP 200. Check the SDK result as well.
				const unservableDiscover = category === 'discover' && !telemetryPayload.protocol_version;
				const failed = res.statusCode !== 200 || !servedHandshake || unservableDiscover;
				// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
				if (res.statusCode < 400 && !unservableDiscover && !reportedError)
					this.mcpService.recordDiscoveryConnection(
						req.user.id,
						clientInfo?.name,
						mcpReq.mcpCaller,
					);
				// EOF Experiment cleanup
				if (!failed && registeredClientName !== undefined) {
					this.observability.recordClientInitialized({
						...clientDeclarationOf(body),
						serverType: 'instance',
						clientName: registeredClientName,
					});
				}
				this.telemetry.trackConnection(
					{
						...telemetryPayload,
						mcp_connection_status: failed ? 'error' : 'success',
						...(failed && {
							error: unservableDiscover
								? MISSING_PROTOCOL_VERSION_ERROR_MESSAGE
								: HANDSHAKE_FAILED_ERROR_MESSAGE,
							http_status: res.statusCode,
						}),
					},
					mcpReq.mcpTokenId,
				);
			} else if (isToolCallRequest) {
				this.logger.debug('MCP Tool Call request', body);
			}
		} catch (error) {
			this.errorReporter.error(error);
			if (isHandshake) {
				this.telemetry.trackConnection({
					...telemetryPayload,
					mcp_connection_status: 'error',
					error: INTERNAL_SERVER_ERROR_MESSAGE,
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

	private async handleTransportRequest(
		req: AuthenticatedRequest,
		res: FlushableResponse,
		featureFlags: McpFeatureFlags,
		category: ReturnType<typeof getRequestCategory>,
	): Promise<{
		servedHandshake: boolean;
		reportedError: boolean;
		/** Absent when nothing records the request. */
		registeredClientName?: string;
	}> {
		const { createMcpHandler, isInitializeRequest, isJSONRPCErrorResponse } = await lazyImport<
			typeof import('@modelcontextprotocol/server')
		>(async () => await import('@modelcontextprotocol/server'));
		const { toNodeHandler } = await lazyImport<typeof import('@modelcontextprotocol/node')>(
			async () => await import('@modelcontextprotocol/node'),
		);
		const mcpReq = req as McpAuthenticatedRequest;
		const auth: McpAuthContext = {
			caller: mcpReq.mcpCaller,
			grantedScopes: mcpReq.mcpScopes,
		};

		const requestTrace = requestTraceOf(req);
		const tracing = requestTrace && {
			requestTrace,
			clientName: await tracedClientName(auth.caller),
		};
		// A JSON-RPC error goes back in a 200 response, so the transport reports it here.
		const rpc: RpcSignals = { unknownTool: false };

		let reportedError = false;
		let era: 'legacy' | 'modern' | undefined;

		// The handler builds a fresh server per request (complete isolation, no
		// request-ID collisions across concurrent clients) and serves both the
		// 2026-07-28 protocol and, via the stateless legacy fallback, 2025-era
		// clients on this same endpoint.
		const handler = createMcpHandler(
			async (context) => {
				era = context.era;
				const server = await this.mcpService.getServer(
					req.user,
					featureFlags,
					getClientInfo(req),
					auth,
					req.ctx ?? {},
					tracing,
				);
				if (requestTrace) {
					const connect = server.connect.bind(server);
					server.connect = async (transport) => {
						const send = transport.send.bind(transport);
						transport.send = async (message, options) => {
							if (isJSONRPCErrorResponse(message)) {
								rpc.errorCode ??= message.error.code;
								rpc.unknownTool ||= isUnknownToolError(req.body, message.error.message);
							}
							await send(message, options);
						};
						await connect(transport);
					};
				}
				return server;
			},
			{
				legacy: 'stateless',
				onerror: (error) => {
					reportedError = true;
					this.errorReporter.error(error);
				},
			},
		);
		await toNodeHandler(handler)(req, res, req.body);
		requestTrace?.setOutcome(responseOutcome(res.statusCode, rpc), rpcCodeOf(rpc.errorCode));

		// A legacy handler cannot serve discovery. It can also reject an invalid
		// initialize inside an SSE response without calling onerror.
		const servedHandshake =
			category === 'initialize'
				? era === 'legacy' && isInitializeRequest(req.body)
				: category === 'discover' && era === 'modern';
		return {
			servedHandshake: !reportedError && servedHandshake,
			reportedError,
			registeredClientName: tracing?.clientName,
		};
	}
}
