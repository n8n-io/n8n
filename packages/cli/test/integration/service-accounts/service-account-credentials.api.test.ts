import type {
	ServiceAccountCredentialCreatedResponse,
	ServiceAccountCredentialResponse,
	ServiceAccountResponse,
} from '@n8n/api-types';
import { EventService } from '@n8n/backend-services';
import {
	GLOBAL_AGENT_ROLE,
	ServiceAccountClientCredential,
	ServiceAccountRepository,
	User,
} from '@n8n/db';
import { Container } from '@n8n/di';
import type { SecurityContext } from '@n8n/permissions';
import { DataSource } from '@n8n/typeorm';
import { createHash } from 'node:crypto';
import { v7 as uuidv7 } from 'uuid';
import type { MockInstance } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { OAuthClientCredential } from '@/modules/oauth-server/database/entities/oauth-client-credential.entity';
import {
	MAX_ACTIVE_CREDENTIALS,
	ServiceAccountCredentialsService,
} from '@/modules/service-accounts/service-account-credentials.service';
import { createAdmin, createMember, createOwner } from '@test-integration/db/users';
import * as utils from '@test-integration/utils';

const FLAG = 'N8N_ENV_FEAT_SERVICE_ACCOUNTS';

const testServer = utils.setupTestServer({
	endpointGroups: ['service-accounts'],
	modules: ['oauth-server'],
});

let owner: User;
let admin: User;
let member: User;
let emit: MockInstance;

const credentials = () => Container.get(DataSource).getRepository(OAuthClientCredential);

async function createAccount(name = 'Deploy bot'): Promise<ServiceAccountResponse> {
	const response = await testServer
		.authAgentFor(owner)
		.post('/service-accounts')
		.send({ name, role: 'global:member' });
	expect(response.statusCode).toBe(200);
	return response.body.data;
}

async function createCredential(
	accountId: string,
	body: Record<string, unknown> = { name: 'CI pipeline' },
	by = owner,
) {
	return await testServer
		.authAgentFor(by)
		.post(`/service-accounts/${accountId}/credentials`)
		.send(body);
}

async function listCredentials(accountId: string): Promise<ServiceAccountCredentialResponse[]> {
	const response = await testServer
		.authAgentFor(owner)
		.get(`/service-accounts/${accountId}/credentials`);
	expect(response.statusCode).toBe(200);
	return response.body.data;
}

async function revoke(accountId: string, credentialId: string, by = owner) {
	return await testServer
		.authAgentFor(by)
		.post(`/service-accounts/${accountId}/credentials/${credentialId}/revoke`);
}

beforeAll(async () => {
	owner = await createOwner();
	admin = await createAdmin();
	member = await createMember();
});

beforeEach(() => {
	vi.stubEnv(FLAG, 'true');
	emit = vi.spyOn(Container.get(EventService), 'emit');
});

afterEach(async () => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	// Deleting the accounts deletes their clients and the credentials of the clients.
	await Container.get(DataSource).getRepository(User).delete({ kind: 'service' });
});

describe('POST /service-accounts/:id/credentials', () => {
	test('an admin creates a credential and sees its secret one time', async () => {
		const account = await createAccount();

		const response = await createCredential(account.id, { name: 'CI pipeline' }, admin);

		expect(response.statusCode).toBe(200);
		const created: ServiceAccountCredentialCreatedResponse = response.body.data;
		expect(created.clientId).toBe(account.clientId);
		expect(created.clientSecret).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(created.credential).toMatchObject({
			name: 'CI pipeline',
			type: 'client_secret',
			status: 'active',
			createdBy: { id: admin.id },
			expiresAt: null,
			revokedAt: null,
			revokedBy: null,
			lastUsedAt: null,
		});

		const [listed] = await listCredentials(account.id);
		expect(listed).toEqual(created.credential);
		expect(JSON.stringify(listed)).not.toContain(created.clientSecret);
	});

	test('the database holds no secret, only its hash', async () => {
		const account = await createAccount();

		const { clientSecret, credential } = (await createCredential(account.id)).body
			.data as ServiceAccountCredentialCreatedResponse;

		const row = await credentials().findOneByOrFail({ id: credential.id });
		expect(row.verifier).toBe(createHash('sha256').update(clientSecret).digest('hex'));
		expect(JSON.stringify(row)).not.toContain(clientSecret);
	});

	test('an account has two active credentials at the same time', async () => {
		const account = await createAccount();

		const first = (await createCredential(account.id, { name: 'Old' })).body.data;
		const second = (await createCredential(account.id, { name: 'New' })).body.data;

		expect(first.clientSecret).not.toBe(second.clientSecret);
		const listed = await listCredentials(account.id);
		expect(listed.map(({ name, status }) => [name, status]).sort()).toEqual([
			['New', 'active'],
			['Old', 'active'],
		]);
	});

	test('a credential can have an expiry date', async () => {
		const account = await createAccount();
		const expiresAt = new Date(Date.now() + 86_400_000).toISOString();

		const response = await createCredential(account.id, { name: 'Temporary', expiresAt });

		expect(response.statusCode).toBe(200);
		expect(response.body.data.credential).toMatchObject({ status: 'active', expiresAt });
	});

	test('a credential whose expiry date has passed shows as expired', async () => {
		const account = await createAccount();
		const { credential } = (await createCredential(account.id)).body.data;
		await credentials().update({ id: credential.id }, { expiresAt: new Date(Date.now() - 1000) });

		const [listed] = await listCredentials(account.id);

		expect(listed.status).toBe('expired');
	});

	test('refuses an expiry date in the past', async () => {
		const account = await createAccount();

		const response = await createCredential(account.id, {
			name: 'Old',
			expiresAt: new Date(Date.now() - 1000).toISOString(),
		});

		expect(response.statusCode).toBe(400);
		expect(await credentials().countBy({})).toBe(0);
	});

	test.each([
		['no name', {}],
		['an empty name', { name: '  ' }],
		['a name that is too long', { name: 'x'.repeat(129) }],
		['an unknown type', { name: 'Key', type: 'private_key_jwt' }],
		['a date that is not a date', { name: 'Key', expiresAt: 'tomorrow' }],
		['a date with an offset out of range', { name: 'Key', expiresAt: '2027-06-01T00:00:00+99:99' }],
	])('refuses %s', async (_, body) => {
		const account = await createAccount();

		expect((await createCredential(account.id, body)).statusCode).toBe(400);
	});

	test('refuses a credential above the limit of active credentials', async () => {
		const account = await createAccount();
		const created: ServiceAccountCredentialCreatedResponse[] = [];
		for (let i = 0; i < MAX_ACTIVE_CREDENTIALS; i++) {
			created.push((await createCredential(account.id, { name: `Key ${i}` })).body.data);
		}

		const response = await createCredential(account.id, { name: 'One too many' });

		expect(response.statusCode).toBe(400);
		expect(response.body.message).toContain('Revoke a credential');
		expect(await credentials().countBy({})).toBe(MAX_ACTIVE_CREDENTIALS);
	});

	test('revoked and expired credentials do not count toward the limit', async () => {
		const account = await createAccount();
		const ids: string[] = [];
		for (let i = 0; i < MAX_ACTIVE_CREDENTIALS; i++) {
			ids.push((await createCredential(account.id, { name: `Key ${i}` })).body.data.credential.id);
		}
		await revoke(account.id, ids[0]);
		await credentials().update({ id: ids[1] }, { expiresAt: new Date(Date.now() - 1000) });

		expect((await createCredential(account.id, { name: 'After revoke' })).statusCode).toBe(200);
		expect((await createCredential(account.id, { name: 'After expiry' })).statusCode).toBe(200);
		expect((await createCredential(account.id, { name: 'Over' })).statusCode).toBe(400);
	});

	test('the limit is for each account', async () => {
		const full = await createAccount('Full');
		const other = await createAccount('Other');
		for (let i = 0; i < MAX_ACTIVE_CREDENTIALS; i++) {
			await createCredential(full.id, { name: `Key ${i}` });
		}

		expect((await createCredential(other.id)).statusCode).toBe(200);
	});

	test('creates the credential without a copy when the n8n OAuth server has no trusted source', async () => {
		// This server runs without the module that seeds the trusted source of the n8n OAuth server.
		const account = await createAccount();

		expect((await createCredential(account.id)).statusCode).toBe(200);
		expect(
			await Container.get(DataSource).getRepository(ServiceAccountClientCredential).count(),
		).toBe(0);
	});

	test('a disabled account can get a credential', async () => {
		const account = await createAccount();
		await testServer.authAgentFor(owner).post(`/service-accounts/${account.id}/disable`);

		expect((await createCredential(account.id)).statusCode).toBe(200);
	});

	test('sends an audit event without the secret', async () => {
		const account = await createAccount();
		emit.mockClear();

		const { credential, clientSecret } = (await createCredential(account.id)).body.data;

		expect(emit).toHaveBeenCalledWith(
			'service-account-credential-created',
			expect.objectContaining({
				user: expect.objectContaining({ id: owner.id }),
				serviceAccountId: account.id,
				serviceAccountName: 'Deploy bot',
				credentialId: credential.id,
				credentialName: 'CI pipeline',
				hasExpiry: false,
			}),
		);
		expect(JSON.stringify(emit.mock.calls)).not.toContain(clientSecret);
	});

	test('the audit event tells that a credential has an expiry', async () => {
		const account = await createAccount();
		emit.mockClear();
		const expiresAt = new Date(Date.now() + 86_400_000).toISOString();

		await createCredential(account.id, { name: 'Temporary', expiresAt });

		expect(emit).toHaveBeenCalledWith(
			'service-account-credential-created',
			expect.objectContaining({ hasExpiry: true }),
		);
	});
});

describe('POST /service-accounts/:id/credentials/:credentialId/revoke', () => {
	test('revokes one credential and keeps it in the list', async () => {
		const account = await createAccount();
		const kept = (await createCredential(account.id, { name: 'Kept' })).body.data.credential;
		const revoked = (await createCredential(account.id, { name: 'Revoked' })).body.data.credential;

		const response = await revoke(account.id, revoked.id, admin);

		expect(response.statusCode).toBe(200);
		expect(response.body.data).toMatchObject({
			id: revoked.id,
			status: 'revoked',
			revokedAt: expect.any(String),
			revokedBy: { id: admin.id },
		});
		const listed = await listCredentials(account.id);
		expect(listed.find(({ id }) => id === revoked.id)?.status).toBe('revoked');
		expect(listed.find(({ id }) => id === kept.id)).toEqual(kept);
	});

	test('sends one audit event, and none when the credential is revoked already', async () => {
		const account = await createAccount();
		const { credential } = (await createCredential(account.id)).body.data;
		emit.mockClear();

		const first = await revoke(account.id, credential.id);
		const second = await revoke(account.id, credential.id, admin);

		expect(second.statusCode).toBe(200);
		// The second request does not change who revoked it, or when.
		expect(second.body.data).toEqual(first.body.data);
		const revokedEvents = emit.mock.calls.filter(
			([name]) => name === 'service-account-credential-revoked',
		);
		expect(revokedEvents).toHaveLength(1);
		expect(emit).toHaveBeenCalledWith(
			'service-account-credential-revoked',
			expect.objectContaining({
				user: expect.objectContaining({ id: owner.id }),
				serviceAccountId: account.id,
				serviceAccountName: 'Deploy bot',
				credentialId: credential.id,
				credentialName: 'CI pipeline',
			}),
		);
	});

	test('a credential of another account gives 404', async () => {
		const account = await createAccount('First');
		const other = await createAccount('Second');
		const { credential } = (await createCredential(other.id)).body.data;

		expect((await revoke(account.id, credential.id)).statusCode).toBe(404);
		expect((await listCredentials(other.id))[0].status).toBe('active');
	});

	test.each([uuidv7(), 'not-a-uuid'])('an unknown credential %s gives 404', async (id) => {
		const account = await createAccount();

		expect((await revoke(account.id, id)).statusCode).toBe(404);
	});
});

// A request with a session has no login, so these tests call the service with a context.
describe('a caller that has a login', () => {
	test('names the login and its trusted source in the audit events', async () => {
		const account = await createAccount();
		const service = Container.get(ServiceAccountCredentialsService);
		const ctx = {
			security: mock<SecurityContext>({
				subIdentityId: 'login-1',
				subjectClaim: { sourceId: 'source-1', issuer: 'https://idp.example', subject: 'bot' },
			}),
		};
		emit.mockClear();

		const { credential } = await service.create(
			owner,
			account.id,
			{ name: 'CI pipeline', type: 'client_secret' },
			ctx,
		);
		await service.revoke(owner, account.id, credential.id, ctx);

		const login = { loginId: 'login-1', loginSourceId: 'source-1' };
		expect(emit).toHaveBeenCalledWith(
			'service-account-credential-created',
			expect.objectContaining(login),
		);
		expect(emit).toHaveBeenCalledWith(
			'service-account-credential-revoked',
			expect.objectContaining(login),
		);
	});
});

describe('the last use of an account', () => {
	test('is null until a credential logs in, then the newest login of any credential', async () => {
		const account = await createAccount();
		expect(account.lastUsedAt).toBeNull();
		const first = (await createCredential(account.id, { name: 'First' })).body.data.credential;
		const second = (await createCredential(account.id, { name: 'Second' })).body.data.credential;
		const older = new Date('2026-01-01T10:00:00.000Z');
		const newer = new Date('2026-02-01T10:00:00.000Z');
		await credentials().update({ id: first.id }, { lastUsedAt: newer });
		await credentials().update({ id: second.id }, { lastUsedAt: older });

		const listed = await testServer.authAgentFor(owner).get('/service-accounts');
		const read = await testServer.authAgentFor(owner).get(`/service-accounts/${account.id}`);

		expect(listed.body.data.items[0].lastUsedAt).toBe(newer.toISOString());
		expect(read.body.data.lastUsedAt).toBe(newer.toISOString());
	});
});

describe('access', () => {
	test('a member cannot list, create or revoke credentials', async () => {
		const account = await createAccount();
		const { credential } = (await createCredential(account.id)).body.data;
		const agent = testServer.authAgentFor(member);

		expect((await agent.get(`/service-accounts/${account.id}/credentials`)).statusCode).toBe(403);
		expect((await createCredential(account.id, { name: 'Mine' }, member)).statusCode).toBe(403);
		expect((await revoke(account.id, credential.id, member)).statusCode).toBe(403);
		expect((await listCredentials(account.id)).map(({ status }) => status)).toEqual(['active']);
	});

	test('the account of an agent gives 404 for each action', async () => {
		const { serviceAccount } = await Container.get(
			ServiceAccountRepository,
		).createWithPersonalProject({ name: 'Agent', role: GLOBAL_AGENT_ROLE });
		const agent = testServer.authAgentFor(owner);

		expect((await agent.get(`/service-accounts/${serviceAccount.id}/credentials`)).statusCode).toBe(
			404,
		);
		expect((await createCredential(serviceAccount.id)).statusCode).toBe(404);
		expect((await revoke(serviceAccount.id, uuidv7())).statusCode).toBe(404);
	});

	test('an unknown account gives 404', async () => {
		expect((await createCredential(uuidv7())).statusCode).toBe(404);
		expect((await createCredential('not-a-uuid')).statusCode).toBe(404);
	});
});
