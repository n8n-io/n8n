import { Logger } from '@n8n/backend-common';
import { CacheService, EventService, type OAuthDiscoveryClient } from '@n8n/backend-services';
import { testDb } from '@n8n/backend-test-utils';
import { type ServiceAccount, UserRepository } from '@n8n/db';
import type { ModuleInterface } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { ClaimMappingSchema, LocalAuthorizationServer } from '@n8n/inbound-auth';
import { DataSource, type Repository } from '@n8n/typeorm';
import { decode, type JwtPayload } from 'jsonwebtoken';
import { createHash } from 'node:crypto';
import { v7 as uuidv7 } from 'uuid';
import { mock } from 'vitest-mock-extended';

import { translateClaims } from '@/modules/inbound-auth-core/identity/external-identity';
import { PublicApiProtectedResource } from '@/modules/inbound-auth-core/public-api-protected-resource';
import { TrustedSourceDiscoveryService } from '@/modules/inbound-auth-core/trusted-source-discovery.service';
import { TrustedSourceDbStore } from '@/modules/inbound-auth-core/trusted-source.store';
import { McpProtectedResource } from '@/modules/mcp/mcp-protected-resource';
import { McpSettingsService } from '@/modules/mcp/mcp.settings.service';
import { createServiceAccountWithProject } from '@test-integration/db/users';
import { setupTestServer } from '@test-integration/utils';

import { AccessToken } from '../database/entities/oauth-access-token.entity';
import { OAuthClientCredential } from '../database/entities/oauth-client-credential.entity';
import { OAuthClient } from '../database/entities/oauth-client.entity';
import { RefreshToken } from '../database/entities/oauth-refresh-token.entity';
import { OAuthServerModule } from '../oauth-server.module';
import { OAuthTokenService } from '../oauth-token.service';

/**
 * The client-credentials grant, from the token request to the use of the token. Nothing is mocked
 * but the network: the token endpoint, the pipeline and the two surfaces are the real ones.
 */
const testServer = setupTestServer({
	// Use one listening socket so Supertest does not select a new port for each request.
	reuseServer: true,
	// Production order: the MCP middleware resolves the inbound-auth contracts when it is built.
	modules: ['inbound-auth-core', 'oauth-jwe', 'oauth-server', 'mcp'],
	endpointGroups: ['mcp', 'jwks', 'publicApi'],
});

const FLAG = 'N8N_ENV_FEAT_SERVICE_ACCOUNTS';
const ORIGINAL_FLAG = process.env[FLAG];
const SECRET = 'first-secret-of-the-deploy-bot';
const OTHER_SECRET = 'second-secret-of-the-deploy-bot';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

let clients: Repository<OAuthClient>;
let credentials: Repository<OAuthClientCredential>;
let accessTokens: Repository<AccessToken>;
let refreshTokens: Repository<RefreshToken>;

let publicApi: PublicApiProtectedResource;
let mcp: McpProtectedResource;
/** The scopes that the MCP server advertises. A feature can narrow `mcp.scopes`. */
let mcpScopes: string[];

let account: ServiceAccount;
let client: OAuthClient;

/** The client of `account`, as the management API registers it. */
async function createServiceAccountClient(serviceAccountId: string) {
	return await clients.save(
		clients.create({
			id: uuidv7(),
			name: 'Deploy bot',
			redirectUris: [],
			grantTypes: ['client_credentials'],
			tokenEndpointAuthMethod: 'client_secret_basic',
			clientSecret: null,
			clientSecretExpiresAt: null,
			isFirstParty: false,
			serviceAccountId,
		}),
	);
}

async function createCredential(secret: string, overrides: Partial<OAuthClientCredential> = {}) {
	return await credentials.save(
		credentials.create({
			id: uuidv7(),
			clientId: client.id,
			name: 'Secret',
			type: 'client_secret',
			verifier: sha256(secret),
			expiresAt: null,
			createdById: null,
			lastUsedAt: null,
			revokedAt: null,
			revokedById: null,
			...overrides,
		}),
	);
}

type TokenParams = { resource?: string; scope?: string };

/** A token request with the client id and the secret in the Basic header. */
const login = async (
	clientId: string,
	secret: string,
	params: TokenParams = { resource: publicApi.getResourceUrl() },
	path = '/oauth/token',
) =>
	await testServer.restlessAgent
		.post(path)
		.type('form')
		.auth(clientId, secret)
		.send({ grant_type: 'client_credentials', ...params });

const claimsOf = (accessToken: string) => decode(accessToken) as JwtPayload;

const probePublicApi = async (token: string) =>
	await testServer
		.publicApiAgentWithoutApiKey()
		.set('Authorization', `Bearer ${token}`)
		.get('/workflows');

/** GET answers 405 once the caller is authenticated. */
const probeMcp = async (token: string) =>
	await testServer.restlessAgent.get('/mcp-server/http').set('Authorization', `Bearer ${token}`);

const grantTypesInMetadata = async (): Promise<string[]> =>
	(await testServer.restlessAgent.get('/.well-known/oauth-authorization-server')).body
		.grant_types_supported;

beforeAll(async () => {
	const dataSource = Container.get(DataSource);
	clients = dataSource.getRepository(OAuthClient);
	credentials = dataSource.getRepository(OAuthClientCredential);
	accessTokens = dataSource.getRepository(AccessToken);
	refreshTokens = dataSource.getRepository(RefreshToken);
	publicApi = Container.get(PublicApiProtectedResource);
	mcp = Container.get(McpProtectedResource);

	await Container.get(CacheService).init();
	await Container.get(McpSettingsService).setEnabled(true);
	// The settings refresh can change which operations are available.
	mcpScopes = await mcp.getAdvertisedScopes();

	// The module seeded `n8n-internal` at init; discovery normally runs as a system task. Run it
	// once here, reading the local authorization server in process, never over HTTP.
	const offline = mock<OAuthDiscoveryClient>();
	const refused = new Error('discovery must not go over HTTP');
	offline.fetchOpenIdConfiguration.mockRejectedValue(refused);
	offline.fetchOAuth2ServerMetadata.mockRejectedValue(refused);
	offline.fetchJwks.mockRejectedValue(refused);
	await new TrustedSourceDiscoveryService(
		Container.get(Logger),
		Container.get(TrustedSourceDbStore),
		offline,
		Container.get(LocalAuthorizationServer),
		Container.get(EventService),
	).refresh('n8n-internal');
	await Container.get(CacheService).reset();
});

beforeEach(async () => {
	// Each test starts with the flag off, also when the environment of the run has it on.
	delete process.env[FLAG];
	account = await createServiceAccountWithProject();
	client = await createServiceAccountClient(account.id);
	await createCredential(SECRET);
});

afterAll(() => {
	if (ORIGINAL_FLAG === undefined) delete process.env[FLAG];
	else process.env[FLAG] = ORIGINAL_FLAG;
});

afterEach(async () => {
	await testDb.truncate([
		'AccessToken',
		'RefreshToken',
		'OAuthClientCredential',
		'OAuthClient',
		'User',
	]);
});

describe('with the feature flag off', () => {
	test('does not offer the grant to a service account with a valid secret', async () => {
		// In the body: the SDK handler that answers here does not read the Basic header.
		const response = await testServer.restlessAgent.post('/oauth/token').type('form').send({
			grant_type: 'client_credentials',
			client_id: client.id,
			client_secret: SECRET,
			resource: publicApi.getResourceUrl(),
		});

		// The other grants do not see the client of a service account, so the client is unknown.
		expect(response.statusCode).toBe(400);
		expect(response.body.error).toBe('invalid_client');
		expect(response.body).not.toHaveProperty('access_token');
		expect(await accessTokens.count()).toBe(0);
	});

	test('answers a client that is not of a service account as before', async () => {
		const registered = await clients.save(
			clients.create({
				id: uuidv7(),
				name: 'Registered client',
				redirectUris: ['https://example.com/callback'],
				grantTypes: ['authorization_code'],
				tokenEndpointAuthMethod: 'none',
				clientSecret: null,
				clientSecretExpiresAt: null,
				isFirstParty: false,
				serviceAccountId: null,
			}),
		);

		const response = await testServer.restlessAgent.post('/oauth/token').type('form').send({
			grant_type: 'client_credentials',
			client_id: registered.id,
			resource: publicApi.getResourceUrl(),
		});

		expect(response.statusCode).toBe(400);
		expect(response.body.error).toBe('unsupported_grant_type');
		expect(await accessTokens.count()).toBe(0);
	});

	test('does not list the grant in the metadata', async () => {
		expect(await grantTypesInMetadata()).toEqual(['authorization_code', 'refresh_token']);
	});
});

describe('with the feature flag on', () => {
	beforeEach(() => {
		process.env[FLAG] = 'true';
	});

	test('lists the grant in the metadata', async () => {
		expect(await grantTypesInMetadata()).toEqual([
			'authorization_code',
			'refresh_token',
			'client_credentials',
		]);
	});

	describe('a valid request', () => {
		test.each(['/oauth/token', '/mcp-oauth/token'])(
			'gets an access token for the named resource at %s',
			async (path) => {
				const resource = publicApi.getResourceUrl();

				const response = await login(client.id, SECRET, { resource }, path);

				expect(response.statusCode).toBe(200);
				expect(response.headers['cache-control']).toBe('no-store');
				expect(response.headers.pragma).toBe('no-cache');
				expect(response.body).toEqual({
					access_token: expect.any(String),
					token_type: 'Bearer',
					expires_in: 3600,
					scope: expect.any(String),
				});
				expect(claimsOf(response.body.access_token)).toMatchObject({
					sub: account.id,
					client_id: client.id,
					aud: resource,
					jti: expect.any(String),
					// The subject is not the client id, so this claim tells a resource server that no person is behind the token.
					gty: 'client-credentials',
				});
				// The stored expiry follows the `exp` claim. The two read the clock one after the other.
				const stored = await accessTokens.findOneByOrFail({ token: response.body.access_token });
				const expiry = claimsOf(response.body.access_token).exp! * 1000;
				expect(Math.abs(Number(stored.expiresAt) - expiry)).toBeLessThan(5_000);
			},
		);

		test('can send the client id and the secret in the body', async () => {
			const response = await testServer.restlessAgent.post('/oauth/token').type('form').send({
				grant_type: 'client_credentials',
				client_id: client.id,
				client_secret: SECRET,
				resource: publicApi.getResourceUrl(),
			});

			expect(response.statusCode).toBe(200);
			expect(claimsOf(response.body.access_token).sub).toBe(account.id);
		});

		test('gets no refresh token', async () => {
			const response = await login(client.id, SECRET);

			expect(response.statusCode).toBe(200);
			expect(response.body).not.toHaveProperty('refresh_token');
			expect(await refreshTokens.count()).toBe(0);
		});

		test('gets a token that a trusted source reads as the token of a service', async () => {
			const response = await login(client.id, SECRET);

			// The default claim mapping, with the kind read, as for a source with the feature on.
			const identity = await translateClaims(
				claimsOf(response.body.access_token),
				ClaimMappingSchema.parse({}),
				Container.get(Logger),
				true,
			);

			expect(identity).toMatchObject({
				ok: true,
				value: { kind: 'service', subject: account.id, clientId: client.id },
			});
		});

		test('gets a new token id for each login', async () => {
			const first = await login(client.id, SECRET);
			const second = await login(client.id, SECRET);

			expect(first.statusCode).toBe(200);
			expect(second.statusCode).toBe(200);
			expect(claimsOf(second.body.access_token).jti).not.toBe(
				claimsOf(first.body.access_token).jti,
			);
			expect(await accessTokens.count()).toBe(2);
		});

		test('can use a secret with colons in the Basic header', async () => {
			await createCredential('a:secret:with:colons');

			const response = await login(client.id, 'a:secret:with:colons');

			expect(response.statusCode).toBe(200);
		});

		test('can use a credential that expires in the future', async () => {
			await credentials.update(
				{ clientId: client.id },
				{ expiresAt: new Date(Date.now() + 60_000) },
			);

			const response = await login(client.id, SECRET);

			expect(response.statusCode).toBe(200);
		});

		test('can use each of several active credentials, and the login records the one it used', async () => {
			const [first] = await credentials.findBy({ clientId: client.id });
			const second = await createCredential(OTHER_SECRET);

			const withSecond = await login(client.id, OTHER_SECRET);

			expect(withSecond.statusCode).toBe(200);
			expect(
				await accessTokens.findOneByOrFail({ token: withSecond.body.access_token }),
			).toMatchObject({ credentialId: second.id });
			expect((await credentials.findOneByOrFail({ id: second.id })).lastUsedAt).toBeInstanceOf(
				Date,
			);
			expect((await credentials.findOneByOrFail({ id: first.id })).lastUsedAt).toBeNull();

			const withFirst = await login(client.id, SECRET);

			expect(withFirst.statusCode).toBe(200);
			expect(
				await accessTokens.findOneByOrFail({ token: withFirst.body.access_token }),
			).toMatchObject({ credentialId: first.id });
			expect((await credentials.findOneByOrFail({ id: first.id })).lastUsedAt).toBeInstanceOf(Date);
		});
	});

	describe('a request that mixes or repeats its fields', () => {
		const expectInvalidRequest = async (response: Awaited<ReturnType<typeof login>>) => {
			expect(response.statusCode).toBe(400);
			expect(response.body.error).toBe('invalid_request');
			expect(await accessTokens.count()).toBe(0);
		};

		test('is refused when it uses the Basic header and a secret in the body', async () => {
			await expectInvalidRequest(
				await testServer.restlessAgent
					.post('/oauth/token')
					.type('form')
					.auth(client.id, SECRET)
					.send({
						grant_type: 'client_credentials',
						client_secret: SECRET,
						resource: publicApi.getResourceUrl(),
					}),
			);
		});

		test('is refused when the client id in the body differs from the Basic header', async () => {
			await expectInvalidRequest(
				await testServer.restlessAgent
					.post('/oauth/token')
					.type('form')
					.auth(client.id, SECRET)
					.send({
						grant_type: 'client_credentials',
						client_id: 'another-client',
						resource: publicApi.getResourceUrl(),
					}),
			);
		});

		test('can repeat the client id of the Basic header in the body', async () => {
			const response = await testServer.restlessAgent
				.post('/oauth/token')
				.type('form')
				.auth(client.id, SECRET)
				.send({
					grant_type: 'client_credentials',
					client_id: client.id,
					resource: publicApi.getResourceUrl(),
				});

			expect(response.statusCode).toBe(200);
		});

		test('is refused when a field is there two times', async () => {
			const resource = encodeURIComponent(publicApi.getResourceUrl());

			await expectInvalidRequest(
				await testServer.restlessAgent
					.post('/oauth/token')
					.type('form')
					.send(
						`grant_type=client_credentials&client_id=${client.id}&client_id=${client.id}&client_secret=${SECRET}&resource=${resource}`,
					),
			);
		});

		test('gets no token with the GET method', async () => {
			const response = await testServer.restlessAgent.get('/oauth/token').type('form').send({
				grant_type: 'client_credentials',
				client_id: client.id,
				client_secret: SECRET,
				resource: publicApi.getResourceUrl(),
			});

			expect(response.statusCode).toBe(405);
			expect(await accessTokens.count()).toBe(0);
		});
	});

	describe('a request that does not authenticate', () => {
		/** The same body for each reason, so that a caller cannot tell the reasons apart. */
		const expectRefusal = async (response: Awaited<ReturnType<typeof login>>) => {
			expect(response.statusCode).toBe(401);
			expect(response.body).toEqual({
				error: 'invalid_client',
				error_description: 'Client authentication failed',
			});
			expect(await accessTokens.count()).toBe(0);
			return response;
		};

		const expectRefused = async (clientId: string, secret: string, params?: TokenParams) =>
			await expectRefusal(await login(clientId, secret, params));

		test('is refused for a wrong secret, with a Basic challenge', async () => {
			const response = await expectRefused(client.id, 'not-the-secret');

			expect(response.headers['www-authenticate']).toMatch(/^Basic/);
			const [credential] = await credentials.findBy({ clientId: client.id });
			expect(credential.lastUsedAt).toBeNull();
		});

		test('is refused for a revoked credential', async () => {
			await credentials.update({ clientId: client.id }, { revokedAt: new Date() });

			await expectRefused(client.id, SECRET);
		});

		test('is refused for an expired credential', async () => {
			await credentials.update({ clientId: client.id }, { expiresAt: new Date(Date.now() - 1000) });

			await expectRefused(client.id, SECRET);
		});

		test('is refused for a disabled account', async () => {
			await Container.get(UserRepository).update({ id: account.id }, { disabled: true });

			await expectRefused(client.id, SECRET);
		});

		test('is refused for an unknown client id', async () => {
			await expectRefused('no-such-client', SECRET);
		});

		test('is refused for the secret of another client', async () => {
			const otherAccount = await createServiceAccountWithProject();
			const otherClient = await createServiceAccountClient(otherAccount.id);
			await createCredential(OTHER_SECRET, { clientId: otherClient.id });

			await expectRefused(client.id, OTHER_SECRET);
		});

		test('is refused for a service account client without the grant type', async () => {
			await clients.update({ id: client.id }, { grantTypes: ['authorization_code'] });

			await expectRefused(client.id, SECRET);
		});

		test.each([{}, { resource: 'https://unknown.example/api/v1' }])(
			'is refused for a wrong secret before the resource %j is checked',
			async (params) => {
				await expectRefused(client.id, 'not-the-secret', params);
			},
		);

		test('is refused for a disabled account before the resource is checked', async () => {
			await Container.get(UserRepository).update({ id: account.id }, { disabled: true });

			await expectRefused(client.id, SECRET, { resource: 'https://unknown.example/api/v1' });
		});

		test('gets no Basic challenge when the secret came in the body', async () => {
			const response = await expectRefusal(
				await testServer.restlessAgent.post('/oauth/token').type('form').send({
					grant_type: 'client_credentials',
					client_id: client.id,
					client_secret: 'not-the-secret',
					resource: publicApi.getResourceUrl(),
				}),
			);

			expect(response.headers).not.toHaveProperty('www-authenticate');
		});

		test('gets a Basic challenge for a Basic header without a secret', async () => {
			const response = await expectRefused(client.id, '');

			expect(response.headers['www-authenticate']).toMatch(/^Basic/);
		});

		test('is refused for a client that no service account owns', async () => {
			const registered = await clients.save(
				clients.create({
					id: uuidv7(),
					name: 'Registered client',
					redirectUris: ['https://example.com/callback'],
					grantTypes: ['client_credentials'],
					tokenEndpointAuthMethod: 'client_secret_basic',
					clientSecret: SECRET,
					clientSecretExpiresAt: null,
					isFirstParty: false,
					serviceAccountId: null,
				}),
			);
			// With a matching credential, so that only the missing owner can refuse the request.
			await createCredential(SECRET, { clientId: registered.id });

			await expectRefused(registered.id, SECRET);
		});
	});

	describe('the resource', () => {
		test('is required', async () => {
			const response = await login(client.id, SECRET, {});

			expect(response.statusCode).toBe(400);
			expect(response.body.error).toBe('invalid_target');
			expect(await accessTokens.count()).toBe(0);
		});

		test('must be a resource of this instance', async () => {
			const response = await login(client.id, SECRET, {
				resource: 'https://unknown.example/api/v1',
			});

			expect(response.statusCode).toBe(400);
			expect(response.body.error).toBe('invalid_target');
			expect(await accessTokens.count()).toBe(0);
		});

		test('gives the token the resource URL of the instance, not the spelling of the request', async () => {
			const resource = publicApi.getResourceUrl();

			const { body } = await login(client.id, SECRET, { resource: `${resource}/` });

			expect(claimsOf(body.access_token).aud).toBe(resource);
			expect((await probePublicApi(body.access_token)).statusCode).toBe(200);
		});

		test('limits a Public API token to the Public API', async () => {
			const { body } = await login(client.id, SECRET, { resource: publicApi.getResourceUrl() });

			expect((await probePublicApi(body.access_token)).statusCode).toBe(200);
			expect((await probeMcp(body.access_token)).statusCode).toBe(401);
		});

		test('limits an MCP server token to the MCP server', async () => {
			const { body } = await login(client.id, SECRET, { resource: mcp.getResourceUrl() });

			expect((await probeMcp(body.access_token)).statusCode).toBe(405);
			expect((await probePublicApi(body.access_token)).statusCode).toBe(401);
		});
	});

	describe('the scopes', () => {
		test('default to every scope of the resource', async () => {
			const response = await login(client.id, SECRET, { resource: mcp.getResourceUrl() });

			expect(response.statusCode).toBe(200);
			expect(response.body.scope.split(' ').sort()).toEqual([...mcpScopes].sort());
			expect(claimsOf(response.body.access_token).scope).toBe(response.body.scope);
		});

		test('are the requested ones when the resource has them', async () => {
			const [scope] = mcpScopes;

			const response = await login(client.id, SECRET, { resource: mcp.getResourceUrl(), scope });

			expect(response.statusCode).toBe(200);
			expect(response.body.scope).toBe(scope);
			expect(claimsOf(response.body.access_token).scope).toBe(scope);
		});

		test('default to every scope of the resource when the parameter is blank', async () => {
			const response = await login(client.id, SECRET, {
				resource: mcp.getResourceUrl(),
				scope: ' ',
			});

			expect(response.statusCode).toBe(200);
			expect(response.body.scope.split(' ').sort()).toEqual([...mcpScopes].sort());
		});

		test('appear one time each in the token', async () => {
			const [scope] = mcpScopes;

			const response = await login(client.id, SECRET, {
				resource: mcp.getResourceUrl(),
				scope: `${scope} ${scope}`,
			});

			expect(response.statusCode).toBe(200);
			expect(response.body.scope).toBe(scope);
			expect(claimsOf(response.body.access_token).scope).toBe(scope);
		});

		test('are refused when the resource does not have one of them', async () => {
			const response = await login(client.id, SECRET, {
				resource: mcp.getResourceUrl(),
				scope: `${mcpScopes[0]} not:a-scope`,
			});

			expect(response.statusCode).toBe(400);
			expect(response.body.error).toBe('invalid_scope');
			expect(await accessTokens.count()).toBe(0);
		});
	});

	describe('a token that is already issued', () => {
		const tokenOf = async (secret: string): Promise<string> =>
			(await login(client.id, secret)).body.access_token;

		test('stops when its credential is revoked, and the token of another credential keeps working', async () => {
			const [first] = await credentials.findBy({ clientId: client.id });
			await createCredential(OTHER_SECRET);
			const ofFirst = await tokenOf(SECRET);
			const ofSecond = await tokenOf(OTHER_SECRET);
			expect((await probePublicApi(ofFirst)).statusCode).toBe(200);
			expect((await probePublicApi(ofSecond)).statusCode).toBe(200);

			await credentials.update({ id: first.id }, { revokedAt: new Date() });

			expect((await probePublicApi(ofFirst)).statusCode).toBe(401);
			expect((await probePublicApi(ofSecond)).statusCode).toBe(200);
		});

		// Dynamic credentials verify a token without the pipeline of the surfaces.
		test('stops for the verifier of dynamic credentials when its credential is revoked', async () => {
			const token = await tokenOf(SECRET);
			const verify = async () =>
				await Container.get(OAuthTokenService).verifyOAuthAccessToken(
					token,
					publicApi.getResourceUrl(),
				);
			expect((await verify()).user?.id).toBe(account.id);

			await credentials.update({ clientId: client.id }, { revokedAt: new Date() });

			expect((await verify()).context?.reason).toBe('token_not_found_in_db');
		});

		test('stops when its account is disabled', async () => {
			const token = await tokenOf(SECRET);
			expect((await probePublicApi(token)).statusCode).toBe(200);

			await Container.get(UserRepository).update({ id: account.id }, { disabled: true });

			expect((await probePublicApi(token)).statusCode).toBe(401);
		});
	});

	describe('the audit events', () => {
		const SUCCEEDED = 'service-account-login-succeeded';
		const FAILED = 'service-account-login-failed';

		const eventService = () => Container.get(EventService);

		/** The payloads of one event. The name is a plain string: an unknown event must not match. */
		const emitted = (name: string) =>
			vi
				.mocked(eventService().emit)
				.mock.calls.filter(([event]) => (event as string) === name)
				.map(([, payload]) => payload);

		beforeEach(() => {
			vi.spyOn(eventService(), 'emit');
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		describe('of a request that uses the token', () => {
			const CREATED = 'workflow-created';

			const createWorkflow = async (token: string) =>
				await testServer
					.publicApiAgentWithoutApiKey()
					.set('Authorization', `Bearer ${token}`)
					.post('/workflows')
					.send({ name: 'Deploy', nodes: [], connections: {}, settings: { executionOrder: 'v1' } });

			const loginIdsOf = (name: string) =>
				emitted(name).map((payload) => (payload as { loginId?: string }).loginId);

			const loginsOf = (name: string) =>
				emitted(name).map((payload) => {
					const { loginId, loginSourceId } = payload as {
						loginId?: string;
						loginSourceId?: string;
					};
					return { loginId, loginSourceId };
				});

			test('name the login and its trusted source as the login event names them', async () => {
				const { body } = await login(client.id, SECRET);

				expect((await createWorkflow(body.access_token)).statusCode).toBe(200);

				const expected = {
					loginId: claimsOf(body.access_token).jti,
					loginSourceId: 'n8n-internal',
				};
				expect(loginsOf(SUCCEEDED)).toEqual([expected]);
				expect(loginsOf(CREATED)).toEqual([expected]);
			});

			test('name the login with the id of the token, the same for each request', async () => {
				const { body } = await login(client.id, SECRET);
				const tokenId = claimsOf(body.access_token).jti;

				expect((await createWorkflow(body.access_token)).statusCode).toBe(200);
				expect((await createWorkflow(body.access_token)).statusCode).toBe(200);

				expect(loginIdsOf(SUCCEEDED)).toEqual([tokenId]);
				expect(loginIdsOf(CREATED)).toEqual([tokenId, tokenId]);
			});

			test('name a different login for the token of a second login', async () => {
				const first = (await login(client.id, SECRET)).body.access_token;
				const second = (await login(client.id, SECRET)).body.access_token;

				expect((await createWorkflow(first)).statusCode).toBe(200);
				expect((await createWorkflow(second)).statusCode).toBe(200);

				const [firstLogin, secondLogin] = loginIdsOf(CREATED);
				expect(firstLogin).toBe(claimsOf(first).jti);
				expect(secondLogin).toBe(claimsOf(second).jti);
				expect(firstLogin).not.toBe(secondLogin);
			});
		});

		describe('of a request that a surface admits', () => {
			const ACCEPTED = 'service-account-request-accepted';

			test.each<
				[surface: string, resourceOf: () => string, probe: typeof probePublicApi, status: number]
			>([
				['public-api', () => publicApi.getResourceUrl(), probePublicApi, 200],
				['instance-mcp', () => mcp.getResourceUrl(), probeMcp, 405],
			])(
				'name the service account and the surface %s',
				async (surface, resourceOf, probe, status) => {
					const { body } = await login(client.id, SECRET, { resource: resourceOf() });

					expect((await probe(body.access_token)).statusCode).toBe(status);

					expect(emitted(ACCEPTED)).toEqual([{ serviceAccountId: account.id, surface }]);
				},
			);

			test('record nothing for the surface that refuses the token', async () => {
				const { body } = await login(client.id, SECRET, { resource: publicApi.getResourceUrl() });

				expect((await probeMcp(body.access_token)).statusCode).toBe(401);
				expect((await probePublicApi(body.access_token)).statusCode).toBe(200);

				// One event only: the MCP server refused the token, the Public API admitted it.
				expect(emitted(ACCEPTED)).toEqual([
					{ serviceAccountId: account.id, surface: 'public-api' },
				]);
			});

			test('name the caller as a service account on the Public API call event', async () => {
				const { body } = await login(client.id, SECRET);

				expect((await probePublicApi(body.access_token)).statusCode).toBe(200);

				// The event fires after the response is sent.
				await vi.waitFor(() =>
					expect(emitted('public-api-invoked')).toEqual([
						expect.objectContaining({ userId: account.id, userKind: 'service' }),
					]),
				);
			});
		});

		test('record a successful login with the client, the credential, the login id and the resource', async () => {
			const [credential] = await credentials.findBy({ clientId: client.id });

			const { body } = await login(client.id, SECRET);

			expect(emitted(SUCCEEDED)).toEqual([
				expect.objectContaining({
					serviceAccountId: account.id,
					clientId: client.id,
					credentialId: credential.id,
					loginId: claimsOf(body.access_token).jti,
					resource: publicApi.getResourceUrl(),
					surface: 'public-api',
					clientIp: expect.any(String),
				}),
			]);
			expect(emitted(FAILED)).toEqual([]);
		});

		test.each<[reason: string, attempt: () => Promise<unknown>]>([
			['wrong-secret', async () => await login(client.id, 'not-the-secret')],
			[
				'credential-revoked',
				async () => {
					await credentials.update({ clientId: client.id }, { revokedAt: new Date() });
					return await login(client.id, SECRET);
				},
			],
			[
				'credential-expired',
				async () => {
					await credentials.update(
						{ clientId: client.id },
						{ expiresAt: new Date(Date.now() - 1000) },
					);
					return await login(client.id, SECRET);
				},
			],
			[
				'account-disabled',
				async () => {
					await Container.get(UserRepository).update({ id: account.id }, { disabled: true });
					return await login(client.id, SECRET);
				},
			],
			[
				'invalid-target',
				async () => await login(client.id, SECRET, { resource: 'https://unknown.example/api/v1' }),
			],
			[
				'invalid-scope',
				async () =>
					await login(client.id, SECRET, { resource: mcp.getResourceUrl(), scope: 'not:a-scope' }),
			],
			[
				'grant-not-allowed',
				async () => {
					await clients.update({ id: client.id }, { grantTypes: ['authorization_code'] });
					return await login(client.id, SECRET);
				},
			],
		])('record a failed login with the client and the reason %s', async (reason, attempt) => {
			await attempt();

			expect(emitted(FAILED)).toEqual([
				expect.objectContaining({
					serviceAccountId: account.id,
					clientId: client.id,
					reason,
					clientIp: expect.any(String),
				}),
			]);
			expect(emitted(SUCCEEDED)).toEqual([]);
		});

		test('record nothing for a client id that no service account owns', async () => {
			const registered = await clients.save(
				clients.create({
					id: uuidv7(),
					name: 'Registered client',
					redirectUris: ['https://example.com/callback'],
					grantTypes: ['client_credentials'],
					tokenEndpointAuthMethod: 'client_secret_basic',
					clientSecret: SECRET,
					clientSecretExpiresAt: null,
					isFirstParty: false,
					serviceAccountId: null,
				}),
			);

			await login('no-such-client', SECRET);
			await login(registered.id, SECRET);

			expect(emitted(FAILED)).toEqual([]);
			expect(emitted(SUCCEEDED)).toEqual([]);
		});

		test('hold no secret and no token', async () => {
			const { body } = await login(client.id, SECRET);
			await login(client.id, 'not-the-secret');

			const payloads = [...emitted(SUCCEEDED), ...emitted(FAILED)];
			expect(payloads).toHaveLength(2);
			const text = JSON.stringify(payloads);
			expect(text).not.toContain(SECRET);
			expect(text).not.toContain('not-the-secret');
			expect(text).not.toContain(body.access_token);
		});
	});

	describe('the cleanup of expired tokens', () => {
		const HOUR = 60 * 60 * 1000;

		/** Runs the system tasks that the module registers, one time, as the scheduler does. */
		const runCleanup = async () => {
			const module: ModuleInterface = new OAuthServerModule();
			const taskClasses = (await module.systemTasks?.()) ?? [];
			for (const taskClass of taskClasses) {
				await Container.get(taskClass).run(new AbortController().signal);
			}
		};

		const advance = (milliseconds: number) => vi.setSystemTime(Date.now() + milliseconds);

		beforeEach(() => {
			// A whole second: the `exp` claim of a token has no milliseconds.
			vi.useFakeTimers({ toFake: ['Date'], now: Math.floor(Date.now() / 1000) * 1000 });
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		test('removes the token of an earlier login and keeps the token of the last login working', async () => {
			await login(client.id, SECRET);
			advance(2 * HOUR + 1000);
			const last: string = (await login(client.id, SECRET)).body.access_token;

			await runCleanup();

			expect((await probePublicApi(last)).statusCode).toBe(200);
			expect((await accessTokens.find()).map(({ token }) => token)).toEqual([last]);
		});

		test('holds a constant number of tokens for an account that logs in every hour', async () => {
			const stored: number[] = [];

			for (let round = 0; round < 6; round++) {
				await login(client.id, SECRET);
				advance(HOUR / 2);
				await runCleanup();
				stored.push(await accessTokens.count());
				advance(HOUR / 2);
			}

			expect(stored).toEqual([1, 2, 2, 2, 2, 2]);
		});
	});

	test('a client cannot register itself for the grant', async () => {
		const response = await testServer.restlessAgent.post('/oauth/register').send({
			client_name: 'Self-registered client',
			redirect_uris: ['https://example.com/callback'],
			grant_types: ['client_credentials'],
			token_endpoint_auth_method: 'client_secret_basic',
		});

		expect(response.statusCode).toBeGreaterThanOrEqual(400);
		expect(await clients.countBy({ name: 'Self-registered client' })).toBe(0);
	});
});
