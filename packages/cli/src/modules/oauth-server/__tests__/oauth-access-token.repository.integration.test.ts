import { testDb, testModules } from '@n8n/backend-test-utils';
import type { ServiceAccount } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource, type Repository } from '@n8n/typeorm';
import { v7 as uuidv7 } from 'uuid';

import { createServiceAccountWithProject } from '@test-integration/db/users';

import { AccessToken } from '../database/entities/oauth-access-token.entity';
import { OAuthClientCredential } from '../database/entities/oauth-client-credential.entity';
import { OAuthClient } from '../database/entities/oauth-client.entity';
import { AccessTokenRepository } from '../database/repositories/oauth-access-token.repository';

const CLIENT_ID = 'client';

let clients: Repository<OAuthClient>;
let credentials: Repository<OAuthClientCredential>;
let accessTokens: Repository<AccessToken>;

let account: ServiceAccount;

async function createCredential(overrides: Partial<OAuthClientCredential> = {}) {
	return await credentials.save(
		credentials.create({
			id: uuidv7(),
			clientId: CLIENT_ID,
			name: 'Secret',
			type: 'client_secret',
			verifier: 'a-verifier',
			expiresAt: null,
			createdById: null,
			lastUsedAt: null,
			revokedAt: null,
			revokedById: null,
			...overrides,
		}),
	);
}

/** Stores a token row as a login does. A token of a person has no credential. */
async function issueToken(credentialId: string | null) {
	const token = `token-${uuidv7()}`;
	await accessTokens.insert({
		token,
		clientId: CLIENT_ID,
		userId: account.id,
		resource: 'https://n8n.example.com/api',
		credentialId,
	});
	return token;
}

const isActive = async (token: string) =>
	await Container.get(AccessTokenRepository).isActive(token, {});

beforeAll(async () => {
	await testModules.loadModules(['oauth-server']);
	await testDb.init();
	const dataSource = Container.get(DataSource);
	clients = dataSource.getRepository(OAuthClient);
	credentials = dataSource.getRepository(OAuthClientCredential);
	accessTokens = dataSource.getRepository(AccessToken);
});

beforeEach(async () => {
	account = await createServiceAccountWithProject();
	await clients.save(
		clients.create({
			id: CLIENT_ID,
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
});

afterEach(async () => {
	await testDb.truncate(['AccessToken', 'OAuthClientCredential', 'OAuthClient', 'User']);
});

afterAll(async () => {
	await testDb.terminate();
});

describe('an access token', () => {
	test('is not active without a row', async () => {
		expect(await isActive('no-such-token')).toBe(false);
	});

	test('is active without a credential', async () => {
		const token = await issueToken(null);

		expect(await isActive(token)).toBe(true);
	});

	test.each([
		['an active credential', true, {}],
		['a credential that expired after the login', true, { expiresAt: new Date(Date.now() - 1000) }],
		['a revoked credential', false, { revokedAt: new Date() }],
	])('of %s: active is %s', async (_, expected, overrides) => {
		const credential = await createCredential(overrides);
		const token = await issueToken(credential.id);

		expect(await isActive(token)).toBe(expected);
	});

	test('stays active when another credential of its client is revoked', async () => {
		const credential = await createCredential();
		await createCredential({ revokedAt: new Date() });
		const token = await issueToken(credential.id);

		expect(await isActive(token)).toBe(true);
	});
});
