import { testDb, testModules } from '@n8n/backend-test-utils';
import { Time } from '@n8n/constants';
import { User } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource, type Repository } from '@n8n/typeorm';
import { Cipher } from 'n8n-core';
import { v7 as uuidv7 } from 'uuid';

import { TrustedSourceEntity } from '@/modules/inbound-auth-core/database/entities/trusted-source.entity';
import { createOwner, createServiceAccountWithProject } from '@test-integration/db/users';

import { OAuthClientCredential } from '../database/entities/oauth-client-credential.entity';
import { OAuthClient } from '../database/entities/oauth-client.entity';
import { OAuthClientRepository } from '../database/repositories/oauth-client.repository';

let clients: Repository<OAuthClient>;
let credentials: Repository<OAuthClientCredential>;
let sources: Repository<TrustedSourceEntity>;

const clientOf = (id: string, serviceAccountId: string, trustedSourceId: string) => ({
	id,
	name: 'Deploy bot',
	redirectUris: [],
	grantTypes: ['client_credentials'],
	tokenEndpointAuthMethod: 'client_secret_basic',
	clientSecret: null,
	clientSecretExpiresAt: null,
	isFirstParty: false,
	serviceAccountId,
	trustedSourceId,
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
	sources = dataSource.getRepository(TrustedSourceEntity);
});

afterEach(async () => {
	await testDb.truncate(['OAuthClientCredential', 'OAuthClient', 'TrustedSourceEntity', 'User']);
});

afterAll(async () => {
	await testDb.terminate();
});

describe('client of a service account', () => {
	test('a service account has one client at each trusted source', async () => {
		const account = await createServiceAccountWithProject();
		const system = await createTrustedSource('system');
		const other = await createTrustedSource('other');

		await clients.save(clientOf('first', account.id, system));
		await clients.save(clientOf('at-other-source', account.id, other));

		await expect(clients.insert(clientOf('second', account.id, system))).rejects.toThrow();
		expect(await clients.countBy({ serviceAccountId: account.id })).toBe(2);
	});

	test('stays outside the registered clients and their cleanup', async () => {
		const account = await createServiceAccountWithProject();
		const source = await createTrustedSource('system');
		await clients.save(clientOf('owned', account.id, source));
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
});

describe('credentials of a client', () => {
	test('a client has several credentials with all their fields', async () => {
		const owner = await createOwner();
		const account = await createServiceAccountWithProject();
		const source = await createTrustedSource('system');
		await clients.save(clientOf('owned', account.id, source));
		const expiresAt = new Date('2027-06-01T00:00:00.000Z');
		const lastUsedAt = new Date('2026-12-01T10:00:00.000Z');

		await credentials.save([
			{
				id: uuidv7(),
				clientId: 'owned',
				name: 'Old secret',
				type: 'client_secret',
				secret: 'encrypted-old',
				expiresAt,
				createdById: owner.id,
				lastUsedAt,
			},
			{
				id: uuidv7(),
				clientId: 'owned',
				name: 'New secret',
				type: 'client_secret',
				secret: 'encrypted-new',
				expiresAt: null,
				createdById: owner.id,
				lastUsedAt: null,
			},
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

	test('n8n reads the secret again, and the database holds no plain text', async () => {
		const account = await createServiceAccountWithProject();
		const source = await createTrustedSource('system');
		await clients.save(clientOf('owned', account.id, source));
		const cipher = Container.get(Cipher);
		const plainSecret = 'plain-client-secret-value';
		const id = uuidv7();

		await credentials.save({
			id,
			clientId: 'owned',
			name: 'Secret',
			type: 'client_secret',
			secret: await cipher.encryptV2(plainSecret),
			expiresAt: null,
			createdById: null,
			lastUsedAt: null,
		});

		const stored = await credentials.findOneByOrFail({ id });
		expect(stored.secret).not.toContain(plainSecret);
		expect(await cipher.decryptV2(stored.secret)).toBe(plainSecret);
	});

	test('nothing of the client is left when the service account is deleted', async () => {
		const account = await createServiceAccountWithProject();
		const source = await createTrustedSource('system');
		await clients.save(clientOf('owned', account.id, source));
		await credentials.save({
			id: uuidv7(),
			clientId: 'owned',
			name: 'Secret',
			type: 'client_secret',
			secret: 'encrypted',
			expiresAt: null,
			createdById: null,
			lastUsedAt: null,
		});

		await Container.get(DataSource).getRepository(User).delete({ id: account.id });

		expect(await clients.countBy({ serviceAccountId: account.id })).toBe(0);
		expect(await credentials.count()).toBe(0);
	});
});
