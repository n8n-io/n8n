import { testDb } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import type { Person } from '@n8n/db';
import { ControllerRegistryMetadata, type Controller } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { decode, type JwtPayload } from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { onTestFinished } from 'vitest';

import { AuthService } from '@/auth/auth.service';
import { AUTH_COOKIE_NAME } from '@/constants';
import { McpProtectedResource } from '@/modules/mcp/mcp-protected-resource';
import { McpSettingsService } from '@/modules/mcp/mcp.settings.service';
import { EventService, UrlService } from '@n8n/backend-services';
import { ProtectedResourceRegistry } from '@n8n/backend-services/auth';
import { createOwner } from '@test-integration/db/users';
import { setupTestServer } from '@test-integration/utils';

import { AccessToken } from '../database/entities/oauth-access-token.entity';
import { AuthorizationCode } from '../database/entities/oauth-authorization-code.entity';
import { OAuthClient } from '../database/entities/oauth-client.entity';
import { RefreshToken } from '../database/entities/oauth-refresh-token.entity';
import { UserConsent } from '../database/entities/oauth-user-consent.entity';
import { OAuthAuthorizationCodeService } from '../oauth-authorization-code.service';
import { OAuthServerConfig } from '../oauth-server.config';
import { OAuthTokenService } from '../oauth-token.service';
import type { OAuthController as OAuthControllerClass } from '../oauth.controller';
import { pendingFlowFrom } from './oauth-flow-test-utils';

// This suite starts backend modules and a database. The integration runner reuses
// the migrated SQLite template in CI.
const testServer = setupTestServer({
	// Production order: the MCP middleware and metadata need the inbound-auth contracts.
	modules: ['inbound-auth-core', 'oauth-server', 'mcp'],
	endpointGroups: ['mcp'],
});

let owner: Person;
let mcpSettingsService: McpSettingsService;
/** Every resource's scopes: the authorization server advertises the union. */
let supportedScopes: string[];
/** The MCP resource's own scopes, which its protected-resource metadata advertises. */
let mcpScopes: string[];

beforeAll(async () => {
	owner = await createOwner();
	mcpSettingsService = Container.get(McpSettingsService);
	supportedScopes = await Container.get(ProtectedResourceRegistry).getAllAdvertisedScopes();
	mcpScopes = Container.get(McpProtectedResource).scopes;
});

afterEach(async () => {
	await testDb.truncate(['OAuthClient', 'AuthorizationCode', 'AccessToken', 'RefreshToken']);
});

function watchFlowSteps() {
	const events = Container.get(EventService);
	const listener = vi.fn();
	events.on('oauth-flow-step', listener);
	onTestFinished(() => {
		events.off('oauth-flow-step', listener);
	});
	return listener;
}

describe('GET /.well-known/oauth-authorization-server', () => {
	test('should return OAuth authorization server metadata', async () => {
		const response = await testServer.restlessAgent.get('/.well-known/oauth-authorization-server');

		expect(response.statusCode).toBe(200);
		expect(response.body).toEqual({
			issuer: expect.any(String),
			authorization_endpoint: expect.stringContaining('/mcp-oauth/authorize'),
			token_endpoint: expect.stringContaining('/mcp-oauth/token'),
			registration_endpoint: expect.stringContaining('/mcp-oauth/register'),
			revocation_endpoint: expect.stringContaining('/mcp-oauth/revoke'),
			jwks_uri: expect.stringMatching(/\/rest\/\.well-known\/jwks\.json$/),
			response_types_supported: ['code'],
			grant_types_supported: ['authorization_code', 'refresh_token', 'client_credentials'],
			token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
			code_challenge_methods_supported: ['S256'],
			authorization_response_iss_parameter_supported: true,
			...(supportedScopes.length > 0 && { scopes_supported: supportedScopes }),
		});
	});

	test('should stay available when MCP access is disabled, for the other protected resources', async () => {
		await mcpSettingsService.setEnabled(false);

		const response = await testServer.restlessAgent.get('/.well-known/oauth-authorization-server');

		expect(response.statusCode).toBe(200);
	});

	test('should return metadata with correct base URL', async () => {
		const response = await testServer.restlessAgent.get('/.well-known/oauth-authorization-server');

		expect(response.statusCode).toBe(200);

		const {
			issuer,
			authorization_endpoint,
			token_endpoint,
			registration_endpoint,
			revocation_endpoint,
			jwks_uri,
		} = response.body;

		expect(issuer).toMatch(/^https?:\/\//);
		expect(authorization_endpoint).toBe(`${issuer}/mcp-oauth/authorize`);
		expect(token_endpoint).toBe(`${issuer}/mcp-oauth/token`);
		expect(registration_endpoint).toBe(`${issuer}/mcp-oauth/register`);
		expect(revocation_endpoint).toBe(`${issuer}/mcp-oauth/revoke`);
		expect(jwks_uri).toBe(`${issuer}/rest/.well-known/jwks.json`);
	});

	test('should include all required OAuth 2.1 fields', async () => {
		const response = await testServer.restlessAgent.get('/.well-known/oauth-authorization-server');

		expect(response.statusCode).toBe(200);

		const metadata = response.body;

		expect(metadata.issuer).toBeDefined();
		expect(metadata.authorization_endpoint).toBeDefined();
		expect(metadata.token_endpoint).toBeDefined();
		expect(metadata.response_types_supported).toBeDefined();
		expect(metadata.grant_types_supported).toBeDefined();
		expect(metadata.code_challenge_methods_supported).toContain('S256');
	});

	test('should be accessible without authentication', async () => {
		const response = await testServer.restlessAgent.get('/.well-known/oauth-authorization-server');

		expect(response.statusCode).toBe(200);
	});

	test('should return a JSON 404 for a path-inserted authorization server probe', async () => {
		const response = await testServer.restlessAgent.get(
			'/.well-known/oauth-authorization-server/mcp/some-trigger',
		);

		expect(response.statusCode).toBe(404);
		expect(response.headers['content-type']).not.toContain('text/html');
		expect(response.body).toEqual({ message: 'Unknown authorization server' });
	});
});

describe('GET /.well-known/oauth-protected-resource/mcp-server/http', () => {
	beforeEach(async () => {
		await mcpSettingsService.setEnabled(true);
	});

	afterEach(async () => {
		await mcpSettingsService.setEnabled(false);
	});

	test('should return 404 when MCP access is disabled', async () => {
		await mcpSettingsService.setEnabled(false);

		const response = await testServer.restlessAgent.get(
			'/.well-known/oauth-protected-resource/mcp-server/http',
		);

		expect(response.statusCode).toBe(404);
		expect(response.body).toEqual({ message: 'Unknown protected resource' });
	});

	test('should return protected resource metadata', async () => {
		const response = await testServer.restlessAgent.get(
			'/.well-known/oauth-protected-resource/mcp-server/http',
		);

		expect(response.statusCode).toBe(200);
		expect(response.body).toEqual({
			resource: expect.stringContaining('/mcp-server/http'),
			bearer_methods_supported: ['header'],
			authorization_servers: [expect.any(String)],
			...(mcpScopes.length > 0 && { scopes_supported: mcpScopes }),
		});
	});

	test('should return metadata with correct resource URL', async () => {
		const response = await testServer.restlessAgent.get(
			'/.well-known/oauth-protected-resource/mcp-server/http',
		);

		expect(response.statusCode).toBe(200);

		const { resource, authorization_servers } = response.body;

		expect(resource).toMatch(/^https?:\/\//);
		expect(resource).toContain('/mcp-server/http');
		expect(authorization_servers).toHaveLength(1);
		expect(authorization_servers[0]).toMatch(/^https?:\/\//);
	});

	test('should indicate Bearer token authentication via header', async () => {
		const response = await testServer.restlessAgent.get(
			'/.well-known/oauth-protected-resource/mcp-server/http',
		);

		expect(response.statusCode).toBe(200);
		expect(response.body.bearer_methods_supported).toEqual(['header']);
	});

	test('should advertise the grantable MCP scopes', async () => {
		const response = await testServer.restlessAgent.get(
			'/.well-known/oauth-protected-resource/mcp-server/http',
		);

		expect(response.statusCode).toBe(200);
		expect(response.body.scopes_supported).toEqual(mcpScopes);
	});

	test('should be accessible without authentication', async () => {
		const response = await testServer.restlessAgent.get(
			'/.well-known/oauth-protected-resource/mcp-server/http',
		);

		expect(response.statusCode).toBe(200);
	});
});

describe('GET /.well-known/oauth-protected-resource (bare path)', () => {
	beforeEach(async () => {
		await mcpSettingsService.setEnabled(true);
	});

	afterEach(async () => {
		await mcpSettingsService.setEnabled(false);
	});

	test('should return 404 when the default resource is disabled', async () => {
		await mcpSettingsService.setEnabled(false);

		const response = await testServer.restlessAgent.get('/.well-known/oauth-protected-resource');

		expect(response.statusCode).toBe(404);
		expect(response.body).toEqual({ message: 'Unknown protected resource' });
	});

	test('resolves to the default registered resource', async () => {
		const response = await testServer.restlessAgent.get('/.well-known/oauth-protected-resource');

		expect(response.statusCode).toBe(200);
		expect(response.body).toEqual({
			resource: expect.stringContaining('/mcp-server/http'),
			bearer_methods_supported: ['header'],
			authorization_servers: [expect.any(String)],
			...(mcpScopes.length > 0 && { scopes_supported: mcpScopes }),
		});
	});

	test('matches the resource-scoped metadata for the default resource', async () => {
		const bareResponse = await testServer.restlessAgent.get(
			'/.well-known/oauth-protected-resource',
		);
		const scopedResponse = await testServer.restlessAgent.get(
			'/.well-known/oauth-protected-resource/mcp-server/http',
		);

		expect(bareResponse.statusCode).toBe(200);
		expect(bareResponse.body).toEqual(scopedResponse.body);
	});

	test('is accessible without authentication', async () => {
		const response = await testServer.restlessAgent.get('/.well-known/oauth-protected-resource');

		expect(response.statusCode).toBe(200);
	});

	test('responds to OPTIONS with CORS headers', async () => {
		const response = await testServer.restlessAgent.options(
			'/.well-known/oauth-protected-resource',
		);

		expect(response.statusCode).toBe(204);
		expect(response.headers['access-control-allow-origin']).toBe('*');
	});
});

describe('POST /mcp-oauth/register', () => {
	beforeEach(async () => {
		await mcpSettingsService.setEnabled(true);
	});

	afterEach(async () => {
		await mcpSettingsService.setEnabled(false);
	});

	test('should register a new OAuth client with dynamic registration', async () => {
		const clientData = {
			client_name: 'Test MCP Client',
			redirect_uris: ['https://example.com/callback'],
			grant_types: ['authorization_code', 'refresh_token'],
			token_endpoint_auth_method: 'none',
		};

		const response = await testServer.restlessAgent.post('/mcp-oauth/register').send(clientData);

		expect(response.statusCode).toBe(201);
		expect(response.body.client_id).toBeDefined();
		expect(response.body.client_name).toBe('Test MCP Client');
		expect(response.body.redirect_uris).toEqual(['https://example.com/callback']);
		expect(response.body.grant_types).toEqual(['authorization_code', 'refresh_token']);
		expect(response.body.token_endpoint_auth_method).toBe('none');
	});

	test('should generate unique client IDs for each registration', async () => {
		const clientData = {
			client_name: 'Test Client 1',
			redirect_uris: ['https://example.com/callback'],
			grant_types: ['authorization_code'],
			token_endpoint_auth_method: 'none',
		};

		const response1 = await testServer.restlessAgent.post('/mcp-oauth/register').send(clientData);
		const response2 = await testServer.restlessAgent
			.post('/mcp-oauth/register')
			.send({ ...clientData, client_name: 'Test Client 2' });

		expect(response1.statusCode).toBe(201);
		expect(response2.statusCode).toBe(201);
		expect(response1.body.client_id).toBeDefined();
		expect(response2.body.client_id).toBeDefined();
		expect(response1.body.client_id).not.toBe(response2.body.client_id);
	});

	test('should accept client registration without authentication', async () => {
		const clientData = {
			client_name: 'Public Client',
			redirect_uris: ['https://example.com/callback'],
			grant_types: ['authorization_code'],
			token_endpoint_auth_method: 'none',
		};

		const response = await testServer.restlessAgent.post('/mcp-oauth/register').send(clientData);

		expect(response.statusCode).toBe(201);
	});

	test('should validate required fields in client registration', async () => {
		const response = await testServer.restlessAgent.post('/mcp-oauth/register').send({});

		expect(response.statusCode).toBeGreaterThanOrEqual(400);
	});

	test('should reject registration when client_name is missing', async () => {
		const response = await testServer.restlessAgent.post('/mcp-oauth/register').send({
			redirect_uris: ['https://example.com/callback'],
			grant_types: ['authorization_code'],
		});

		expect(response.statusCode).toBeGreaterThanOrEqual(400);
	});

	test('should reject registration when grant_types is missing', async () => {
		const response = await testServer.restlessAgent.post('/mcp-oauth/register').send({
			client_name: 'Test Client',
			redirect_uris: ['https://example.com/callback'],
		});

		expect(response.statusCode).toBeGreaterThanOrEqual(400);
	});

	test('should reject registration when redirect_uris is missing', async () => {
		const response = await testServer.restlessAgent.post('/mcp-oauth/register').send({
			client_name: 'Test Client',
			grant_types: ['authorization_code'],
		});

		expect(response.statusCode).toBeGreaterThanOrEqual(400);
	});

	test('should register a client even when MCP access is disabled', async () => {
		// The shared OAuth server is decoupled from the instance MCP toggle, so
		// DCR stays available for other OAuth-protected resources (IAM-798).
		await mcpSettingsService.setEnabled(false);

		const clientData = {
			client_name: 'Test Client',
			redirect_uris: ['https://example.com/callback'],
			grant_types: ['authorization_code'],
			token_endpoint_auth_method: 'none',
		};

		const response = await testServer.restlessAgent.post('/mcp-oauth/register').send(clientData);

		expect(response.statusCode).toBe(201);
		expect(response.body.client_id).toBeDefined();
	});

	test('should reject registration with too many redirect URIs', async () => {
		const clientData = {
			client_name: 'Test Client',
			redirect_uris: Array.from({ length: 11 }, (_, i) => `https://example${i}.com/callback`),
			grant_types: ['authorization_code'],
			token_endpoint_auth_method: 'none',
		};

		const response = await testServer.restlessAgent.post('/mcp-oauth/register').send(clientData);

		expect(response.statusCode).toBeGreaterThanOrEqual(400);
	});

	test('should reject with 503 server_error when instance client limit is reached (pre-check)', async () => {
		const globalConfig = Container.get(GlobalConfig);
		const originalLimit = globalConfig.endpoints.mcpMaxRegisteredClients;
		globalConfig.endpoints.mcpMaxRegisteredClients = 1;

		try {
			const clientData = {
				client_name: 'Test Client',
				redirect_uris: ['https://example.com/callback'],
				grant_types: ['authorization_code'],
				token_endpoint_auth_method: 'none',
			};

			const first = await testServer.restlessAgent.post('/mcp-oauth/register').send(clientData);
			expect(first.statusCode).toBe(201);

			const second = await testServer.restlessAgent.post('/mcp-oauth/register').send(clientData);
			expect(second.statusCode).toBe(503);
			expect(second.body).toMatchObject({
				error: 'server_error',
				error_description: expect.stringContaining('maximum of 1 registered MCP clients'),
			});
		} finally {
			globalConfig.endpoints.mcpMaxRegisteredClients = originalLimit;
		}
	});

	describe('at the instance client limit', () => {
		const clientData = {
			client_name: 'Test Client',
			redirect_uris: ['https://example.com/callback'],
			grant_types: ['authorization_code'],
			token_endpoint_auth_method: 'none',
		};
		const twentyMinutesAgo = () => new Date(Date.now() - 20 * Time.minutes.toMilliseconds);
		let originalLimit: number;

		beforeEach(() => {
			const globalConfig = Container.get(GlobalConfig);
			originalLimit = globalConfig.endpoints.mcpMaxRegisteredClients;
			globalConfig.endpoints.mcpMaxRegisteredClients = 1;
		});

		afterEach(() => {
			Container.get(GlobalConfig).endpoints.mcpMaxRegisteredClients = originalLimit;
		});

		test('should delete clients that never received consent to make room', async () => {
			const clients = Container.get(DataSource).getRepository(OAuthClient);
			const first = await testServer.restlessAgent.post('/mcp-oauth/register').send(clientData);
			expect(first.statusCode).toBe(201);
			await clients.update({ id: first.body.client_id }, { createdAt: twentyMinutesAgo() });

			const second = await testServer.restlessAgent.post('/mcp-oauth/register').send(clientData);

			expect(second.statusCode).toBe(201);
			expect(await clients.findOneBy({ id: first.body.client_id })).toBeNull();
			expect(await clients.findOneBy({ id: second.body.client_id })).not.toBeNull();
		});

		test('should keep rejecting when the registered client has a consent', async () => {
			const clients = Container.get(DataSource).getRepository(OAuthClient);
			const first = await testServer.restlessAgent.post('/mcp-oauth/register').send(clientData);
			expect(first.statusCode).toBe(201);
			await Container.get(DataSource).getRepository(UserConsent).save({
				userId: owner.id,
				clientId: first.body.client_id,
				grantedAt: Date.now(),
				scope: [],
			});
			await clients.update({ id: first.body.client_id }, { createdAt: twentyMinutesAgo() });

			const second = await testServer.restlessAgent.post('/mcp-oauth/register').send(clientData);

			expect(second.statusCode).toBe(503);
			expect(await clients.findOneBy({ id: first.body.client_id })).not.toBeNull();
		});
	});

	test('should reject with descriptive server_error on the post-insert rollback (race path)', async () => {
		const { OAuthServerService } = await import('../oauth-server.service.js');
		const globalConfig = Container.get(GlobalConfig);
		const originalLimit = globalConfig.endpoints.mcpMaxRegisteredClients;
		globalConfig.endpoints.mcpMaxRegisteredClients = 1;

		// Stub the pre-check guard to always pass, simulating two concurrent
		// registrations that both saw count < limit and made it past the guard.
		const guardSpy = vi
			.spyOn(OAuthServerService.prototype, 'hasRoomForNewClient')
			.mockResolvedValue(true);

		try {
			const clientData = {
				client_name: 'Test Client',
				redirect_uris: ['https://example.com/callback'],
				grant_types: ['authorization_code'],
				token_endpoint_auth_method: 'none',
			};

			const first = await testServer.restlessAgent.post('/mcp-oauth/register').send(clientData);
			expect(first.statusCode).toBe(201);

			// Now count = 1, limit = 1. The guard is stubbed to pass; the
			// post-insert check sees count = 2 > 1 and throws.
			const second = await testServer.restlessAgent.post('/mcp-oauth/register').send(clientData);
			expect(second.statusCode).toBe(500);
			expect(second.body).toMatchObject({
				error: 'server_error',
				error_description: expect.stringContaining('maximum of 1 registered MCP clients'),
			});
		} finally {
			guardSpy.mockRestore();
			globalConfig.endpoints.mcpMaxRegisteredClients = originalLimit;
		}
	});
});

describe('GET /mcp-oauth/authorize', () => {
	beforeEach(async () => {
		await mcpSettingsService.setEnabled(true);
	});

	afterEach(async () => {
		await mcpSettingsService.setEnabled(false);
	});

	test('should require authentication for authorization endpoint', async () => {
		const response = await testServer.restlessAgent.get('/mcp-oauth/authorize').query({
			client_id: 'test-client',
			redirect_uri: 'https://example.com/callback',
			response_type: 'code',
			code_challenge: 'challenge',
			code_challenge_method: 'S256',
		});

		expect([302, 400, 401, 403]).toContain(response.statusCode);
	});

	test('should accept valid authorization request parameters', async () => {
		const registerResponse = await testServer.restlessAgent.post('/mcp-oauth/register').send({
			client_name: 'Test Client',
			redirect_uris: ['https://example.com/callback'],
			grant_types: ['authorization_code'],
			token_endpoint_auth_method: 'none',
		});

		const clientId = registerResponse.body.client_id;

		const response = await testServer.authAgentFor(owner).get('/mcp-oauth/authorize').query({
			client_id: clientId,
			redirect_uri: 'https://example.com/callback',
			response_type: 'code',
			code_challenge: 'test-challenge-string-must-be-long-enough-for-validation',
			code_challenge_method: 'S256',
			state: 'random-state',
		});

		expect(response.statusCode).toBeGreaterThanOrEqual(200);
	});

	test('should not reject authorization just because MCP access is disabled', async () => {
		// Availability of the shared OAuth server is decoupled from the instance
		// MCP toggle (IAM-798), so the endpoint behaves normally rather than 403.
		await mcpSettingsService.setEnabled(false);

		const response = await testServer.restlessAgent.get('/mcp-oauth/authorize').query({
			client_id: 'test-client',
			redirect_uri: 'https://example.com/callback',
			response_type: 'code',
			code_challenge: 'challenge',
			code_challenge_method: 'S256',
		});

		expect(response.statusCode).not.toBe(403);
		expect([302, 400, 401]).toContain(response.statusCode);
	});
});

describe.each(['/mcp-oauth', '/oauth'])('%s/authorize request validation', (basePath) => {
	const redirectUri = 'https://example.com/callback';
	let clientId: string;

	beforeEach(async () => {
		await mcpSettingsService.setEnabled(true);

		// Inserted directly: registering through the endpoint for every test
		// would exhaust its per-IP rate limit.
		clientId = randomUUID();
		const clients = Container.get(DataSource).getRepository(OAuthClient);
		await clients.insert({
			id: clientId,
			name: 'Validation Client',
			redirectUris: [redirectUri],
			grantTypes: ['authorization_code'],
		});
	});

	afterEach(async () => {
		await mcpSettingsService.setEnabled(false);
		await mcpSettingsService.setAllowedRedirectUris([]);
	});

	const buildParams = (overrides: Record<string, string | undefined> = {}) =>
		Object.fromEntries(
			Object.entries({
				client_id: clientId,
				redirect_uri: redirectUri,
				response_type: 'code',
				code_challenge: 'test-challenge-string-must-be-long-enough-for-validation',
				code_challenge_method: 'S256',
				state: 'random-state',
				...overrides,
			}).filter(([, value]) => value !== undefined),
		);

	test('should redirect a valid request to the consent screen', async () => {
		const response = await testServer.restlessAgent
			.get(`${basePath}/authorize`)
			.query(buildParams());

		expect(response.statusCode).toBe(302);
		const { flowId } = pendingFlowFrom(response);
		expect(flowId).not.toBe('');
		expect(response.headers.location).toBe(`/oauth/consent?flow=${flowId}`);
	});

	test('should redirect a valid POST request to the consent screen', async () => {
		const response = await testServer.restlessAgent
			.post(`${basePath}/authorize`)
			.type('form')
			.send(buildParams());

		expect(response.statusCode).toBe(302);
		const { flowId } = pendingFlowFrom(response);
		expect(flowId).not.toBe('');
		expect(response.headers.location).toBe(`/oauth/consent?flow=${flowId}`);
	});

	test.each<[string, Record<string, string | undefined>]>([
		['response_type is missing', { response_type: undefined }],
		['response_type is not code', { response_type: 'token' }],
		['code_challenge is missing', { code_challenge: undefined }],
		['code_challenge_method is missing', { code_challenge_method: undefined }],
		['code_challenge_method is not S256', { code_challenge_method: 'plain' }],
		['resource is not a URL', { resource: 'not-a-url' }],
	])('should answer with 400 when %s', async (_case, overrides) => {
		const response = await testServer.restlessAgent
			.get(`${basePath}/authorize`)
			.query(buildParams(overrides));

		expect(response.headers.location).toBeUndefined();
		expect(response.statusCode).toBe(400);
		expect(response.body.error).toBe('invalid_request');
	});

	test.each([{ code_challenge: undefined }, { client_id: 'unknown' }])(
		'reports an early refusal for the specified resource once with %o',
		async (overrides) => {
			const resourceUrl = Container.get(McpProtectedResource).getResourceUrl();
			const listener = watchFlowSteps();
			await testServer.restlessAgent
				.get(`${basePath}/authorize`)
				.query(buildParams({ ...overrides, resource: resourceUrl }))
				.expect(400);
			expect(listener).toHaveBeenCalledExactlyOnceWith({
				step: 'authorize',
				outcome: 'invalid_request',
				resourceUrl,
			});
		},
	);

	test('should answer an invalid POST request with 400', async () => {
		const response = await testServer.restlessAgent
			.post(`${basePath}/authorize`)
			.type('form')
			.send(buildParams({ response_type: undefined }));

		expect(response.headers.location).toBeUndefined();
		expect(response.statusCode).toBe(400);
	});

	test('should answer an invalid request with 400 when redirect URIs are restricted', async () => {
		await mcpSettingsService.setAllowedRedirectUris(['https://trusted.example.com/callback']);

		const response = await testServer.restlessAgent
			.get(`${basePath}/authorize`)
			.query(buildParams({ response_type: undefined }));

		expect(response.headers.location).toBeUndefined();
		expect(response.statusCode).toBe(400);
	});

	test('should reject a redirect URI outside the allowlist', async () => {
		await mcpSettingsService.setAllowedRedirectUris(['https://trusted.example.com/callback']);

		const listener = watchFlowSteps();
		const response = await testServer.restlessAgent
			.get(`${basePath}/authorize`)
			.query(buildParams({ resource: Container.get(McpProtectedResource).getResourceUrl() }));

		expect(response.headers.location).toBeUndefined();
		expect(response.statusCode).toBe(400);
		expect(response.body.error_description).toBe('Redirect URI not in allowed list');
		expect(listener).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				step: 'authorize',
				outcome: 'invalid_request',
				surface: 'instance-mcp',
			}),
		);
	});
});

describe('POST /mcp-oauth/token', () => {
	beforeEach(async () => {
		await mcpSettingsService.setEnabled(true);
	});

	afterEach(async () => {
		await mcpSettingsService.setEnabled(false);
	});

	test('should be accessible without authentication', async () => {
		const response = await testServer.restlessAgent.post('/mcp-oauth/token').send({
			grant_type: 'authorization_code',
			code: 'invalid-code',
			client_id: 'test-client',
		});

		expect(response.statusCode).not.toBe(401);
	});

	test('should return error for invalid authorization code', async () => {
		const response = await testServer.restlessAgent.post('/mcp-oauth/token').send({
			grant_type: 'authorization_code',
			code: 'invalid-authorization-code',
			client_id: 'test-client',
			redirect_uri: 'https://example.com/callback',
			code_verifier: 'test-verifier',
		});

		expect(response.statusCode).toBeGreaterThanOrEqual(400);
		expect(response.body.error).toBeDefined();
	});

	test.each([
		{ resource: undefined, expired: false },
		{ resource: 'https://example.com/mcp-servers/custom', expired: false },
		{ resource: undefined, expired: true },
		{ resource: 'https://example.com/mcp-servers/custom', expired: true },
	])(
		'attributes invalid_grant to the approved resource $resource (expired=$expired)',
		async ({ resource, expired }) => {
			const clientId = randomUUID();
			const redirectUri = 'https://example.com/callback';
			await Container.get(DataSource)
				.getRepository(OAuthClient)
				.insert({
					id: clientId,
					name: 'Test client',
					redirectUris: [redirectUri],
					grantTypes: ['authorization_code'],
				});
			const code = await Container.get(OAuthAuthorizationCodeService).createAuthorizationCode(
				clientId,
				owner.id,
				redirectUri,
				'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
				null,
				resource,
			);
			if (expired) {
				await Container.get(DataSource)
					.getRepository(AuthorizationCode)
					.update({ code }, { expiresAt: 0 });
			}
			const instanceUrl = Container.get(McpProtectedResource).getResourceUrl();
			const listener = watchFlowSteps();
			const response = await testServer.restlessAgent
				.post('/mcp-oauth/token')
				.type('form')
				.send({
					grant_type: 'authorization_code',
					code,
					client_id: clientId,
					redirect_uri: expired ? redirectUri : 'https://example.com/other',
					code_verifier: 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk',
					...(resource && { resource: instanceUrl }),
				});
			expect(response.statusCode).toBe(400);
			expect(response.body.error).toBe('invalid_grant');
			expect(listener).toHaveBeenCalledExactlyOnceWith({
				step: 'token',
				outcome: 'invalid_grant',
				resourceUrl: resource ?? instanceUrl,
			});
		},
	);

	test('should validate grant_type parameter', async () => {
		const response = await testServer.restlessAgent.post('/mcp-oauth/token').send({
			grant_type: 'invalid_grant_type',
			code: 'test-code',
			client_id: 'test-client',
		});

		expect(response.statusCode).toBeGreaterThanOrEqual(400);
		expect(response.body.error).toBeDefined();
	});

	test('should serve token requests even when MCP access is disabled', async () => {
		// The token service stays available for other OAuth-protected resources
		// regardless of the instance MCP toggle (IAM-798): an invalid code yields
		// a normal OAuth error rather than a blanket 403.
		await mcpSettingsService.setEnabled(false);

		const response = await testServer.restlessAgent.post('/mcp-oauth/token').send({
			grant_type: 'authorization_code',
			code: 'invalid-authorization-code',
			client_id: 'test-client',
			redirect_uri: 'https://example.com/callback',
			code_verifier: 'test-verifier',
		});

		expect(response.statusCode).not.toBe(403);
		expect(response.statusCode).toBeGreaterThanOrEqual(400);
		expect(response.body.error).toBeDefined();
	});
});

describe('POST /mcp-oauth/revoke', () => {
	beforeEach(async () => {
		await mcpSettingsService.setEnabled(true);
	});

	afterEach(async () => {
		await mcpSettingsService.setEnabled(false);
	});

	test('should be accessible without authentication', async () => {
		const response = await testServer.restlessAgent.post('/mcp-oauth/revoke').send({
			token: 'test-token',
			client_id: 'test-client',
		});

		expect(response.statusCode).not.toBe(401);
	});

	test('should accept token revocation request', async () => {
		const response = await testServer.restlessAgent.post('/mcp-oauth/revoke').send({
			token: 'some-token-to-revoke',
			client_id: 'test-client',
			token_type_hint: 'access_token',
		});

		expect([200, 204, 400]).toContain(response.statusCode);
	});

	test('should handle revocation without token_type_hint', async () => {
		const response = await testServer.restlessAgent.post('/mcp-oauth/revoke').send({
			token: 'some-token',
			client_id: 'test-client',
		});

		expect(response.statusCode).toBeGreaterThanOrEqual(200);
	});

	test('should serve revocation even when MCP access is disabled', async () => {
		// Revocation stays available regardless of the instance MCP toggle (IAM-798).
		await mcpSettingsService.setEnabled(false);

		const response = await testServer.restlessAgent.post('/mcp-oauth/revoke').send({
			token: 'test-token',
			client_id: 'test-client',
		});

		expect(response.statusCode).not.toBe(403);
		expect(response.statusCode).toBeGreaterThanOrEqual(200);
	});
});

describe('OAuth Discovery - Cross-validation', () => {
	beforeEach(async () => {
		await mcpSettingsService.setEnabled(true);
	});

	afterEach(async () => {
		await mcpSettingsService.setEnabled(false);
	});

	test('should have consistent URLs between authorization server and protected resource metadata', async () => {
		const authServerResponse = await testServer.restlessAgent.get(
			'/.well-known/oauth-authorization-server',
		);
		const protectedResourceResponse = await testServer.restlessAgent.get(
			'/.well-known/oauth-protected-resource/mcp-server/http',
		);

		expect(authServerResponse.statusCode).toBe(200);
		expect(protectedResourceResponse.statusCode).toBe(200);

		const authServer = authServerResponse.body;
		const protectedResource = protectedResourceResponse.body;

		expect(protectedResource.authorization_servers).toContain(authServer.issuer);
	});

	test('should advertise every MCP scope on the authorization server', async () => {
		const authServerResponse = await testServer.restlessAgent.get(
			'/.well-known/oauth-authorization-server',
		);
		const protectedResourceResponse = await testServer.restlessAgent.get(
			'/.well-known/oauth-protected-resource/mcp-server/http',
		);

		expect(authServerResponse.statusCode).toBe(200);
		expect(protectedResourceResponse.statusCode).toBe(200);

		const authServerScopes = authServerResponse.body.scopes_supported;
		const protectedResourceScopes = protectedResourceResponse.body.scopes_supported;

		// The public API's resource is registered too, so the server lists more than MCP's scopes.
		expect(authServerScopes).toEqual(expect.arrayContaining(protectedResourceScopes));
	});
});

describe('Full authorization-code flow (PKCE)', () => {
	/**
	 * Milliseconds between the stored expiry of an access token and its `exp` claim. The two read
	 * the clock one after the other, so they can differ a little in either direction.
	 */
	const expiryDistance = async (accessToken: string) => {
		const stored = await Container.get(DataSource)
			.getRepository(AccessToken)
			.findOneByOrFail({ token: accessToken });
		return Math.abs(Number(stored.expiresAt) - (decode(accessToken) as JwtPayload).exp! * 1000);
	};

	beforeEach(async () => {
		await mcpSettingsService.setEnabled(true);
	});

	afterEach(async () => {
		await mcpSettingsService.setEnabled(false);
	});

	test('should mint a token pair via register → authorize → consent → token', async () => {
		const { createHash, randomBytes } = await import('node:crypto');
		const codeVerifier = randomBytes(32).toString('base64url');
		const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');

		// 1. Dynamic Client Registration
		const registerResponse = await testServer.restlessAgent.post('/mcp-oauth/register').send({
			client_name: 'Flow Client',
			redirect_uris: ['https://example.com/callback'],
			grant_types: ['authorization_code', 'refresh_token'],
			token_endpoint_auth_method: 'none',
		});
		expect(registerResponse.statusCode).toBe(201);
		const clientId = registerResponse.body.client_id;

		// 2. Authorize — sets the OAuth session cookie and redirects to consent
		const authorizeResponse = await testServer.restlessAgent.get('/mcp-oauth/authorize').query({
			client_id: clientId,
			redirect_uri: 'https://example.com/callback',
			response_type: 'code',
			code_challenge: codeChallenge,
			code_challenge_method: 'S256',
			state: 'flow-state',
		});
		expect(authorizeResponse.statusCode).toBe(302);

		// The redirect names this authorization request, so the consent screen can
		// ask for the one it was opened for.
		const { flowId, cookie: sessionCookie } = pendingFlowFrom(authorizeResponse);
		expect(authorizeResponse.headers.location).toBe(`/oauth/consent?flow=${flowId}`);
		expect(sessionCookie).toBeDefined();

		// 3. Consent approval as an authenticated user.
		//
		// Approving a scope the user cannot grant is rejected, so this approves the
		// grantable subset. `communityPackage:install` is advertised in discovery,
		// which is unauthenticated and describes what the resource supports, but it
		// is withheld at consent here because the community-packages module is
		// inactive in the test instance. `aiPreference:*` is withheld too: the test
		// instance has no PostHog, so no user is in the preferences experiment arm.
		const grantedScopes = mcpScopes.filter(
			(scope) => scope !== 'communityPackage:install' && !scope.startsWith('aiPreference:'),
		);
		const authAgent = testServer.authAgentFor(owner);
		authAgent.jar.setCookie(sessionCookie ?? '');
		const consentResponse = await authAgent
			.post('/consent/approve')
			.send({ approved: true, scopes: grantedScopes, flow: flowId });
		expect(consentResponse.statusCode).toBe(200);

		const redirectUrl = new URL(consentResponse.body.data.redirectUrl);
		const code = redirectUrl.searchParams.get('code');
		expect(code).toBeTruthy();
		expect(redirectUrl.searchParams.get('state')).toBe('flow-state');
		expect(redirectUrl.searchParams.get('iss')).toBe(
			Container.get(UrlService).getInstanceBaseUrl(),
		);

		// 4. Token exchange
		const tokenResponse = await testServer.restlessAgent
			.post('/mcp-oauth/token')
			.type('form')
			.send({
				grant_type: 'authorization_code',
				code: code!,
				client_id: clientId,
				code_verifier: codeVerifier,
				redirect_uri: 'https://example.com/callback',
			});
		expect(tokenResponse.body).toEqual({
			access_token: expect.any(String),
			token_type: 'Bearer',
			expires_in: 3600,
			refresh_token: expect.stringMatching(/^[a-f0-9]{64}$/),
			scope: grantedScopes.join(' '),
		});
		expect(tokenResponse.statusCode).toBe(200);
		expect(await expiryDistance(tokenResponse.body.access_token)).toBeLessThan(5_000);

		// 5. Refresh-token rotation
		const refreshResponse = await testServer.restlessAgent
			.post('/mcp-oauth/token')
			.type('form')
			.send({
				grant_type: 'refresh_token',
				refresh_token: tokenResponse.body.refresh_token,
				client_id: clientId,
			});
		expect(refreshResponse.statusCode).toBe(200);
		expect(refreshResponse.body.access_token).toEqual(expect.any(String));
		expect(refreshResponse.body.access_token).not.toBe(tokenResponse.body.access_token);
		expect(await expiryDistance(refreshResponse.body.access_token)).toBeLessThan(5_000);
	});

	// A client that starts two authorization requests from one browser (a desktop
	// app that launches its bridge twice, or a user who retries) used to lose the
	// first one: both requests shared a single session cookie, so the approval
	// minted a code bound to the second request's PKCE challenge while the process
	// waiting on the callback held the first request's verifier.
	test('should keep two authorization requests from one browser independent', async () => {
		const { createHash, randomBytes } = await import('node:crypto');
		const pkcePair = () => {
			const verifier = randomBytes(32).toString('base64url');
			return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
		};
		const first = pkcePair();
		const second = pkcePair();

		const registerResponse = await testServer.restlessAgent.post('/mcp-oauth/register').send({
			client_name: 'Concurrent Flow Client',
			redirect_uris: ['https://example.com/callback'],
			grant_types: ['authorization_code'],
			token_endpoint_auth_method: 'none',
		});
		const clientId = registerResponse.body.client_id;

		// One browser, so one cookie jar for both authorization requests. Its own
		// agent, because the flow cookies outlive each request and the shared
		// agents are reused by every other test in this file.
		const browser = request.agent(testServer.app);
		const authorize = async (codeChallenge: string, state: string) => {
			const response = await browser.get('/mcp-oauth/authorize').query({
				client_id: clientId,
				redirect_uri: 'https://example.com/callback',
				response_type: 'code',
				code_challenge: codeChallenge,
				code_challenge_method: 'S256',
				state,
			});
			expect(response.statusCode).toBe(302);
			const flow = pendingFlowFrom(response);
			expect(flow.cookie).toBeDefined();
			return flow;
		};

		// Both requests are pending at once, each with its own flow id and cookie.
		const firstFlow = await authorize(first.challenge, 'state-first');
		const secondFlow = await authorize(second.challenge, 'state-second');
		expect(firstFlow.flowId).not.toBe(secondFlow.flowId);

		// The consent screen carries both cookies and asks for one flow by id.
		const consentAgent = testServer.authAgentFor(owner);
		consentAgent.jar.setCookie(firstFlow.cookie ?? '');
		consentAgent.jar.setCookie(secondFlow.cookie ?? '');

		const details = await consentAgent.get(`/consent/details?flow=${firstFlow.flowId}`);
		expect(details.body).toMatchObject({ data: { clientId } });

		// Approve the first request, granting exactly what its screen offered.
		const consentResponse = await consentAgent
			.post('/consent/approve')
			.send({ approved: true, scopes: details.body.data.scopes, flow: firstFlow.flowId });
		expect(consentResponse.body).toMatchObject({ data: { status: 'success' } });

		// The code carries the first request's state, and only the first request's
		// verifier redeems it.
		const redirectUrl = new URL(consentResponse.body.data.redirectUrl);
		expect(redirectUrl.searchParams.get('state')).toBe('state-first');
		const code = redirectUrl.searchParams.get('code');

		const exchange = async (codeVerifier: string) =>
			await testServer.restlessAgent.post('/mcp-oauth/token').type('form').send({
				grant_type: 'authorization_code',
				code: code!,
				client_id: clientId,
				code_verifier: codeVerifier,
				redirect_uri: 'https://example.com/callback',
			});

		const listener = watchFlowSteps();
		const wrongVerifier = await exchange(second.verifier);
		expect(wrongVerifier.statusCode).toBe(400);
		expect(wrongVerifier.body.error).toBe('invalid_grant');
		expect(listener).toHaveBeenCalledExactlyOnceWith({
			step: 'token',
			outcome: 'invalid_grant',
			resourceUrl: Container.get(McpProtectedResource).getResourceUrl(),
		});

		const rightVerifier = await exchange(first.verifier);
		expect(rightVerifier.body).toMatchObject({ access_token: expect.any(String) });
		expect(listener).toHaveBeenCalledTimes(2);

		// The second request survived the first one's approval and is still decidable.
		const secondConsent = await consentAgent
			.post('/consent/approve')
			.send({ approved: true, scopes: details.body.data.scopes, flow: secondFlow.flowId });
		expect(secondConsent.body).toMatchObject({ data: { status: 'success' } });
		expect(new URL(secondConsent.body.data.redirectUrl).searchParams.get('state')).toBe(
			'state-second',
		);
	});

	// Eviction depends on the browser offering its pending flow cookies back to
	// /authorize, which is a property of how the cookies are scoped, not of the
	// service. A mock request cannot show that: it is handed the cookies it is
	// asked about. So this drives a real cookie jar past the cap and reads the
	// result through the consent endpoint.
	test('should evict the oldest pending flow once a browser passes the cap', async () => {
		// Written straight to the table: the DCR endpoint is IP rate limited, and
		// this test is about pending flows rather than registration.
		const clientId = `pending-flow-cap-${randomUUID()}`;
		const clients = Container.get(DataSource).getRepository(OAuthClient);
		await clients.save({
			id: clientId,
			name: 'Pending Flow Cap Client',
			redirectUris: ['https://example.com/callback'],
			grantTypes: ['authorization_code'],
			tokenEndpointAuthMethod: 'none',
		});

		// One signed-in browser: no path prefix, so it reaches both the
		// /mcp-oauth/authorize routes and the /rest/consent ones out of one jar,
		// offering each the cookies that request's path is entitled to.
		const browser = request.agent(testServer.app);
		browser.jar.setCookie(
			`${AUTH_COOKIE_NAME}=${Container.get(AuthService).issueJWT(owner, owner.mfaEnabled, 'test-browser-id')}`,
		);

		const authorize = async (state: string) => {
			const response = await browser.get('/mcp-oauth/authorize').query({
				client_id: clientId,
				redirect_uri: 'https://example.com/callback',
				response_type: 'code',
				code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
				code_challenge_method: 'S256',
				state,
			});
			expect(response.statusCode).toBe(302);
			return pendingFlowFrom(response);
		};

		const flows = [];
		for (const state of ['first', 'second', 'third', 'fourth']) {
			flows.push(await authorize(state));
		}
		expect(new Set(flows.map((flow) => flow.flowId)).size).toBe(4);

		// The cap is three, so the fourth request pushed the first one out and the
		// browser no longer holds its cookie.
		const evicted = await browser.get(`/rest/consent/details?flow=${flows[0].flowId}`);
		expect(evicted.statusCode).toBe(400);

		// The three newest survived, each still readable under its own flow id.
		for (const flow of flows.slice(1)) {
			const details = await browser.get(`/rest/consent/details?flow=${flow.flowId}`);
			expect(details.body).toMatchObject({ data: { clientId } });
		}
	});
});

/** The sign-in and refresh requests of a client at one mount point of the OAuth endpoints. */
const oauthClientFlow = (basePath: string) => {
	/** Signs a public client in through authorize → consent → token. */
	const signIn = async () => {
		const { createHash, randomBytes } = await import('node:crypto');
		const codeVerifier = randomBytes(32).toString('base64url');
		const redirectUri = 'https://example.com/callback';

		// Written straight to the table: the registration endpoint is IP rate limited.
		const clientId = `public-client-${randomUUID()}`;
		await Container.get(DataSource)
			.getRepository(OAuthClient)
			.save({
				id: clientId,
				name: 'Public Client',
				redirectUris: [redirectUri],
				grantTypes: ['authorization_code', 'refresh_token'],
				tokenEndpointAuthMethod: 'none',
			});

		const authorizeResponse = await testServer.restlessAgent.get(`${basePath}/authorize`).query({
			client_id: clientId,
			redirect_uri: redirectUri,
			response_type: 'code',
			code_challenge: createHash('sha256').update(codeVerifier).digest('base64url'),
			code_challenge_method: 'S256',
			state: 'flow-state',
		});
		const { flowId, cookie } = pendingFlowFrom(authorizeResponse);

		const authAgent = testServer.authAgentFor(owner);
		authAgent.jar.setCookie(cookie ?? '');
		const details = await authAgent.get(`/consent/details?flow=${flowId}`);
		const consentResponse = await authAgent
			.post('/consent/approve')
			.send({ approved: true, scopes: details.body.data.scopes, flow: flowId });
		const code = new URL(consentResponse.body.data.redirectUrl).searchParams.get('code');

		const tokenResponse = await testServer.restlessAgent
			.post(`${basePath}/token`)
			.type('form')
			.send({
				grant_type: 'authorization_code',
				code: code!,
				client_id: clientId,
				code_verifier: codeVerifier,
				redirect_uri: redirectUri,
			});
		expect(tokenResponse.statusCode).toBe(200);
		const tokens: { access_token: string; refresh_token: string } = tokenResponse.body;
		return { clientId, tokens };
	};

	const refresh = async (clientId: string, refreshToken: string, clientSecret?: string) =>
		await testServer.restlessAgent
			.post(`${basePath}/token`)
			.type('form')
			.send({
				grant_type: 'refresh_token',
				refresh_token: refreshToken,
				client_id: clientId,
				...(clientSecret !== undefined && { client_secret: clientSecret }),
			});

	return { signIn, refresh };
};

/** Moves the rotation of a consumed refresh token into the past, so that its grace period is over. */
const moveRotationPastGracePeriod = async (refreshToken: string) => {
	const graceMs = Container.get(OAuthServerConfig).refreshTokenReuseGraceSeconds * 1000;
	await Container.get(DataSource)
		.getRepository(RefreshToken)
		.update({ token: refreshToken }, { consumedAt: Date.now() - graceMs - 30_000 });
};

const countRefreshTokens = async (clientId: string) =>
	await Container.get(DataSource).getRepository(RefreshToken).countBy({ clientId });

const countAccessTokens = async (clientId: string) =>
	await Container.get(DataSource).getRepository(AccessToken).countBy({ clientId });

const basePaths = ['/mcp-oauth', '/oauth'];

describe('Refresh token families', () => {
	const { signIn, refresh } = oauthClientFlow('/mcp-oauth');

	beforeEach(async () => {
		await mcpSettingsService.setEnabled(true);
	});

	afterEach(async () => {
		await mcpSettingsService.setEnabled(false);
	});

	const familyOf = async (token: string) => {
		const row = await Container.get(DataSource)
			.getRepository(RefreshToken)
			.findOneByOrFail({ token });
		return row.familyId;
	};

	test('should give each sign-in its own family', async () => {
		const first = await signIn();
		const second = await signIn();

		const [firstFamily, secondFamily] = await Promise.all([
			familyOf(first.tokens.refresh_token),
			familyOf(second.tokens.refresh_token),
		]);

		expect(firstFamily).toEqual(expect.any(String));
		expect(secondFamily).toEqual(expect.any(String));
		expect(firstFamily).not.toBe(secondFamily);
	});

	test('should keep the family on the refresh token that rotation issues', async () => {
		const { clientId, tokens } = await signIn();
		const familyBefore = await familyOf(tokens.refresh_token);

		const rotated = await refresh(clientId, tokens.refresh_token);

		expect(rotated.statusCode).toBe(200);
		expect(rotated.body.refresh_token).not.toBe(tokens.refresh_token);
		await expect(familyOf(rotated.body.refresh_token)).resolves.toBe(familyBefore);
	});
});

describe.each(basePaths)('Refresh token presented again by a public client (%s)', (basePath) => {
	const { signIn, refresh } = oauthClientFlow(basePath);

	beforeEach(async () => {
		await mcpSettingsService.setEnabled(true);
	});

	afterEach(async () => {
		await mcpSettingsService.setEnabled(false);
	});

	test('should answer with the current tokens within the grace period', async () => {
		const { clientId, tokens } = await signIn();
		const rotated = await refresh(clientId, tokens.refresh_token);
		expect(rotated.statusCode).toBe(200);

		const repeated = await refresh(clientId, tokens.refresh_token);

		expect(repeated.statusCode).toBe(200);
		expect(repeated.body).toMatchObject({
			access_token: expect.any(String),
			token_type: 'Bearer',
			refresh_token: rotated.body.refresh_token,
			scope: rotated.body.scope,
		});
		expect(repeated.body.access_token).not.toBe(rotated.body.access_token);
		expect((await refresh(clientId, rotated.body.refresh_token)).statusCode).toBe(200);
	});

	test('should end the sign-in after the grace period', async () => {
		const { clientId, tokens } = await signIn();
		const rotated = await refresh(clientId, tokens.refresh_token);
		expect(rotated.statusCode).toBe(200);
		await moveRotationPastGracePeriod(tokens.refresh_token);

		const repeated = await refresh(clientId, tokens.refresh_token);

		expect(repeated.statusCode).toBe(400);
		expect(repeated.body.error).toBe('invalid_grant');
		const successor = await refresh(clientId, rotated.body.refresh_token);
		expect(successor.statusCode).toBe(400);
		expect(successor.body.error).toBe('invalid_grant');
		await expect(countRefreshTokens(clientId)).resolves.toBe(0);
		await expect(countAccessTokens(clientId)).resolves.toBe(0);
	});

	test('should refuse a consumed refresh token that another client presents', async () => {
		const { clientId, tokens } = await signIn();
		const { clientId: otherClientId } = await signIn();
		const rotated = await refresh(clientId, tokens.refresh_token);
		expect(rotated.statusCode).toBe(200);

		const withinGracePeriod = await refresh(otherClientId, tokens.refresh_token);
		await moveRotationPastGracePeriod(tokens.refresh_token);
		const afterGracePeriod = await refresh(otherClientId, tokens.refresh_token);

		for (const response of [withinGracePeriod, afterGracePeriod]) {
			expect(response.statusCode).toBe(400);
			expect(response.body.error).toBe('invalid_grant');
		}
		// The consumed token and its successor.
		await expect(countRefreshTokens(clientId)).resolves.toBe(2);
		await expect(countRefreshTokens(otherClientId)).resolves.toBe(1);
		expect((await refresh(clientId, rotated.body.refresh_token)).statusCode).toBe(200);
	});
});

describe('POST /oauth/revoke with a refresh token', () => {
	const { signIn, refresh } = oauthClientFlow('/oauth');

	beforeEach(async () => {
		await mcpSettingsService.setEnabled(true);
	});

	afterEach(async () => {
		await mcpSettingsService.setEnabled(false);
	});

	const revoke = async (clientId: string, token: string, tokenTypeHint?: string) =>
		await testServer.restlessAgent
			.post('/oauth/revoke')
			.type('form')
			.send({
				token,
				client_id: clientId,
				...(tokenTypeHint !== undefined && { token_type_hint: tokenTypeHint }),
			});

	test.each<{ tokenState: 'unused' | 'consumed'; hint?: 'refresh_token' }>([
		{ tokenState: 'unused', hint: undefined },
		{ tokenState: 'unused', hint: 'refresh_token' },
		{ tokenState: 'consumed', hint: undefined },
		{ tokenState: 'consumed', hint: 'refresh_token' },
	])(
		'should revoke the whole sign-in when a refresh token is sent to the revocation endpoint ($tokenState token, token_type_hint: $hint)',
		async ({ tokenState, hint }) => {
			const { clientId, tokens } = await signIn();
			const rotated = await refresh(clientId, tokens.refresh_token);
			expect(rotated.statusCode).toBe(200);
			const token = tokenState === 'unused' ? rotated.body.refresh_token : tokens.refresh_token;

			const response = await revoke(clientId, token, hint);

			expect(response.statusCode).toBe(200);
			const successor = await refresh(clientId, rotated.body.refresh_token);
			expect(successor.statusCode).toBe(400);
			expect(successor.body.error).toBe('invalid_grant');
			await expect(countRefreshTokens(clientId)).resolves.toBe(0);
			await expect(countAccessTokens(clientId)).resolves.toBe(0);
		},
	);

	test('should keep the tokens when another client sends the refresh token', async () => {
		const { clientId, tokens } = await signIn();
		const { clientId: otherClientId } = await signIn();

		const response = await revoke(otherClientId, tokens.refresh_token);

		expect(response.statusCode).toBe(200);
		await expect(countRefreshTokens(clientId)).resolves.toBe(1);
		await expect(countAccessTokens(clientId)).resolves.toBe(1);
		await expect(countRefreshTokens(otherClientId)).resolves.toBe(1);
		expect((await refresh(clientId, tokens.refresh_token)).statusCode).toBe(200);
	});
});

describe('Refresh token presented again by a confidential client', () => {
	const { refresh } = oauthClientFlow('/oauth');
	const clientSecret = 'registered-client-secret';

	beforeEach(async () => {
		await mcpSettingsService.setEnabled(true);
	});

	afterEach(async () => {
		await mcpSettingsService.setEnabled(false);
	});

	/** Stores a client that authenticates with a secret, and one sign-in of the owner. */
	const signInConfidentialClient = async () => {
		const clientId = `confidential-client-${randomUUID()}`;
		await Container.get(DataSource)
			.getRepository(OAuthClient)
			.save({
				id: clientId,
				name: 'Confidential Client',
				redirectUris: ['https://example.com/callback'],
				grantTypes: ['authorization_code', 'refresh_token'],
				tokenEndpointAuthMethod: 'client_secret_post',
				clientSecret,
			});

		const tokenService = Container.get(OAuthTokenService);
		const pair = tokenService.generateTokenPair(owner.id, clientId, undefined, []);
		await tokenService.saveTokenPair(
			pair.accessToken,
			pair.refreshToken,
			clientId,
			owner.id,
			[],
			pair.audience,
		);
		return { clientId, refreshToken: pair.refreshToken };
	};

	test('should check the client secret before it handles a consumed refresh token', async () => {
		const { clientId, refreshToken } = await signInConfidentialClient();
		const rotated = await refresh(clientId, refreshToken, clientSecret);
		expect(rotated.statusCode).toBe(200);
		await moveRotationPastGracePeriod(refreshToken);

		const wrongSecret = await refresh(clientId, refreshToken, 'another-client-secret');

		expect(wrongSecret.statusCode).toBe(400);
		expect(wrongSecret.body.error).toBe('invalid_client');
		await expect(countRefreshTokens(clientId)).resolves.toBe(2);
		await expect(countAccessTokens(clientId)).resolves.toBe(2);

		const rightSecret = await refresh(clientId, refreshToken, clientSecret);

		expect(rightSecret.statusCode).toBe(400);
		expect(rightSecret.body.error).toBe('invalid_grant');
		await expect(countRefreshTokens(clientId)).resolves.toBe(0);
		await expect(countAccessTokens(clientId)).resolves.toBe(0);
	});

	test('should answer a confidential client with the current tokens within the grace period', async () => {
		const { clientId, refreshToken } = await signInConfidentialClient();
		const rotated = await refresh(clientId, refreshToken, clientSecret);
		expect(rotated.statusCode).toBe(200);

		const repeated = await refresh(clientId, refreshToken, clientSecret);

		expect(repeated.statusCode).toBe(200);
		expect(repeated.body.refresh_token).toBe(rotated.body.refresh_token);
		expect(repeated.body.access_token).not.toBe(rotated.body.access_token);
	});
});

describe('Neutral /oauth/* endpoint aliases', () => {
	beforeEach(async () => {
		await mcpSettingsService.setEnabled(true);
	});

	afterEach(async () => {
		await mcpSettingsService.setEnabled(false);
	});

	test('should register a client via /oauth/register identically to /mcp-oauth/register', async () => {
		const clientData = {
			client_name: 'Alias Client',
			redirect_uris: ['https://example.com/callback'],
			grant_types: ['authorization_code'],
			token_endpoint_auth_method: 'none',
		};

		const response = await testServer.restlessAgent.post('/oauth/register').send(clientData);

		expect(response.statusCode).toBe(201);
		expect(response.body.client_id).toBeDefined();
		expect(response.body.client_name).toBe('Alias Client');
	});

	test('should serve /oauth/token with the same error semantics as /mcp-oauth/token', async () => {
		const response = await testServer.restlessAgent.post('/oauth/token').send({
			grant_type: 'authorization_code',
			code: 'invalid-authorization-code',
			client_id: 'test-client',
			redirect_uri: 'https://example.com/callback',
			code_verifier: 'test-verifier',
		});

		expect(response.statusCode).toBeGreaterThanOrEqual(400);
		expect(response.body.error).toBeDefined();
	});

	test('should serve /oauth/authorize', async () => {
		const response = await testServer.restlessAgent.get('/oauth/authorize').query({
			client_id: 'test-client',
			redirect_uri: 'https://example.com/callback',
			response_type: 'code',
			code_challenge: 'challenge',
			code_challenge_method: 'S256',
		});

		expect([302, 400, 401, 403]).toContain(response.statusCode);
		expect(response.statusCode).not.toBe(404);
	});

	test('should serve /oauth/revoke', async () => {
		const response = await testServer.restlessAgent.post('/oauth/revoke').send({
			token: 'some-token',
			client_id: 'test-client',
		});

		expect(response.statusCode).toBeGreaterThanOrEqual(200);
		expect(response.statusCode).not.toBe(404);
	});

	test('should serve /oauth/* endpoints even when MCP access is disabled', async () => {
		await mcpSettingsService.setEnabled(false);

		const response = await testServer.restlessAgent.post('/oauth/register').send({
			client_name: 'Alias Client',
			redirect_uris: ['https://example.com/callback'],
			grant_types: ['authorization_code'],
			token_endpoint_auth_method: 'none',
		});

		expect(response.statusCode).toBe(201);
		expect(response.body.client_id).toBeDefined();
	});
});

describe('OAuth server decoupled from MCP access (IAM-798)', () => {
	beforeEach(async () => {
		// MCP access stays OFF for every test in this block: protecting a resource
		// with n8n OAuth must not depend on the instance MCP server being exposed.
		await mcpSettingsService.setEnabled(false);
	});

	test('should serve the authorization server metadata while MCP access is disabled', async () => {
		const response = await testServer.restlessAgent.get('/.well-known/oauth-authorization-server');

		expect(response.statusCode).toBe(200);
	});

	test('should stop advertising the instance MCP resource while MCP access is disabled', async () => {
		const response = await testServer.restlessAgent.get(
			'/.well-known/oauth-protected-resource/mcp-server/http',
		);

		expect(response.statusCode).toBe(404);
	});

	test('should keep the OAuth endpoints live but refuse authorization for the unavailable default resource', async () => {
		const { createHash, randomBytes } = await import('node:crypto');
		const codeVerifier = randomBytes(32).toString('base64url');
		const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');

		const registerResponse = await testServer.restlessAgent.post('/mcp-oauth/register').send({
			client_name: 'Decoupled Flow Client',
			redirect_uris: ['https://example.com/callback'],
			grant_types: ['authorization_code', 'refresh_token'],
			token_endpoint_auth_method: 'none',
		});
		expect(registerResponse.statusCode).toBe(201);

		// A request without an RFC 8707 resource indicator targets the default
		// resource — the instance MCP server, which is not being served here.
		// The flow fails at the authorization URL, before login or consent.
		const authorizeResponse = await testServer.restlessAgent.get('/mcp-oauth/authorize').query({
			client_id: registerResponse.body.client_id,
			redirect_uri: 'https://example.com/callback',
			response_type: 'code',
			code_challenge: codeChallenge,
			code_challenge_method: 'S256',
			state: 'decoupled-state',
		});
		expect(authorizeResponse.statusCode).toBe(400);
		expect(authorizeResponse.body).toEqual({
			error: 'invalid_target',
			error_description: 'Resource is not available for authorization',
		});
	});
});

describe('IP rate limit configuration', () => {
	const windowMs = 5 * 60 * 1000;

	let OAuthController: typeof OAuthControllerClass;

	beforeAll(async () => {
		({ OAuthController } = await import('../oauth.controller.js'));
	});

	test('applies the configured limits to the shared OAuth endpoints', () => {
		const config = Container.get(OAuthServerConfig);
		const limitsBySuffix: Array<[suffix: string, limit: number]> = [
			['/register', config.rateLimitRegister],
			['/authorize', config.rateLimitAuthorize],
			['/revoke', config.rateLimitRevoke],
		];

		for (const router of OAuthController.routers) {
			// The token endpoint has a limiter with its own key in its middlewares.
			if (router.path.endsWith('/token')) {
				expect(router.ipRateLimit).toBeUndefined();
				continue;
			}

			const match = limitsBySuffix.find(([suffix]) => router.path.endsWith(suffix));
			expect(match).toBeDefined();
			expect(router.ipRateLimit).toEqual({ limit: match![1], windowMs });
		}
	});

	// Without these parameters, the request validator answers before the SDK
	// handler and its rate limiter run.
	const authorizeParams = {
		response_type: 'code',
		code_challenge: 'test-challenge',
		code_challenge_method: 'S256',
	};

	test.each([
		['GET', '/mcp-oauth/authorize'],
		['POST', '/mcp-oauth/token'],
		['POST', '/mcp-oauth/revoke'],
		['POST', '/mcp-oauth/register'],
		['GET', '/oauth/authorize'],
		['POST', '/oauth/token'],
		['POST', '/oauth/revoke'],
		['POST', '/oauth/register'],
	])('does not apply an SDK rate limit to %s %s', async (method, path) => {
		const response =
			method === 'GET'
				? await testServer.restlessAgent.get(path).query(authorizeParams)
				: await testServer.restlessAgent.post(path).send({});

		expect(response.statusCode).not.toBe(404);
		expect(response.headers).not.toHaveProperty('ratelimit-policy');
	});

	test('does not cap authorization requests at the SDK default of 100', async () => {
		for (let attempt = 0; attempt <= 100; attempt++) {
			const response = await testServer.restlessAgent
				.get('/mcp-oauth/authorize')
				.query(authorizeParams);
			expect(response.statusCode).toBe(400);
		}
	});

	test.each([
		'metadata',
		'metadataOptions',
		'protectedResourceMetadata',
		'protectedResourceMetadataOptions',
		'defaultProtectedResourceMetadata',
		'defaultProtectedResourceMetadataOptions',
	])('applies the configured well-known limit to %s', (handlerName) => {
		const config = Container.get(OAuthServerConfig);
		const routeMetadata = Container.get(ControllerRegistryMetadata).getRouteMetadata(
			OAuthController as unknown as Controller,
			handlerName,
		);

		expect(routeMetadata.ipRateLimit).toEqual({ limit: config.rateLimitWellKnown, windowMs });
	});
});
