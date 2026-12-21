import { testDb } from '@n8n/backend-test-utils';
import type { User } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource, type Repository } from '@n8n/typeorm';

import { McpSettingsService } from '@/modules/mcp/mcp.settings.service';
import { JwtService, UrlService } from '@n8n/backend-services';
import { ProtectedResourceRegistry } from '@n8n/backend-services/auth';
import { createOwner, createMember } from '@test-integration/db/users';
import { setupTestServer } from '@test-integration/utils';

import { OAuthClient } from '../database/entities/oauth-client.entity';
import type { OAuthSessionPayload } from '../oauth-session.service';
import { sessionCookieFor, TEST_FLOW_ID } from './oauth-flow-test-utils';

// This suite starts backend modules and a database. The integration runner reuses
// the migrated SQLite template in CI.
const testServer = setupTestServer({ endpointGroups: ['mcp'], modules: ['oauth-server', 'mcp'] });

let owner: User;
let member: User;
let jwtService: JwtService;
let supportedScopes: string[];

const createSessionToken = (payload: OAuthSessionPayload): string => {
	return jwtService.sign('oauthSession', payload, { expiresIn: '10m' });
};
let oauthClientRepository: Repository<OAuthClient>;

beforeAll(async () => {
	// The suite drives resource-less consent, which targets the default protected
	// resource — the instance MCP server, which must be available to grant on.
	await Container.get(McpSettingsService).setEnabled(true);
	owner = await createOwner();
	member = await createMember();
	jwtService = Container.get(JwtService);
	oauthClientRepository = Container.get(DataSource).getRepository(OAuthClient);
	supportedScopes = Container.get(ProtectedResourceRegistry).getDefaultResource()?.scopes ?? [];
});

/**
 * Advertised scopes minus the ones this instance cannot actually grant.
 * `communityPackage:install` is advertised in discovery (which is
 * unauthenticated and describes what the resource supports) but withheld at
 * consent here, because the community-packages module is inactive in the test
 * instance so `install_community_node` would never register.
 */
const grantable = (scopes: string[]) =>
	scopes.filter((scope) => scope !== 'communityPackage:install');

afterEach(async () => {
	await testDb.truncate(['OAuthClient', 'AuthorizationCode', 'UserConsent']);
});

describe('GET /rest/consent/details', () => {
	test('should return consent details for valid session', async () => {
		const client = await oauthClientRepository.save({
			id: 'test-client-id',
			name: 'Test OAuth Client',
			redirectUris: ['https://example.com/callback'],
			grantTypes: ['authorization_code'],
			tokenEndpointAuthMethod: 'none',
		});

		const sessionPayload = {
			clientId: client.id,
			redirectUri: 'https://example.com/callback',
			codeChallenge: 'test-challenge',
			state: 'test-state',
		};

		const sessionToken = createSessionToken(sessionPayload);

		const response = await testServer
			.authAgentFor(owner)
			.get(`/consent/details?flow=${TEST_FLOW_ID}`)
			.set('Cookie', sessionCookieFor(TEST_FLOW_ID, sessionToken));

		expect(response.statusCode).toBe(200);
		expect(response.body.data).toEqual({
			clientName: 'Test OAuth Client',
			clientId: 'test-client-id',
			redirectUri: 'https://example.com/callback',
			scopes: grantable(supportedScopes),
			scopeTools: expect.objectContaining({
				'workflow:read': expect.arrayContaining(['search_workflows']),
			}),
			// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
			uiHints: { consentType: 'instance-mcp' },
			// EOF Experiment cleanup
			isFirstParty: false,
		});
	});

	test('should include the resource name when the session resource resolves', async () => {
		const client = await oauthClientRepository.save({
			id: 'resource-client-id',
			name: 'Test OAuth Client',
			redirectUris: ['https://example.com/callback'],
			grantTypes: ['authorization_code'],
			tokenEndpointAuthMethod: 'none',
		});

		const resourceUrl = 'https://n8n.example.com/mcp/named-workflow';
		Container.get(ProtectedResourceRegistry).register({
			surface: 'instance-mcp',
			id: 'test-named-resource',
			displayName: 'My Named Workflow',
			getResourceUrl: () => resourceUrl,
			getAudiences: () => [resourceUrl],
			authorize: async () => true,
			scopes: [],
		});

		const sessionToken = createSessionToken({
			clientId: client.id,
			redirectUri: 'https://example.com/callback',
			codeChallenge: 'test-challenge',
			state: 'test-state',
			resource: resourceUrl,
		});

		const response = await testServer
			.authAgentFor(owner)
			.get(`/consent/details?flow=${TEST_FLOW_ID}`)
			.set('Cookie', sessionCookieFor(TEST_FLOW_ID, sessionToken));

		expect(response.statusCode).toBe(200);
		expect(response.body.data).toEqual({
			clientName: 'Test OAuth Client',
			clientId: 'resource-client-id',
			resourceName: 'My Named Workflow',
			redirectUri: 'https://example.com/callback',
			scopes: [],
			isFirstParty: false,
		});
	});

	test('should return 422 and clear the session when the resource cannot be resolved', async () => {
		const client = await oauthClientRepository.save({
			id: 'unresolvable-client-id',
			name: 'Test OAuth Client',
			redirectUris: ['https://example.com/callback'],
			grantTypes: ['authorization_code'],
			tokenEndpointAuthMethod: 'none',
		});

		const sessionToken = createSessionToken({
			clientId: client.id,
			redirectUri: 'https://example.com/callback',
			codeChallenge: 'test-challenge',
			state: 'test-state',
			resource: 'https://n8n.example.com/mcp/does-not-exist',
		});

		const response = await testServer
			.authAgentFor(owner)
			.get(`/consent/details?flow=${TEST_FLOW_ID}`)
			.set('Cookie', sessionCookieFor(TEST_FLOW_ID, sessionToken));

		expect(response.statusCode).toBe(422);
		expect(response.body).toEqual({
			status: 'error',
			message: 'Authorization target is no longer available',
		});

		const setCookieHeader = response.headers['set-cookie'];
		expect(setCookieHeader).toBeDefined();
		expect(setCookieHeader[0]).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/);
	});

	test('should return 400 when session cookie is missing', async () => {
		const response = await testServer
			.authAgentFor(owner)
			.get(`/consent/details?flow=${TEST_FLOW_ID}`);

		expect(response.statusCode).toBeGreaterThanOrEqual(400);
		expect(response.body).toEqual({
			status: 'error',
			message: 'Invalid or expired authorization session',
		});
	});

	test('should return 400 when session token is invalid', async () => {
		const response = await testServer
			.authAgentFor(owner)
			.get(`/consent/details?flow=${TEST_FLOW_ID}`)
			.set('Cookie', sessionCookieFor(TEST_FLOW_ID, 'invalid-token'));

		expect(response.statusCode).toBeGreaterThanOrEqual(400);
		expect(response.body).toEqual({
			status: 'error',
			message: 'Invalid or expired authorization session',
		});
	});

	test('should return 400 when client does not exist', async () => {
		const sessionPayload = {
			clientId: 'non-existent-client',
			redirectUri: 'https://example.com/callback',
			codeChallenge: 'test-challenge',
			state: 'test-state',
		};

		const sessionToken = createSessionToken(sessionPayload);

		const response = await testServer
			.authAgentFor(owner)
			.get(`/consent/details?flow=${TEST_FLOW_ID}`)
			.set('Cookie', sessionCookieFor(TEST_FLOW_ID, sessionToken));

		expect(response.statusCode).toBeGreaterThanOrEqual(400);
		expect(response.body).toEqual({
			status: 'error',
			message: 'Invalid or expired authorization session',
		});
	});

	test('should clear session cookie on invalid token', async () => {
		const response = await testServer
			.authAgentFor(owner)
			.get(`/consent/details?flow=${TEST_FLOW_ID}`)
			.set('Cookie', sessionCookieFor(TEST_FLOW_ID, 'invalid-token'));

		expect(response.statusCode).toBeGreaterThanOrEqual(400);
		const setCookieHeader = response.headers['set-cookie'];
		expect(setCookieHeader).toBeDefined();
		expect(setCookieHeader[0]).toContain(sessionCookieFor(TEST_FLOW_ID, ''));
		expect(setCookieHeader[0]).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/);
	});

	test('should require authentication', async () => {
		const response = await testServer.authlessAgent.get(`/consent/details?flow=${TEST_FLOW_ID}`);

		expect(response.statusCode).toBe(401);
	});

	test('should work for different users', async () => {
		const client = await oauthClientRepository.save({
			id: 'test-client-id-2',
			name: 'Test Client 2',
			redirectUris: ['https://example.com/callback'],
			grantTypes: ['authorization_code'],
			tokenEndpointAuthMethod: 'none',
		});

		const sessionPayload = {
			clientId: client.id,
			redirectUri: 'https://example.com/callback',
			codeChallenge: 'test-challenge',
			state: 'test-state',
		};

		const sessionToken = createSessionToken(sessionPayload);

		const ownerResponse = await testServer
			.authAgentFor(owner)
			.get(`/consent/details?flow=${TEST_FLOW_ID}`)
			.set('Cookie', sessionCookieFor(TEST_FLOW_ID, sessionToken));

		expect(ownerResponse.statusCode).toBe(200);
		expect(ownerResponse.body.data.clientName).toBe('Test Client 2');

		const memberResponse = await testServer
			.authAgentFor(member)
			.get(`/consent/details?flow=${TEST_FLOW_ID}`)
			.set('Cookie', sessionCookieFor(TEST_FLOW_ID, sessionToken));

		expect(memberResponse.statusCode).toBe(200);
		expect(memberResponse.body.data.clientName).toBe('Test Client 2');
	});
});

describe('POST /rest/consent/approve', () => {
	let client: OAuthClient;
	let sessionToken: string;

	beforeEach(async () => {
		client = await oauthClientRepository.save({
			id: `test-client-${Date.now()}`,
			name: 'Test OAuth Client',
			redirectUris: ['https://example.com/callback'],
			grantTypes: ['authorization_code'],
			tokenEndpointAuthMethod: 'none',
		});

		const sessionPayload = {
			clientId: client.id,
			redirectUri: 'https://example.com/callback',
			codeChallenge: 'test-challenge-string-that-is-long-enough',
			state: 'test-state',
		};

		sessionToken = createSessionToken(sessionPayload);
	});

	test('should handle consent approval and return redirect URL with authorization code', async () => {
		const response = await testServer
			.authAgentFor(owner)
			.post('/consent/approve')
			.set('Cookie', sessionCookieFor(TEST_FLOW_ID, sessionToken))
			.send({ approved: true, scopes: ['workflow:read'], flow: TEST_FLOW_ID });

		expect(response.statusCode).toBe(200);
		expect(response.body.data).toEqual({
			status: 'success',
			redirectUrl: expect.stringContaining('https://example.com/callback?code='),
		});

		const redirectUrl = new URL(response.body.data.redirectUrl);
		expect(redirectUrl.searchParams.get('code')).toBeTruthy();
		expect(redirectUrl.searchParams.get('code')?.length).toBeGreaterThan(32);
		expect(redirectUrl.searchParams.get('state')).toBe('test-state');
		expect(redirectUrl.searchParams.get('iss')).toBe(
			Container.get(UrlService).getInstanceBaseUrl(),
		);
	});

	test('rejects a scope list with duplicates', async () => {
		const response = await testServer
			.authAgentFor(owner)
			.post('/consent/approve')
			.set('Cookie', sessionCookieFor(TEST_FLOW_ID, sessionToken))
			.send({ approved: true, scopes: ['workflow:read', 'workflow:read'], flow: TEST_FLOW_ID });

		expect(response.statusCode).toBe(400);
	});

	test('should handle consent denial and return error redirect URL', async () => {
		const response = await testServer
			.authAgentFor(owner)
			.post('/consent/approve')
			.set('Cookie', sessionCookieFor(TEST_FLOW_ID, sessionToken))
			.send({ approved: false, flow: TEST_FLOW_ID });

		expect(response.statusCode).toBe(200);
		expect(response.body.data).toEqual({
			status: 'success',
			redirectUrl: expect.stringContaining('https://example.com/callback?error=access_denied'),
		});

		const redirectUrl = new URL(response.body.data.redirectUrl);
		expect(redirectUrl.searchParams.get('error')).toBe('access_denied');
		expect(redirectUrl.searchParams.get('error_description')).toBeTruthy();
		expect(redirectUrl.searchParams.get('state')).toBe('test-state');
		expect(redirectUrl.searchParams.get('iss')).toBe(
			Container.get(UrlService).getInstanceBaseUrl(),
		);
	});

	test('should clear session cookie after processing consent', async () => {
		const response = await testServer
			.authAgentFor(owner)
			.post('/consent/approve')
			.set('Cookie', sessionCookieFor(TEST_FLOW_ID, sessionToken))
			.send({ approved: true, scopes: ['workflow:read'], flow: TEST_FLOW_ID });

		expect(response.statusCode).toBe(200);

		const setCookieHeader = response.headers['set-cookie'];
		expect(setCookieHeader).toBeDefined();
		expect(setCookieHeader[0]).toContain(sessionCookieFor(TEST_FLOW_ID, ''));
		expect(setCookieHeader[0]).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/);
	});

	test('should return 400 when approved field is missing', async () => {
		const response = await testServer
			.authAgentFor(owner)
			.post('/consent/approve')
			.set('Cookie', sessionCookieFor(TEST_FLOW_ID, sessionToken))
			.send({ flow: TEST_FLOW_ID });

		expect(response.statusCode).toBeGreaterThanOrEqual(400);
		expect(response.body).toMatchObject({
			code: 'invalid_type',
			expected: 'boolean',
			path: ['approved'],
		});
	});

	test('should return 400 when approved field is not boolean', async () => {
		const response = await testServer
			.authAgentFor(owner)
			.post('/consent/approve')
			.set('Cookie', sessionCookieFor(TEST_FLOW_ID, sessionToken))
			.send({ approved: 'yes', flow: TEST_FLOW_ID });

		expect(response.statusCode).toBeGreaterThanOrEqual(400);
		expect(response.body).toMatchObject({
			code: 'invalid_type',
			expected: 'boolean',
			path: ['approved'],
		});
	});

	test('should return 400 when session cookie is missing', async () => {
		const response = await testServer
			.authAgentFor(owner)
			.post('/consent/approve')
			.send({ approved: true, scopes: ['workflow:read'], flow: TEST_FLOW_ID });

		expect(response.statusCode).toBeGreaterThanOrEqual(400);
		expect(response.body).toEqual({
			status: 'error',
			message: 'Invalid or expired authorization session',
		});
	});

	test('should return 400 when session token is invalid', async () => {
		const response = await testServer
			.authAgentFor(owner)
			.post('/consent/approve')
			.set('Cookie', sessionCookieFor(TEST_FLOW_ID, 'invalid-token'))
			.send({ approved: true, scopes: ['workflow:read'], flow: TEST_FLOW_ID });

		expect(response.statusCode).toBeGreaterThanOrEqual(400);
		expect(response.body.status).toBe('error');
	});

	test('should clear session cookie even on error', async () => {
		const response = await testServer
			.authAgentFor(owner)
			.post('/consent/approve')
			.set('Cookie', sessionCookieFor(TEST_FLOW_ID, 'invalid-token'))
			.send({ approved: true, scopes: ['workflow:read'], flow: TEST_FLOW_ID });

		const setCookieHeader = response.headers['set-cookie'];
		expect(setCookieHeader).toBeDefined();
		expect(setCookieHeader[0]).toContain(sessionCookieFor(TEST_FLOW_ID, ''));
		expect(setCookieHeader[0]).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/);
	});

	test('should require authentication', async () => {
		const response = await testServer.authlessAgent
			.post('/consent/approve')
			.set('Cookie', sessionCookieFor(TEST_FLOW_ID, sessionToken))
			.send({ approved: true, scopes: ['workflow:read'], flow: TEST_FLOW_ID });

		expect(response.statusCode).toBe(401);
	});

	test('should create user consent record on approval', async () => {
		const response = await testServer
			.authAgentFor(owner)
			.post('/consent/approve')
			.set('Cookie', sessionCookieFor(TEST_FLOW_ID, sessionToken))
			.send({ approved: true, scopes: ['workflow:read'], flow: TEST_FLOW_ID });

		expect(response.statusCode).toBe(200);

		const { UserConsentRepository } = await import(
			'../database/repositories/oauth-user-consent.repository.js'
		);
		const userConsentRepository = Container.get(UserConsentRepository);
		const consent = await userConsentRepository.findOne({
			where: { userId: owner.id, clientId: client.id },
		});

		expect(consent).toBeDefined();
		expect(consent?.userId).toBe(owner.id);
		expect(consent?.clientId).toBe(client.id);
		expect(consent?.grantedAt).toBeDefined();
	});

	test('should not create user consent record on denial', async () => {
		const response = await testServer
			.authAgentFor(owner)
			.post('/consent/approve')
			.set('Cookie', sessionCookieFor(TEST_FLOW_ID, sessionToken))
			.send({ approved: false, flow: TEST_FLOW_ID });

		expect(response.statusCode).toBe(200);

		const { UserConsentRepository } = await import(
			'../database/repositories/oauth-user-consent.repository.js'
		);
		const userConsentRepository = Container.get(UserConsentRepository);
		const consent = await userConsentRepository.findOne({
			where: { userId: owner.id, clientId: client.id },
		});

		expect(consent).toBeNull();
	});

	test('should handle consent from different users', async () => {
		const ownerResponse = await testServer
			.authAgentFor(owner)
			.post('/consent/approve')
			.set('Cookie', sessionCookieFor(TEST_FLOW_ID, sessionToken))
			.send({ approved: true, scopes: ['workflow:read'], flow: TEST_FLOW_ID });

		expect(ownerResponse.statusCode).toBe(200);
		expect(ownerResponse.body.data.redirectUrl).toContain('code=');

		const newSessionToken = createSessionToken({
			clientId: client.id,
			redirectUri: 'https://example.com/callback',
			codeChallenge: 'test-challenge-string-that-is-long-enough',
			state: 'test-state-2',
		});

		const memberResponse = await testServer
			.authAgentFor(member)
			.post('/consent/approve')
			.set('Cookie', sessionCookieFor(TEST_FLOW_ID, newSessionToken))
			.send({ approved: false, flow: TEST_FLOW_ID });

		expect(memberResponse.statusCode).toBe(200);
		expect(memberResponse.body.data.redirectUrl).toContain('error=access_denied');
	});
});

describe('Consent Flow - End-to-End', () => {
	test('should complete full consent flow from details to approval', async () => {
		const client = await oauthClientRepository.save({
			id: 'e2e-test-client',
			name: 'End-to-End Test Client',
			redirectUris: ['https://example.com/callback'],
			grantTypes: ['authorization_code'],
			tokenEndpointAuthMethod: 'none',
		});

		const sessionPayload = {
			clientId: client.id,
			redirectUri: 'https://example.com/callback',
			codeChallenge: 'e2e-test-challenge-string-that-is-long-enough',
			state: 'e2e-state',
			// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
			resource: Container.get(ProtectedResourceRegistry).getDefaultResource()?.getResourceUrl(),
			// EOF Experiment cleanup
		};

		const sessionToken = createSessionToken(sessionPayload);

		const detailsResponse = await testServer
			.authAgentFor(owner)
			.get(`/consent/details?flow=${TEST_FLOW_ID}`)
			.set('Cookie', sessionCookieFor(TEST_FLOW_ID, sessionToken));

		expect(detailsResponse.statusCode).toBe(200);
		expect(detailsResponse.body.data.clientName).toBe('End-to-End Test Client');
		// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
		expect(detailsResponse.body.data.uiHints).toEqual({ consentType: 'instance-mcp' });
		// EOF Experiment cleanup

		const approvalResponse = await testServer
			.authAgentFor(owner)
			.post('/consent/approve')
			.set('Cookie', sessionCookieFor(TEST_FLOW_ID, sessionToken))
			.send({ approved: true, scopes: ['workflow:read'], flow: TEST_FLOW_ID });

		expect(approvalResponse.statusCode).toBe(200);
		expect(approvalResponse.body.data.status).toBe('success');
		expect(approvalResponse.body.data.redirectUrl).toContain('code=');
		expect(approvalResponse.body.data.redirectUrl).toContain('state=e2e-state');

		const setCookieHeader = approvalResponse.headers['set-cookie'];
		expect(setCookieHeader).toBeDefined();
		expect(setCookieHeader[0]).toContain(sessionCookieFor(TEST_FLOW_ID, ''));
		expect(setCookieHeader[0]).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/);
	});
});
