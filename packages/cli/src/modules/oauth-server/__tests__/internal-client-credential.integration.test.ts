import type {
	ServiceAccountCredentialCreatedResponse,
	ServiceAccountResponse,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { CacheService, EventService, type OAuthDiscoveryClient } from '@n8n/backend-services';
import { testDb } from '@n8n/backend-test-utils';
import {
	ServiceAccountClientCredential,
	ServiceAccountClientCredentialRepository,
	type User,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { LocalAuthorizationServer } from '@n8n/inbound-auth';
import { DataSource, type Repository } from '@n8n/typeorm';
import { Cipher } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import { TrustedSourceDiscoveryService } from '@/modules/inbound-auth-core/trusted-source-discovery.service';
import { TrustedSourceDbStore } from '@/modules/inbound-auth-core/trusted-source.store';
import { McpProtectedResource } from '@/modules/mcp/mcp-protected-resource';
import { McpSettingsService } from '@/modules/mcp/mcp.settings.service';
import { createOwner } from '@test-integration/db/users';
import { setupTestServer } from '@test-integration/utils';

import { OAuthClientCredential } from '../database/entities/oauth-client-credential.entity';
import { InternalClientCredentialService } from '../internal-client-credential.service';

/**
 * When an admin creates a credential for a service account, n8n keeps an
 * encrypted copy of the newest secret, so that it can log in at its own OAuth
 * server as the account, as an external client does. Nothing is mocked but the
 * network.
 */
const testServer = setupTestServer({
	modules: ['inbound-auth-core', 'oauth-jwe', 'oauth-server', 'mcp'],
	endpointGroups: ['mcp', 'jwks', 'service-accounts'],
});

const FLAG = 'N8N_ENV_FEAT_SERVICE_ACCOUNTS';
const ORIGINAL_FLAG = process.env[FLAG];

let owner: User;
let credentials: Repository<OAuthClientCredential>;
let copies: Repository<ServiceAccountClientCredential>;
let mcp: McpProtectedResource;
let service: InternalClientCredentialService;
let account: ServiceAccountResponse;

async function createCredential(name: string): Promise<ServiceAccountCredentialCreatedResponse> {
	const response = await testServer
		.authAgentFor(owner)
		.post(`/service-accounts/${account.id}/credentials`)
		.send({ name });
	expect(response.statusCode).toBe(200);
	return response.body.data;
}

const revoke = async (credentialId: string) =>
	await testServer
		.authAgentFor(owner)
		.post(`/service-accounts/${account.id}/credentials/${credentialId}/revoke`)
		.expect(200);

const login = async (clientId: string, secret: string) =>
	await testServer.restlessAgent
		.post('/oauth/token')
		.type('form')
		.auth(clientId, secret)
		.send({ grant_type: 'client_credentials', resource: mcp.getResourceUrl() });

/** GET answers 405 once the caller is authenticated. */
const probeMcp = async (token: string) =>
	await testServer.restlessAgent.get('/mcp-server/http').set('Authorization', `Bearer ${token}`);

beforeAll(async () => {
	owner = await createOwner();
	const dataSource = Container.get(DataSource);
	credentials = dataSource.getRepository(OAuthClientCredential);
	copies = dataSource.getRepository(ServiceAccountClientCredential);
	mcp = Container.get(McpProtectedResource);
	service = Container.get(InternalClientCredentialService);

	await Container.get(CacheService).init();
	await Container.get(McpSettingsService).setEnabled(true);

	// The module seeded `n8n-internal` at init. Run its discovery once, in process.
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
	process.env[FLAG] = 'true';
	const response = await testServer
		.authAgentFor(owner)
		.post('/service-accounts')
		.send({ name: 'Deploy bot', role: 'global:member' });
	expect(response.statusCode).toBe(200);
	account = response.body.data;
});

afterEach(async () => {
	await Container.get(DataSource).getRepository('User').delete({ kind: 'service' });
	await testDb.truncate(['AccessToken']);
});

afterAll(() => {
	if (ORIGINAL_FLAG === undefined) delete process.env[FLAG];
	else process.env[FLAG] = ORIGINAL_FLAG;
});

describe('a new credential', () => {
	test('keeps an encrypted copy of its secret, linked to our OAuth server', async () => {
		const { clientId, clientSecret } = await createCredential('CI pipeline');

		const copy = await copies.findOneByOrFail({ serviceAccountId: account.id });
		expect(copy).toMatchObject({
			trustedSourceId: 'n8n-internal',
			clientId,
			type: 'client_secret',
		});
		expect(copy.secret).not.toContain(clientSecret);
		expect(await Container.get(Cipher).decryptV2(copy.secret)).toBe(clientSecret);
	});

	test('lets n8n log in as the account and call the instance MCP server', async () => {
		const created = await createCredential('CI pipeline');

		const found = await service.find(account.id);

		expect(found).toEqual({ clientId: created.clientId, clientSecret: created.clientSecret });
		const response = await login(found!.clientId, found!.clientSecret);
		expect(response.statusCode).toBe(200);
		expect((await probeMcp(response.body.access_token)).statusCode).toBe(405);
	});

	test('replaces the copy of an older credential', async () => {
		await createCredential('Old');
		const newer = await createCredential('New');

		expect(await copies.count()).toBe(1);
		expect((await service.find(account.id))?.clientSecret).toBe(newer.clientSecret);
	});

	test('two creations at the same time leave one copy, of one of the two secrets', async () => {
		const [first, second] = await Promise.all([createCredential('A'), createCredential('B')]);

		expect(await copies.count()).toBe(1);
		expect([first.clientSecret, second.clientSecret]).toContain(
			(await service.find(account.id))?.clientSecret,
		);
	});
});

describe('a revoke', () => {
	test('of the newest credential deletes the copy', async () => {
		const { clientId, clientSecret, credential } = await createCredential('CI pipeline');

		await revoke(credential.id);

		expect(await copies.count()).toBe(0);
		expect(await service.find(account.id)).toBeNull();
		expect((await login(clientId, clientSecret)).statusCode).toBe(401);
	});

	// The cipher throws for the first value and returns an empty string for the second.
	test.each(['not-an-encrypted-value', 'broken'])(
		'succeeds and deletes a copy that n8n cannot decrypt (%s)',
		async (invalid) => {
			const { credential } = await createCredential('CI pipeline');
			await copies.update({ serviceAccountId: account.id }, { secret: invalid });

			await revoke(credential.id);

			expect(await copies.count()).toBe(0);
			expect((await credentials.findOneByOrFail({ id: credential.id })).revokedAt).toBeInstanceOf(
				Date,
			);
		},
	);

	test('of an older credential keeps the copy of the newest one', async () => {
		const older = await createCredential('Old');
		const newer = await createCredential('New');

		await revoke(older.credential.id);

		expect((await service.find(account.id))?.clientSecret).toBe(newer.clientSecret);
	});

	test('of the newest credential does not bring back an older one', async () => {
		await createCredential('Old');
		const newer = await createCredential('New');

		await revoke(newer.credential.id);

		// n8n never stored the older secret readable, so it has nothing to present.
		expect(await service.find(account.id)).toBeNull();
	});
});

describe('find', () => {
	test('returns null for an account without a credential', async () => {
		expect(await service.find(account.id)).toBeNull();
	});

	test.each(['not-an-encrypted-value', 'broken'])(
		'returns null when n8n cannot decrypt the copy (%s)',
		async (invalid) => {
			await createCredential('CI pipeline');
			await copies.update({ serviceAccountId: account.id }, { secret: invalid });

			expect(await service.find(account.id)).toBeNull();
		},
	);

	test('returns null when the credential of the copy has expired', async () => {
		const { credential } = await createCredential('CI pipeline');
		await credentials.update({ id: credential.id }, { expiresAt: new Date(Date.now() - 1000) });

		expect(await service.find(account.id)).toBeNull();
	});
});

describe('the copy never stops an admin', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	test('a failure to keep the copy does not undo the credential', async () => {
		vi.spyOn(
			Container.get(ServiceAccountClientCredentialRepository),
			'upsertIfSourceExists',
		).mockRejectedValue(new Error('database is gone'));

		const { credential } = await createCredential('CI pipeline');

		expect(await credentials.countBy({ id: credential.id })).toBe(1);
		expect(await copies.count()).toBe(0);
	});

	test('a failure to delete the copy does not undo the revoke', async () => {
		const { credential } = await createCredential('CI pipeline');
		vi.spyOn(
			Container.get(ServiceAccountClientCredentialRepository),
			'deleteIfUnchanged',
		).mockRejectedValue(new Error('database is gone'));

		await revoke(credential.id);

		expect((await credentials.findOneByOrFail({ id: credential.id })).revokedAt).toBeInstanceOf(
			Date,
		);
		// The copy stays, but it cannot log in, because its credential is revoked.
		expect(await copies.count()).toBe(1);
		expect(await service.find(account.id)).toBeNull();
	});
});

test('a revoke that read an older copy keeps the copy that replaced it', async () => {
	const older = await createCredential('Old');
	const repository = Container.get(ServiceAccountClientCredentialRepository);
	const olderCopy = await copies.findOneByOrFail({ serviceAccountId: account.id });
	const newer = await createCredential('New');
	// The revoke of the older credential read the copy before the new credential replaced it.
	vi.spyOn(repository, 'findForSource').mockResolvedValueOnce(olderCopy);

	const { verifier } = await credentials.findOneByOrFail({ id: older.credential.id });

	await service.forget(account.id, verifier);

	vi.restoreAllMocks();
	expect((await service.find(account.id))?.clientSecret).toBe(newer.clientSecret);
});

test('no log line and no event holds the secret', async () => {
	const warn = vi.spyOn(Container.get(Logger), 'warn');
	const emit = vi.spyOn(Container.get(EventService), 'emit');

	const first = await createCredential('First');
	const second = await createCredential('Second');
	await revoke(first.credential.id);
	await copies.update({ serviceAccountId: account.id }, { secret: 'broken' });
	await service.find(account.id);
	await revoke(second.credential.id);

	const output = JSON.stringify([warn.mock.calls, emit.mock.calls]);
	expect(warn).toHaveBeenCalled();
	expect(output).not.toContain(first.clientSecret);
	expect(output).not.toContain(second.clientSecret);
	vi.restoreAllMocks();
});

test('deleting the account deletes the copy', async () => {
	await createCredential('CI pipeline');

	await testServer.authAgentFor(owner).delete(`/service-accounts/${account.id}`).expect(200);

	expect(await copies.count()).toBe(0);
});
