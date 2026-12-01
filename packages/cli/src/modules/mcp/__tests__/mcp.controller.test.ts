import { Logger } from '@n8n/backend-common';
import { EventService, TelemetryProxy } from '@n8n/backend-services';
import { ApiKeyRepository, type AuthenticatedRequest, type OperationContext } from '@n8n/db';
import type { SecurityContext } from '@n8n/permissions';
import { ControllerRegistryMetadata, type Controller } from '@n8n/decorators';
import { SYSTEM_TRUSTED_SOURCE_ID } from '@n8n/inbound-auth';
import { Container } from '@n8n/di';
import type { Request } from 'express';
import { ErrorReporter } from 'n8n-core';
import type { Mock } from 'vitest';
import { mock, mockDeep } from 'vitest-mock-extended';

import type { OAuthClient } from '@/modules/oauth-server/database/entities/oauth-client.entity';
import { OAuthClientRepository } from '@/modules/oauth-server/database/repositories/oauth-client.repository';
import { AiGatewayService } from '@/services/ai-gateway.service';

import { McpProtectedResource } from '../mcp-protected-resource';
import { McpServerMiddlewareService } from '../mcp-server-middleware.service';

const mockAuthMiddleware = vi.fn().mockImplementation(async function (_req, _res, next) {
	next();
});
const mockEnabledMiddleware = vi.fn().mockImplementation(async function (_req, _res, next) {
	next();
});
const mcpServerMiddlewareService = mockDeep<McpServerMiddlewareService>();
mcpServerMiddlewareService.getAuthMiddleware.mockReturnValue(mockAuthMiddleware);
mcpServerMiddlewareService.getEnabledMiddleware.mockReturnValue(mockEnabledMiddleware);

// The controller's route decorator resolves McpServerMiddlewareService via DI at
// module-evaluation time, so it must be registered before the controller module
// loads. ES import hoisting would run a static `import` of the controller before
// this set, so the controller is imported dynamically in `beforeEach` instead.
Container.set(McpServerMiddlewareService, mcpServerMiddlewareService);

import { McpConfig } from '../mcp.config';
import {
	MCP_CLIENT_INFO_META_KEY,
	MCP_DISCOVER_METHOD,
	MCP_PROTOCOL_VERSION_META_KEY,
} from '../mcp.constants';
import type { McpController as McpControllerType, FlushableResponse } from '../mcp.controller';
import { McpService } from '../mcp.service';
import { McpSettingsService } from '../mcp.settings.service';
import type { McpCallerAuth } from '@n8n/backend-services/auth';

const mockHandleRequest = vi.fn().mockResolvedValue(undefined);

type MockMcpHandler = { factory: () => Promise<unknown>; onerror?: (error: Error) => void };

// The controller wires createMcpHandler (per-request server factory) through
// toNodeHandler. The mocks run the factory when the node handler is invoked,
// mirroring the real flow: getServer is only called for requests that reach
// the transport, and a failure there is reported through `onerror` and answered
// with an error status rather than rethrown — the SDK's handler never throws at
// the caller, which is why the controller judges the outcome by status code.
vi.mock('@modelcontextprotocol/server', () => ({
	createMcpHandler: vi.fn(
		(factory: () => Promise<unknown>, options?: { onerror?: (error: Error) => void }) => ({
			factory,
			onerror: options?.onerror,
		}),
	),
}));
vi.mock('@modelcontextprotocol/node', () => ({
	toNodeHandler: vi.fn(
		(handler: MockMcpHandler) => async (req: unknown, res: unknown, body?: unknown) => {
			try {
				await handler.factory();
			} catch (error) {
				handler.onerror?.(error as Error);
				(res as FlushableResponse).statusCode = 500;
				return;
			}
			await mockHandleRequest(req, res, body);
		},
	),
}));

type AuthenticatedMcpRequest = AuthenticatedRequest & {
	mcpCaller?: McpCallerAuth;
	mcpScopes?: string[];
};

const createReq = (overrides: Partial<AuthenticatedMcpRequest> = {}): AuthenticatedMcpRequest =>
	({ user: { id: 'user-1' }, body: {}, ...overrides }) as unknown as AuthenticatedMcpRequest;

const createRes = (): FlushableResponse => {
	const res = mock<FlushableResponse>();
	res.status.mockReturnThis();
	res.json.mockReturnThis();
	// Express defaults to 200 until something writes a status; the connection
	// event reads this to tell a served handshake from a rejected one.
	res.statusCode = 200;
	return res;
};

describe('McpController', () => {
	let McpController: typeof McpControllerType;
	let controller: McpControllerType;
	const logger = mock<Logger>();
	const errorReporter = mock<ErrorReporter>();
	const telemetry = { track: vi.fn() } as unknown as TelemetryProxy;
	const mcpService = {
		getServer: vi.fn(),
		resolveFeatureFlags: vi.fn(),
		// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
		recordDiscoveryConnection: vi.fn().mockResolvedValue(undefined),
		// EOF Experiment cleanup
	} as unknown as McpService;
	const mcpSettingsService = {
		getEnabled: vi.fn(),
		canUseGatewayCredits: vi.fn(),
		getGatewayCreditsDailyLimitUsd: vi.fn(),
	} as unknown as McpSettingsService;
	const eventService = mock<EventService>();
	const mcpProtectedResource = {
		gatewayCreditsRedirectAllowlist: async () =>
			Container.get(McpConfig).gatewayCreditsAllowedRedirectUris,
		getProtectedResourceMetadataUrl: vi
			.fn()
			.mockReturnValue(
				'https://n8n.example.com/.well-known/oauth-protected-resource/mcp-server/http',
			),
	} as unknown as McpProtectedResource;
	const aiGatewayService = mock<AiGatewayService>();
	const oauthClientRepository = mock<OAuthClientRepository>();

	beforeEach(async () => {
		vi.clearAllMocks();

		// Default mock — the controller resolves the MCP feature flags for
		// every request, so tests that don't care about them still need a sane
		// default. Individual tests override this with `mockResolvedValue`
		// when a flag matters.
		(mcpService.resolveFeatureFlags as Mock).mockResolvedValue({});

		Container.set(Logger, logger);
		Container.set(ErrorReporter, errorReporter);
		Container.set(TelemetryProxy, telemetry);
		Container.set(McpService, mcpService);
		Container.set(McpSettingsService, mcpSettingsService);
		Container.set(McpProtectedResource, mcpProtectedResource);
		Container.set(AiGatewayService, aiGatewayService);
		Container.set(OAuthClientRepository, oauthClientRepository);
		Container.set(EventService, eventService);
		// Real repositories can't be auto-constructed by DI without a DataSource.
		Container.set(ApiKeyRepository, mock<ApiKeyRepository>());

		// Imported here (not statically) so the Container.set above runs first.
		({ McpController } = await import('../mcp.controller.js'));
		controller = Container.get(McpController);
	});

	test('advertises the MCP routing headers in the CORS allow-list', async () => {
		(mcpSettingsService.getEnabled as Mock).mockResolvedValue(true);
		(mcpService.getServer as unknown as Mock).mockReturnValue({
			connect: vi.fn().mockResolvedValue(undefined),
			close: vi.fn().mockResolvedValue(undefined),
		});
		const res = createRes();
		res.header = vi.fn().mockReturnThis();

		await controller.build(createReq(), res);

		expect(res.header).toHaveBeenCalledWith(
			'Access-Control-Allow-Headers',
			'Content-Type, Authorization, X-Requested-With, MCP-Protocol-Version, Mcp-Method, Mcp-Name',
		);
	});

	test('creates mcp server if MCP access is enabled', async () => {
		(mcpSettingsService.getEnabled as Mock).mockResolvedValue(true);
		(mcpService.getServer as unknown as Mock).mockReturnValue({
			connect: vi.fn().mockResolvedValue(undefined),
			close: vi.fn().mockResolvedValue(undefined),
		});
		const res = createRes();
		await controller.build(createReq(), res);
		expect(mcpService.getServer as unknown as Mock).toHaveBeenCalled();
	});

	test('tracks successful initialize connections with auth type and feature flags', async () => {
		(mcpSettingsService.getEnabled as Mock).mockResolvedValue(true);
		(mcpService.getServer as unknown as Mock).mockReturnValue({
			connect: vi.fn().mockResolvedValue(undefined),
			close: vi.fn().mockResolvedValue(undefined),
		});
		(mcpService.resolveFeatureFlags as Mock).mockResolvedValue({
			preferencesNoteVariant: 'control',
		});
		const res = createRes();

		await controller.build(
			createReq({
				mcpCaller: { authType: 'oauth', clientId: 'client-abc' },
				body: {
					jsonrpc: '2.0',
					method: 'initialize',
					params: { clientInfo: { name: 'Claude', version: '1.0.0' } },
				},
			}),
			res,
		);

		// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
		expect(mcpService.recordDiscoveryConnection).toHaveBeenCalledWith('user-1', 'Claude', {
			authType: 'oauth',
			clientId: 'client-abc',
		});
		// EOF Experiment cleanup
		expect(telemetry.track).toHaveBeenCalledWith('User connected to MCP server', {
			user_id: 'user-1',
			client_name: 'Claude',
			client_version: '1.0.0',
			auth_type: 'oauth',
			mcp_connection_status: 'success',
			'$feature/140_mcp_empty_preferences_note': 'control',
		});
	});

	test('tracks a server/discover handshake with client info and protocol version from _meta', async () => {
		(mcpSettingsService.getEnabled as Mock).mockResolvedValue(true);
		(mcpService.getServer as unknown as Mock).mockReturnValue({
			connect: vi.fn().mockResolvedValue(undefined),
			close: vi.fn().mockResolvedValue(undefined),
		});
		const res = createRes();

		// The 2026-07-28 revision has no `initialize`; a modern client opens with
		// `server/discover` and carries its identity in the per-request _meta
		// envelope, so the connection event must fire off that method.
		await controller.build(
			createReq({
				mcpCaller: { authType: 'oauth', clientId: 'client-abc' },
				body: {
					jsonrpc: '2.0',
					method: 'server/discover',
					params: {
						_meta: {
							[MCP_PROTOCOL_VERSION_META_KEY]: '2026-07-28',
							[MCP_CLIENT_INFO_META_KEY]: { name: 'Claude', version: '3.0.0' },
						},
					},
				},
			}),
			res,
		);

		expect(telemetry.track).toHaveBeenCalledWith('User connected to MCP server', {
			user_id: 'user-1',
			client_name: 'Claude',
			client_version: '3.0.0',
			protocol_version: '2026-07-28',
			auth_type: 'oauth',
			mcp_connection_status: 'success',
		});
	});

	// A handshake the SDK refuses (unsupported protocol revision, missing
	// Mcp-Method header, unsupported media type) comes back as an error response,
	// not a throw. Tracking it as a connection would count users who never got a
	// working session, inflating the connect-to-use funnel.
	test('tracks a handshake the SDK answered with an error status as an error', async () => {
		(mcpSettingsService.getEnabled as Mock).mockResolvedValue(true);
		(mcpService.getServer as unknown as Mock).mockReturnValue({
			connect: vi.fn().mockResolvedValue(undefined),
			close: vi.fn().mockResolvedValue(undefined),
		});
		mockHandleRequest.mockImplementationOnce((_req: unknown, res: FlushableResponse) => {
			res.statusCode = 400;
		});
		const res = createRes();

		await controller.build(
			createReq({
				mcpCaller: { authType: 'oauth', clientId: 'client-abc' },
				body: {
					jsonrpc: '2.0',
					method: 'server/discover',
					params: {
						_meta: {
							[MCP_PROTOCOL_VERSION_META_KEY]: '2026-07-28',
							[MCP_CLIENT_INFO_META_KEY]: { name: 'Claude', version: '3.0.0' },
						},
					},
				},
			}),
			res,
		);

		expect(telemetry.track).toHaveBeenCalledWith(
			'User connected to MCP server',
			expect.objectContaining({
				user_id: 'user-1',
				client_name: 'Claude',
				protocol_version: '2026-07-28',
				mcp_connection_status: 'error',
				error: 'MCP handshake failed',
				http_status: 400,
			}),
		);
	});

	// `server/discover` exists only on the modern leg. Without a protocol version
	// in the `_meta` envelope the request classifies as legacy, where the method is
	// unknown, and the handler answers method-not-found inside a 200. Verified
	// against a running instance: the response is an SSE frame carrying
	// {"error":{"code":-32601}} with HTTP 200, so the status alone reads as success.
	test('tracks a discover handshake with no declared protocol version as an error', async () => {
		(mcpSettingsService.getEnabled as Mock).mockResolvedValue(true);
		(mcpService.getServer as unknown as Mock).mockReturnValue({
			connect: vi.fn().mockResolvedValue(undefined),
			close: vi.fn().mockResolvedValue(undefined),
		});
		const res = createRes();

		await controller.build(
			createReq({
				mcpCaller: { authType: 'oauth', clientId: 'client-abc' },
				body: { jsonrpc: '2.0', method: 'server/discover', params: {} },
			}),
			res,
		);

		expect(telemetry.track).toHaveBeenCalledWith(
			'User connected to MCP server',
			expect.objectContaining({
				mcp_connection_status: 'error',
				error: 'MCP handshake failed: no protocol version declared',
				http_status: 200,
			}),
		);
	});

	test('reports the handler error when building the MCP server fails', async () => {
		(mcpSettingsService.getEnabled as Mock).mockResolvedValue(true);
		(mcpService.getServer as unknown as Mock).mockRejectedValue(
			new Error('tool schema conversion failed'),
		);
		const res = createRes();

		await controller.build(
			createReq({
				mcpCaller: { authType: 'oauth', clientId: 'client-abc' },
				body: {
					jsonrpc: '2.0',
					method: 'initialize',
					params: { clientInfo: { name: 'Claude', version: '1.0.0' } },
				},
			}),
			res,
		);

		expect(telemetry.track).toHaveBeenCalledWith(
			'User connected to MCP server',
			expect.objectContaining({
				mcp_connection_status: 'error',
				error: 'tool schema conversion failed',
				http_status: 500,
			}),
		);
	});

	test('resolves the feature flags once and forwards the resolution to getServer on initialize', async () => {
		(mcpSettingsService.getEnabled as Mock).mockResolvedValue(true);
		(mcpService.getServer as unknown as Mock).mockReturnValue({
			connect: vi.fn().mockResolvedValue(undefined),
			close: vi.fn().mockResolvedValue(undefined),
		});
		(mcpService.resolveFeatureFlags as Mock).mockResolvedValue({
			instanceContextEnabled: true,
		});
		const res = createRes();

		await controller.build(
			createReq({
				body: {
					jsonrpc: '2.0',
					method: 'initialize',
					params: { clientInfo: { name: 'Claude', version: '1.0.0' } },
				},
			}),
			res,
		);

		expect(mcpService.resolveFeatureFlags as Mock).toHaveBeenCalledTimes(1);
		expect(mcpService.getServer as unknown as Mock).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'user-1' }),
			{ instanceContextEnabled: true },
			{ name: 'Claude', version: '1.0.0' },
			{ caller: undefined, grantedScopes: undefined },
			{},
		);
	});

	// The 2026-07-28 revision drops `initialize`, so a modern client opens with
	// `server/discover`. It is the other branch of `isConnectionHandshake`, which still
	// labels the connection telemetry.
	test('forwards server/discover to getServer as the connection handshake', async () => {
		(mcpSettingsService.getEnabled as Mock).mockResolvedValue(true);
		(mcpService.getServer as unknown as Mock).mockReturnValue({
			connect: vi.fn().mockResolvedValue(undefined),
			close: vi.fn().mockResolvedValue(undefined),
		});
		(mcpService.resolveFeatureFlags as Mock).mockResolvedValue({
			instanceContextEnabled: true,
		});
		const res = createRes();

		await controller.build(
			createReq({
				body: {
					jsonrpc: '2.0',
					id: 1,
					method: MCP_DISCOVER_METHOD,
					params: {
						_meta: {
							[MCP_PROTOCOL_VERSION_META_KEY]: '2026-07-28',
							[MCP_CLIENT_INFO_META_KEY]: { name: 'Claude', version: '1.0.0' },
						},
					},
				},
			}),
			res,
		);

		expect(mcpService.getServer as unknown as Mock).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'user-1' }),
			expect.objectContaining({ instanceContextEnabled: true }),
			{ name: 'Claude', version: '1.0.0' },
			{ caller: undefined, grantedScopes: undefined },
			{},
		);
	});

	test('resolves the feature flags and forwards the resolution to getServer on non-initialize requests', async () => {
		(mcpSettingsService.getEnabled as Mock).mockResolvedValue(true);
		(mcpService.getServer as unknown as Mock).mockReturnValue({
			connect: vi.fn().mockResolvedValue(undefined),
			close: vi.fn().mockResolvedValue(undefined),
		});
		(mcpService.resolveFeatureFlags as Mock).mockResolvedValue({
			skillsExtensionEnabled: true,
		});
		const res = createRes();

		await controller.build(
			createReq({
				body: {
					jsonrpc: '2.0',
					method: 'toolCall',
				},
			}),
			res,
		);

		// Resolution happens for every request so the registered tools stay
		// consistent with what was advertised at handshake time.
		expect(mcpService.resolveFeatureFlags as Mock).toHaveBeenCalledTimes(1);
		expect(mcpService.getServer as unknown as Mock).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'user-1' }),
			{ skillsExtensionEnabled: true },
			undefined,
			{ caller: undefined, grantedScopes: undefined },
			{},
		);
		// Non-initialize requests still skip telemetry tracking.
		expect(telemetry.track).not.toHaveBeenCalled();
	});

	test('forwards the auth the middleware resolved to getServer', async () => {
		// The auth middleware resolves these from the bearer token; the controller
		// hands them to the server, which gates tools on the scopes and labels its
		// tool-call events with the rest.
		(mcpSettingsService.getEnabled as Mock).mockResolvedValue(true);
		(mcpService.getServer as unknown as Mock).mockReturnValue({
			connect: vi.fn().mockResolvedValue(undefined),
			close: vi.fn().mockResolvedValue(undefined),
		});
		const res = createRes();

		await controller.build(
			createReq({
				body: { jsonrpc: '2.0', method: 'tools/call' },
				mcpCaller: { authType: 'oauth', clientId: 'client-abc' },
				mcpScopes: ['workflow:read'],
			}),
			res,
		);

		expect(mcpService.getServer as unknown as Mock).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'user-1' }),
			expect.anything(),
			undefined,
			{
				caller: { authType: 'oauth', clientId: 'client-abc' },
				grantedScopes: ['workflow:read'],
			},
			{},
		);
	});

	test('forwards the operation context of the request to getServer', async () => {
		(mcpSettingsService.getEnabled as Mock).mockResolvedValue(true);
		(mcpService.getServer as unknown as Mock).mockReturnValue({
			connect: vi.fn().mockResolvedValue(undefined),
			close: vi.fn().mockResolvedValue(undefined),
		});
		const ctx: OperationContext = { security: mock<SecurityContext>({ subIdentityId: 'login-1' }) };

		await controller.build(
			createReq({ body: { jsonrpc: '2.0', method: 'tools/call' }, ctx }),
			createRes(),
		);

		const forwardedCtx = (mcpService.getServer as unknown as Mock).mock.calls[0][4];
		expect(forwardedCtx).toBe(ctx);
	});

	test('HEAD /http returns 401 with WWW-Authenticate header for auth scheme discovery', async () => {
		const req = {} as Request;
		const res = createRes();
		res.header = vi.fn().mockReturnThis();
		res.end = vi.fn().mockReturnThis();

		await controller.discoverAuthSchemeHead(req, res);

		expect(res.header).toHaveBeenCalledWith(
			'WWW-Authenticate',
			'Bearer realm="n8n MCP Server", resource_metadata="https://n8n.example.com/.well-known/oauth-protected-resource/mcp-server/http"',
		);
		expect(res.status).toHaveBeenCalledWith(401);
		expect(res.end).toHaveBeenCalled();
	});

	describe('MCP access gate', () => {
		test.each(['discoverAuthSchemeHead', 'handleGet', 'build', 'issueGatewayToken'])(
			'runs before authentication on %s',
			(handlerName) => {
				const { middlewares } = Container.get(ControllerRegistryMetadata).getRouteMetadata(
					McpController as unknown as Controller,
					handlerName,
				);

				expect(middlewares[0]).toBe(mockEnabledMiddleware);
			},
		);
	});

	// The route decorators read `McpConfig.rateLimitServer` at import time, so
	// these assertions prove the configured limit is wired into the routes
	// without booting the full server.
	describe('IP rate limit configuration', () => {
		const getRouteIpRateLimit = (handlerName: string) =>
			Container.get(ControllerRegistryMetadata).getRouteMetadata(
				McpController as unknown as Controller,
				handlerName,
			).ipRateLimit;

		test.each(['handleGet', 'build', 'issueGatewayToken'])(
			'applies the configured server limit to %s',
			(handlerName) => {
				const limit = Container.get(McpConfig).rateLimitServer;

				expect(getRouteIpRateLimit(handlerName)).toEqual({ limit });
			},
		);
	});

	describe('POST /gateway-token', () => {
		const access = {
			gatewayUrl: 'https://gateway.example.com',
			token: 'external-jwt',
			expiresAt: '2026-11-23T10:15:00.000Z',
			dailySpendLimitUsd: 7.5,
		};

		const createTokenRes = () => {
			const res = createRes();
			res.header = vi.fn().mockReturnThis();
			return res;
		};

		const oauthCaller = { authType: 'oauth', clientId: 'client-1' } as const;
		// A grant from n8n's own authorization server.
		const createGrantReq = (overrides: Parameters<typeof createReq>[0] = {}) =>
			createReq({
				ctx: { security: { subjectClaim: { sourceId: SYSTEM_TRUSTED_SOURCE_ID } } },
				...overrides,
			} as Parameters<typeof createReq>[0]);
		const clientWith = (redirectUris: string[]) =>
			mock<OAuthClient>({ id: 'client-1', name: 'Nod', redirectUris });

		beforeEach(() => {
			aiGatewayService.isEnabled.mockReturnValue(true);
			aiGatewayService.issueExternalClientToken.mockResolvedValue(access);
			// The Nod desktop app receives its code on the user's own computer.
			oauthClientRepository.findById.mockResolvedValue(
				clientWith(['http://127.0.0.1:51234/api/apps/callback']),
			);
			Container.get(McpConfig).gatewayCreditsAllowedRedirectUris = [];
			vi.mocked(mcpSettingsService.canUseGatewayCredits).mockResolvedValue(true);
			vi.mocked(mcpSettingsService.getGatewayCreditsDailyLimitUsd).mockResolvedValue(7.5);
		});

		test('requires authentication on the route', () => {
			const { middlewares, skipAuth } = Container.get(ControllerRegistryMetadata).getRouteMetadata(
				McpController as unknown as Controller,
				'issueGatewayToken',
			);

			expect(skipAuth).toBe(true);
			expect(middlewares).toEqual([mockEnabledMiddleware, mockAuthMiddleware]);
		});

		test('issues a token to an OAuth client granted aiGateway:token', async () => {
			const res = createTokenRes();

			await controller.issueGatewayToken(
				createGrantReq({
					mcpScopes: ['workflow:read', 'aiGateway:token'],
					mcpCaller: { authType: 'oauth', clientId: 'client-1' },
				}),
				res,
			);

			expect(aiGatewayService.issueExternalClientToken).toHaveBeenCalledWith('user-1', {
				dailySpendLimitUsd: 7.5,
			});
			expect(res.json).toHaveBeenCalledWith({ available: true, ...access });
			expect(res.header).toHaveBeenCalledWith('Cache-Control', 'no-store');
			expect(res.header).not.toHaveBeenCalledWith('Access-Control-Allow-Origin', '*');
			expect(logger.info).toHaveBeenCalledWith(
				'Issued a Gateway credits token to an external client',
				{ userId: 'user-1', authType: 'oauth', clientId: 'client-1' },
			);
			expect(eventService.emit).toHaveBeenCalledWith('mcp-gateway-token-issued', {
				userId: 'user-1',
				clientId: 'client-1',
				clientName: 'Nod',
				dailySpendLimitUsd: 7.5,
			});
		});

		test('refuses a user that the Gateway credits setting does not allow', async () => {
			vi.mocked(mcpSettingsService.canUseGatewayCredits).mockResolvedValue(false);
			const res = createTokenRes();

			await controller.issueGatewayToken(
				createGrantReq({ mcpScopes: ['aiGateway:token'], mcpCaller: oauthCaller }),
				res,
			);

			expect(res.status).toHaveBeenCalledWith(403);
			expect(res.json).toHaveBeenCalledWith({
				message: expect.stringContaining('Ask an owner or admin'),
			});
			expect(aiGatewayService.issueExternalClientToken).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});

		test('refuses an OAuth client without aiGateway:token', async () => {
			const res = createTokenRes();

			await controller.issueGatewayToken(
				createGrantReq({ mcpScopes: ['credential:read', 'workflow:execute'] }),
				res,
			);

			expect(res.status).toHaveBeenCalledWith(403);
			expect(res.header).toHaveBeenCalledWith(
				'WWW-Authenticate',
				'Bearer error="insufficient_scope", scope="aiGateway:token"',
			);
			expect(aiGatewayService.issueExternalClientToken).not.toHaveBeenCalled();
		});

		test('refuses an MCP API key, even though it has full tool access', async () => {
			const res = createTokenRes();

			await controller.issueGatewayToken(
				createGrantReq({ mcpScopes: undefined, mcpCaller: { authType: 'api_key' } }),
				res,
			);

			expect(res.status).toHaveBeenCalledWith(403);
			expect(aiGatewayService.issueExternalClientToken).not.toHaveBeenCalled();
		});

		test('refuses a client with a redirect URI that is not on the user computer or allowlisted', async () => {
			oauthClientRepository.findById.mockResolvedValue(
				clientWith(['http://127.0.0.1:4000/cb', 'https://client.example.org/cb']),
			);
			const res = createTokenRes();

			await controller.issueGatewayToken(
				createGrantReq({ mcpScopes: ['aiGateway:token'], mcpCaller: oauthCaller }),
				res,
			);

			expect(res.status).toHaveBeenCalledWith(403);
			expect(aiGatewayService.issueExternalClientToken).not.toHaveBeenCalled();
		});

		test('issues a token to a client with an allowlisted redirect URI', async () => {
			Container.get(McpConfig).gatewayCreditsAllowedRedirectUris = [
				'https://nod.example.com/api/apps/callback',
			];
			oauthClientRepository.findById.mockResolvedValue(
				clientWith(['https://nod.example.com/api/apps/callback']),
			);
			const res = createTokenRes();

			await controller.issueGatewayToken(
				createGrantReq({ mcpScopes: ['aiGateway:token'], mcpCaller: oauthCaller }),
				res,
			);

			expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ available: true }));
		});

		test('refuses a client with another path on an allowlisted origin', async () => {
			Container.get(McpConfig).gatewayCreditsAllowedRedirectUris = [
				'https://nod.example.com/api/apps/callback',
			];
			oauthClientRepository.findById.mockResolvedValue(
				clientWith(['https://nod.example.com/other/callback']),
			);
			const res = createTokenRes();

			await controller.issueGatewayToken(
				createGrantReq({ mcpScopes: ['aiGateway:token'], mcpCaller: oauthCaller }),
				res,
			);

			expect(res.status).toHaveBeenCalledWith(403);
			expect(aiGatewayService.issueExternalClientToken).not.toHaveBeenCalled();
		});

		test('refuses a token whose OAuth client is not registered on this instance', async () => {
			oauthClientRepository.findById.mockResolvedValue(null);
			const res = createTokenRes();

			await controller.issueGatewayToken(
				createGrantReq({ mcpScopes: ['aiGateway:token'], mcpCaller: oauthCaller }),
				res,
			);

			expect(res.status).toHaveBeenCalledWith(403);
			expect(aiGatewayService.issueExternalClientToken).not.toHaveBeenCalled();
		});

		test('refuses a grant from another trusted issuer, even with a matching client ID', async () => {
			const res = createTokenRes();

			await controller.issueGatewayToken(
				createGrantReq({
					ctx: { security: { subjectClaim: { sourceId: 'external-idp' } } },
					mcpScopes: ['aiGateway:token'],
					mcpCaller: oauthCaller,
				} as Parameters<typeof createReq>[0]),
				res,
			);

			expect(res.status).toHaveBeenCalledWith(403);
			expect(oauthClientRepository.findById).not.toHaveBeenCalled();
			expect(aiGatewayService.issueExternalClientToken).not.toHaveBeenCalled();
		});

		test('reports unavailable without asking the gateway when Gateway credits are off', async () => {
			aiGatewayService.isEnabled.mockReturnValue(false);
			const res = createTokenRes();

			await controller.issueGatewayToken(
				createGrantReq({ mcpScopes: ['aiGateway:token'], mcpCaller: oauthCaller }),
				res,
			);

			expect(res.json).toHaveBeenCalledWith({ available: false });
			expect(aiGatewayService.issueExternalClientToken).not.toHaveBeenCalled();
		});

		test('reports unavailable when Gateway credits are off, before checking the scope', async () => {
			aiGatewayService.isEnabled.mockReturnValue(false);
			const res = createTokenRes();

			await controller.issueGatewayToken(
				createGrantReq({ mcpScopes: [], mcpCaller: oauthCaller }),
				res,
			);

			expect(res.json).toHaveBeenCalledWith({ available: false });
			expect(res.status).not.toHaveBeenCalled();
		});

		test('answers 502 without details when the gateway fails', async () => {
			aiGatewayService.issueExternalClientToken.mockRejectedValue(new Error('HTTP 403'));
			const res = createTokenRes();

			await controller.issueGatewayToken(
				createGrantReq({ mcpScopes: ['aiGateway:token'], mcpCaller: oauthCaller }),
				res,
			);

			expect(res.status).toHaveBeenCalledWith(502);
			expect(res.json).toHaveBeenCalledWith({
				message: 'Could not get a token from Gateway credits',
			});
			expect(errorReporter.error).toHaveBeenCalled();
		});
	});

	describe('GET /http', () => {
		// The listen stream is unsupported in stateless mode: a GET routed into
		// the transport would hang forever, so the route must answer 405 itself.
		test('returns 405 without touching the MCP transport', async () => {
			(mcpSettingsService.getEnabled as Mock).mockResolvedValue(true);
			const res = createRes();
			await controller.handleGet(createReq(), res);
			expect(res.header).toHaveBeenCalledWith('Allow', 'POST');
			expect(res.status).toHaveBeenCalledWith(405);
			expect(res.json).toHaveBeenCalledWith({
				jsonrpc: '2.0',
				error: {
					code: -32000,
					message: 'Method not allowed.',
				},
				id: null,
			});
			expect(mcpService.getServer as unknown as Mock).not.toHaveBeenCalled();
			expect(mockHandleRequest).not.toHaveBeenCalled();
		});
	});
});
