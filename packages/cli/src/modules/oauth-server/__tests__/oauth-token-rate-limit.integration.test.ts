vi.mock('@n8n/backend-common', async () => {
	const actual = await vi.importActual<typeof import('@n8n/backend-common')>('@n8n/backend-common');
	// The rate limits are active in production only.
	return { ...actual, inProduction: true };
});

import { testDb } from '@n8n/backend-test-utils';
import { Container } from '@n8n/di';
import { DataSource, type Repository } from '@n8n/typeorm';
import { createHash } from 'node:crypto';
import { v7 as uuidv7 } from 'uuid';

import { McpProtectedResource } from '@/modules/mcp/mcp-protected-resource';
import { createServiceAccountWithProject } from '@test-integration/db/users';
import { mcpEndpoints } from '@test-integration/endpoint-groups/mcp';
import { setupTestServer } from '@test-integration/utils';

import { OAuthClientCredential } from '../database/entities/oauth-client-credential.entity';
import { OAuthClient } from '../database/entities/oauth-client.entity';
import { OAuthServerConfig } from '../oauth-server.config';

const LIMIT = 3;
// The controller reads the limit when the module loads it.
Container.get(OAuthServerConfig).rateLimitToken = LIMIT;

/**
 * The rate limit of the token endpoint for the client-credentials grant. Every request of this
 * suite comes from one address. The limiter keeps its counts for the whole file, so each test
 * uses its own clients, and only the last test uses the counter of the address.
 */
const testServer = setupTestServer({
	modules: ['inbound-auth-core', 'oauth-server', 'mcp'],
	endpointGroups: [mcpEndpoints],
});

const FLAG = 'N8N_ENV_FEAT_SERVICE_ACCOUNTS';
const SECRET = 'secret-of-a-deploy-bot';

let clients: Repository<OAuthClient>;
let credentials: Repository<OAuthClientCredential>;
let resource: string;

/** A service account client with one credential for `SECRET`. Returns the client id. */
async function createServiceAccountClient() {
	const account = await createServiceAccountWithProject();
	const client = await clients.save(
		clients.create({
			id: uuidv7(),
			name: 'Deploy bot',
			redirectUris: [],
			grantTypes: ['client_credentials'],
			tokenEndpointAuthMethod: 'client_secret_basic',
			clientSecret: null,
			clientSecretExpiresAt: null,
			isFirstParty: false,
			serviceAccountId: account.id,
		}),
	);
	await credentials.save(
		credentials.create({
			id: uuidv7(),
			clientId: client.id,
			name: 'Secret',
			type: 'client_secret',
			verifier: createHash('sha256').update(SECRET).digest('hex'),
			expiresAt: null,
			createdById: null,
			lastUsedAt: null,
			revokedAt: null,
			revokedById: null,
		}),
	);
	return client.id;
}

const login = async (clientId: string, secret = SECRET) =>
	await testServer.restlessAgent
		.post('/oauth/token')
		.type('form')
		.auth(clientId, secret)
		.send({ grant_type: 'client_credentials', resource });

beforeAll(async () => {
	process.env[FLAG] = 'true';
	const dataSource = Container.get(DataSource);
	clients = dataSource.getRepository(OAuthClient);
	credentials = dataSource.getRepository(OAuthClientCredential);
	resource = Container.get(McpProtectedResource).getResourceUrl();
});

afterAll(async () => {
	delete process.env[FLAG];
	await testDb.truncate(['AccessToken', 'OAuthClientCredential', 'OAuthClient', 'User']);
});

describe('rate limit of the client-credentials grant', () => {
	test('lets many service accounts behind one address log in', async () => {
		for (let i = 0; i < LIMIT + 2; i++) {
			const response = await login(await createServiceAccountClient());

			expect(response.statusCode).toBe(200);
		}
	});

	test('limits the requests of one client, and counts a wrong secret', async () => {
		const clientId = await createServiceAccountClient();

		for (let i = 0; i < LIMIT; i++) {
			expect((await login(clientId, 'not-the-secret')).statusCode).toBe(401);
		}

		expect((await login(clientId)).statusCode).toBe(429);
	});

	test('does not let one client use the limit of another client', async () => {
		const busyClientId = await createServiceAccountClient();
		const otherClientId = await createServiceAccountClient();
		for (let i = 0; i < LIMIT; i++) {
			expect((await login(busyClientId)).statusCode).toBe(200);
		}
		expect((await login(busyClientId)).statusCode).toBe(429);

		const response = await login(otherClientId);

		expect(response.statusCode).toBe(200);
	});

	test('limits unknown client ids by address, and a service account keeps its own limit', async () => {
		const clientId = await createServiceAccountClient();

		for (let i = 0; i < LIMIT; i++) {
			expect((await login(`unknown-client-${i}`)).statusCode).toBe(401);
		}

		expect((await login('one-more-unknown-client')).statusCode).toBe(429);
		// The other grants share the counter of the address.
		const otherGrant = await testServer.restlessAgent.post('/oauth/token').type('form').send({
			grant_type: 'authorization_code',
			client_id: 'unknown-client',
			code: 'invalid-code',
			code_verifier: 'verifier',
		});
		expect(otherGrant.statusCode).toBe(429);
		expect((await login(clientId)).statusCode).toBe(200);
	});
});
