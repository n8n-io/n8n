import { testDb, testModules } from '@n8n/backend-test-utils';
import { Time } from '@n8n/constants';
import { ServiceAccountClientCredential, User } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource, type Repository } from '@n8n/typeorm';
import { Cipher } from 'n8n-core';
import { createHash } from 'node:crypto';
import { v7 as uuidv7 } from 'uuid';

import { TrustedSourceEntity } from '@/modules/inbound-auth-core/database/entities/trusted-source.entity';
import { createOwner, createServiceAccountWithProject } from '@test-integration/db/users';

import { AccessToken } from '../database/entities/oauth-access-token.entity';
import { OAuthClientCredential } from '../database/entities/oauth-client-credential.entity';
import { OAuthClient } from '../database/entities/oauth-client.entity';
import { OAuthClientCredentialRepository } from '../database/repositories/oauth-client-credential.repository';
import { OAuthClientRepository } from '../database/repositories/oauth-client.repository';

let clients: Repository<OAuthClient>;
let credentials: Repository<OAuthClientCredential>;
let clientCredentials: Repository<ServiceAccountClientCredential>;
let sources: Repository<TrustedSourceEntity>;

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

const clientOf = (id: string, serviceAccountId: string) => ({
	id,
	name: 'Deploy bot',
	redirectUris: [],
	grantTypes: ['client_credentials'],
	tokenEndpointAuthMethod: 'client_secret_basic',
	clientSecret: null,
	clientSecretExpiresAt: null,
	isFirstParty: false,
	serviceAccountId,
});

const credentialOf = (clientId: string, overrides: Partial<OAuthClientCredential> = {}) => ({
	id: uuidv7(),
	clientId,
	name: 'Secret',
	type: 'client_secret' as const,
	verifier: sha256('a-client-secret'),
	expiresAt: null,
	createdById: null,
	lastUsedAt: null,
	...overrides,
});

async function createTrustedSource(name: string) {
	const source = await sources.save(
		sources.create({
			name,
			type: 'oauth2',
			issuer: `https://${name}.example.com`,
			managedBy: 'system',
			status: 'healthy',
			lastError: null,
			lastCheckedAt: null,
			configVersion: 1,
			config: '{}',
			metadata: null,
			discoveryClaimToken: null,
			discoveryClaimedAt: null,
		}),
	);
	return source.id;
}

beforeAll(async () => {
	await testModules.loadModules(['oauth-server', 'inbound-auth-core']);
	await testDb.init();
	const dataSource = Container.get(DataSource);
	clients = dataSource.getRepository(OAuthClient);
	credentials = dataSource.getRepository(OAuthClientCredential);
	clientCredentials = dataSource.getRepository(ServiceAccountClientCredential);
	sources = dataSource.getRepository(TrustedSourceEntity);
});

afterEach(async () => {
	await testDb.truncate([
		'ServiceAccountClientCredential',
		'OAuthClientCredential',
		'OAuthClient',
		'TrustedSourceEntity',
		'User',
	]);
});

afterAll(async () => {
	await testDb.terminate();
});

describe('server side: the client that the OAuth server of n8n verifies', () => {
	test('a service account has one client at this server', async () => {
		const account = await createServiceAccountWithProject();

		await clients.save(clientOf('first', account.id));

		await expect(clients.insert(clientOf('second', account.id))).rejects.toThrow();
		expect(await clients.countBy({ serviceAccountId: account.id })).toBe(1);
	});

	test('stays outside the registered clients and their cleanup', async () => {
		const account = await createServiceAccountWithProject();
		await clients.save(clientOf('owned', account.id));
		await clients.update(
			{ id: 'owned' },
			{ createdAt: new Date(Date.now() - Time.hours.toMilliseconds) },
		);
		const repository = Container.get(OAuthClientRepository);

		expect(await repository.countRegistered({})).toBe(0);
		expect(await repository.countRegisteredInUse(new Date(0), {})).toBe(0);
		expect(await repository.findRegisteredNames({})).toEqual([]);
		expect(await repository.deleteUnconsentedCreatedBefore(new Date(), {})).toBe(0);
		expect(await repository.deleteIfUnused('owned', {})).toBe(false);
		expect(await clients.existsBy({ id: 'owned' })).toBe(true);
	});

	test('a client has several credentials with all their fields', async () => {
		const owner = await createOwner();
		const account = await createServiceAccountWithProject();
		await clients.save(clientOf('owned', account.id));
		const expiresAt = new Date('2027-06-01T00:00:00.000Z');
		const lastUsedAt = new Date('2026-12-01T10:00:00.000Z');

		await credentials.save([
			credentialOf('owned', { name: 'Old secret', expiresAt, createdById: owner.id, lastUsedAt }),
			credentialOf('owned', { name: 'New secret', createdById: owner.id }),
		]);

		const stored = await credentials.find({ where: { clientId: 'owned' }, order: { name: 'ASC' } });
		expect(stored).toEqual([
			expect.objectContaining({ name: 'New secret', expiresAt: null, lastUsedAt: null }),
			expect.objectContaining({
				name: 'Old secret',
				type: 'client_secret',
				expiresAt,
				lastUsedAt,
				createdById: owner.id,
				createdAt: expect.any(Date),
			}),
		]);
	});

	test('a revoked credential stays, with who revoked it and when', async () => {
		const owner = await createOwner();
		const account = await createServiceAccountWithProject();
		await clients.save(clientOf('owned', account.id));
		const credential = credentialOf('owned');
		await credentials.save(credential);
		const revokedAt = new Date('2026-12-03T10:00:00.000Z');

		await credentials.update({ id: credential.id }, { revokedAt, revokedById: owner.id });

		expect(await credentials.findOneByOrFail({ id: credential.id })).toEqual(
			expect.objectContaining({ revokedAt, revokedById: owner.id }),
		);
	});

	test('a credential stores the hash of the secret, not the secret', async () => {
		const account = await createServiceAccountWithProject();
		await clients.save(clientOf('owned', account.id));
		const secret = 'plain-client-secret-value';
		const credential = credentialOf('owned', { verifier: sha256(secret) });

		await credentials.save(credential);

		const stored = await credentials.findOneByOrFail({ id: credential.id });
		expect(stored.verifier).not.toContain(secret);
		expect(stored.verifier).toBe(sha256(secret));
	});
});

describe('the record of a login with a credential', () => {
	const markUsed = async (overrides: Partial<OAuthClientCredential>) => {
		const account = await createServiceAccountWithProject();
		await clients.save(clientOf('client', account.id));
		const credential = await credentials.save(credentialOf('client', overrides));
		const used = await Container.get(OAuthClientCredentialRepository).markUsed(
			credential.id,
			new Date(),
			{},
		);
		return {
			used,
			lastUsedAt: (await credentials.findOneByOrFail({ id: credential.id })).lastUsedAt,
		};
	};

	test.each([
		['has no expiry', { expiresAt: null }],
		['expires in the future', { expiresAt: new Date(Date.now() + 60_000) }],
	])('is written for a credential that %s', async (_, overrides) => {
		const { used, lastUsedAt } = await markUsed(overrides);

		expect(used).toBe(true);
		expect(lastUsedAt).toBeInstanceOf(Date);
	});

	test.each([
		['is revoked', { revokedAt: new Date() }],
		['is expired', { expiresAt: new Date(Date.now() - 1000) }],
	])('is refused for a credential that %s', async (_, overrides) => {
		const { used, lastUsedAt } = await markUsed(overrides);

		expect(used).toBe(false);
		expect(lastUsedAt).toBeNull();
	});
});

describe('client side: what n8n presents as a service account', () => {
	test('a service account has one entry at each trusted source', async () => {
		const account = await createServiceAccountWithProject();
		const system = await createTrustedSource('system');
		const external = await createTrustedSource('external');
		const entry = (trustedSourceId: string) => ({
			serviceAccountId: account.id,
			trustedSourceId,
			clientId: `client-at-${trustedSourceId}`,
			type: 'client_secret' as const,
			secret: 'encrypted',
		});

		await clientCredentials.insert(entry(system));
		await clientCredentials.insert(entry(external));

		await expect(clientCredentials.insert(entry(system))).rejects.toThrow();
		expect(await clientCredentials.countBy({ serviceAccountId: account.id })).toBe(2);
	});

	test('n8n reads the secret again, and the database holds no plain text', async () => {
		const account = await createServiceAccountWithProject();
		const source = await createTrustedSource('system');
		const cipher = Container.get(Cipher);
		const secret = 'plain-client-secret-value';

		await clientCredentials.insert({
			serviceAccountId: account.id,
			trustedSourceId: source,
			clientId: 'client-at-system',
			type: 'client_secret',
			secret: await cipher.encryptV2(secret),
		});

		const stored = await clientCredentials.findOneByOrFail({
			serviceAccountId: account.id,
			trustedSourceId: source,
		});
		expect(stored.secret).not.toContain(secret);
		expect(await cipher.decryptV2(stored.secret)).toBe(secret);
	});
});

test('nothing of the account is left on either side when the service account is deleted', async () => {
	const account = await createServiceAccountWithProject();
	const source = await createTrustedSource('system');
	await clients.save(clientOf('owned', account.id));
	const credential = await credentials.save(credentialOf('owned'));
	const accessTokens = Container.get(DataSource).getRepository(AccessToken);
	await accessTokens.insert({
		token: 'a-token',
		clientId: 'owned',
		userId: account.id,
		resource: 'https://n8n.example.com/api',
		credentialId: credential.id,
	});
	await clientCredentials.insert({
		serviceAccountId: account.id,
		trustedSourceId: source,
		clientId: 'owned',
		type: 'client_secret',
		secret: 'encrypted',
	});

	await Container.get(DataSource).getRepository(User).delete({ id: account.id });

	expect(await clients.countBy({ serviceAccountId: account.id })).toBe(0);
	expect(await credentials.count()).toBe(0);
	expect(await accessTokens.count()).toBe(0);
	expect(await clientCredentials.count()).toBe(0);
});
