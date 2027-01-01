import { mockInstance, testDb } from '@n8n/backend-test-utils';
import { ProtectedResourceRegistry } from '@n8n/backend-services/auth';
import { Time } from '@n8n/constants';
import type { Person, User } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';

import { PublicApiProtectedResource } from '@/modules/inbound-auth-core/public-api-protected-resource';
import { UserManagementMailer } from '@/user-management/email';
import { createAdmin, createMember, createOwner } from '@test-integration/db/users';
import { setupTestServer } from '@test-integration/utils';

import { AccessToken } from '../database/entities/oauth-access-token.entity';
import { OAuthClient } from '../database/entities/oauth-client.entity';
import { RefreshToken } from '../database/entities/oauth-refresh-token.entity';
import { UserConsentRepository } from '../database/repositories/oauth-user-consent.repository';
import { OAuthTokenService } from '../oauth-token.service';

const MCP_RESOURCE = 'http://localhost:5678/mcp-server/http';

const mailer = mockInstance(UserManagementMailer);
const testServer = setupTestServer({ endpointGroups: ['mcp'], modules: ['oauth-server', 'mcp'] });

let owner: User;
let admin: User;
let member: Person;
let publicApiResource: string;
let consents: UserConsentRepository;
let dataSource: DataSource;

beforeAll(async () => {
	owner = await createOwner();
	admin = await createAdmin();
	member = await createMember();
	dataSource = Container.get(DataSource);
	consents = Container.get(UserConsentRepository);
	const resource = Container.get(PublicApiProtectedResource);
	Container.get(ProtectedResourceRegistry).register(resource);
	publicApiResource = resource.getResourceUrl();
});

beforeEach(() => {
	mailer.notifyConnectedAppRevoked.mockResolvedValue({ emailSent: true });
});

afterEach(async () => {
	await testDb.truncate(['AccessToken', 'RefreshToken', 'OAuthClient', 'UserConsent']);
});

async function registerClient(id: string, name = id) {
	await dataSource.getRepository(OAuthClient).save({
		id,
		name,
		redirectUris: ['http://127.0.0.1/callback'],
		grantTypes: ['authorization_code', 'refresh_token'],
		tokenEndpointAuthMethod: 'none',
	});
}

/** Approves access and signs in, as the consent screen and the token endpoint do. */
async function connect(
	user: User,
	clientId: string,
	{
		to = 'public-api',
		scopes = ['tag:list'],
	}: { to?: 'public-api' | 'mcp'; scopes?: string[] } = {},
) {
	const isPublicApi = to === 'public-api';
	await consents.saveGrant({ userId: user.id, clientId, isPublicApi }, scopes, {});
	const accessToken = `access-${randomUUID()}`;
	const refreshToken = `refresh-${randomUUID()}`;
	await Container.get(OAuthTokenService).saveTokenPair(
		accessToken,
		refreshToken,
		clientId,
		user.id,
		scopes,
		isPublicApi ? publicApiResource : MCP_RESOURCE,
	);
	return { accessToken, refreshToken };
}

const listAs = (user: User, query: Record<string, string> = {}) =>
	testServer.authAgentFor(user).get('/connected-apps').query(query);
const revokeAs = (user: User, clientId: string, query: Record<string, string> = {}) =>
	testServer.authAgentFor(user).delete(`/connected-apps/${clientId}`).query(query);
const tokensOf = async (user: User) => {
	const access = await dataSource.getRepository(AccessToken).findBy({ userId: user.id });
	const refresh = await dataSource.getRepository(RefreshToken).findBy({ userId: user.id });
	return [...access, ...refresh].map(({ token }) => token).sort();
};

describe('GET /rest/connected-apps', () => {
	test('shows the app with its connection date, last use, scopes and status', async () => {
		await registerClient('cli', 'n8n CLI (work-laptop)');
		const before = Date.now();
		const { accessToken } = await connect(member, 'cli', { scopes: ['tag:list', 'workflow:read'] });
		const usedAt = new Date('2027-01-01T10:00:00.000Z');
		await consents.recordLastUsed({
			userId: member.id,
			clientId: 'cli',
			isPublicApi: true,
			accessToken,
			usedAt,
			minIntervalMs: 0,
		});

		const { body } = await listAs(member).expect(200);

		expect(body.data).toEqual({
			items: [
				{
					clientId: 'cli',
					name: 'n8n CLI (work-laptop)',
					grantedAt: expect.any(Number),
					lastUsedAt: usedAt.toISOString(),
					scopes: ['tag:list', 'workflow:read'],
					status: 'active',
				},
			],
			count: 1,
			totals: { mine: 1 },
		});
		expect(body.data.items[0].grantedAt).toBeGreaterThanOrEqual(before);
	});

	test('keeps an app in the list as signed out after its logout', async () => {
		await registerClient('cli');
		const { refreshToken } = await connect(member, 'cli');

		await Container.get(OAuthTokenService).revokeRefreshToken(refreshToken, 'cli');

		const { body } = await listAs(member).expect(200);
		expect(body.data.items).toMatchObject([{ clientId: 'cli', status: 'signed-out' }]);
	});

	test('shows an app as signed out when its session expired', async () => {
		await registerClient('cli');
		const { refreshToken } = await connect(member, 'cli');
		await dataSource
			.getRepository(RefreshToken)
			.update({ token: refreshToken }, { expiresAt: Date.now() - Time.minutes.toMilliseconds });

		const { body } = await listAs(member).expect(200);

		expect(body.data.items[0].status).toBe('signed-out');
	});

	test('does not take the session of another user for the session of this one', async () => {
		await registerClient('shared');
		const { refreshToken } = await connect(member, 'shared');
		await connect(owner, 'shared');
		await Container.get(OAuthTokenService).revokeRefreshToken(refreshToken, 'shared');

		const { body } = await listAs(owner, { ownership: 'all' }).expect(200);

		const statuses = body.data.items.map((app: { owner: { id: string }; status: string }) => [
			app.owner.id,
			app.status,
		]);
		expect(Object.fromEntries(statuses)).toEqual({
			[owner.id]: 'active',
			[member.id]: 'signed-out',
		});
	});

	test('keeps the public API and MCP connections of one client apart', async () => {
		await registerClient('both');
		await connect(owner, 'both', { to: 'mcp', scopes: ['workflow:execute'] });
		await connect(owner, 'both', { to: 'public-api', scopes: ['tag:list'] });
		await registerClient('only-mcp');
		await connect(owner, 'only-mcp', { to: 'mcp' });
		await registerClient('only-api');
		await connect(owner, 'only-api');

		const apps = await listAs(owner, { ownership: 'all' }).expect(200);
		const mcpClients = await testServer
			.authAgentFor(owner)
			.get('/mcp/oauth-clients')
			.query({ ownership: 'all' })
			.expect(200);

		const scopesById = (rows: Array<{ clientId?: string; id?: string; scopes: string[] }>) =>
			Object.fromEntries(rows.map(({ clientId, id, scopes }) => [clientId ?? id, scopes]));
		expect(scopesById(apps.body.data.items)).toEqual({
			both: ['tag:list'],
			'only-api': ['tag:list'],
		});
		expect(apps.body.data.totals).toEqual({ mine: 2, all: 2 });
		expect(scopesById(mcpClients.body.data.data)).toEqual({
			both: ['workflow:execute'],
			'only-mcp': ['tag:list'],
		});
		expect(mcpClients.body.data.totals).toEqual({ mine: 2, all: 2 });
	});

	test('filters by name and pages the result', async () => {
		for (const id of ['cli-1', 'cli-2', 'other']) {
			await registerClient(id, id.toUpperCase());
			await connect(member, id);
		}

		const { body } = await listAs(member, { name: 'cli', take: '1', skip: '1' }).expect(200);

		expect(body.data.items).toHaveLength(1);
		expect(body.data.items[0].name).toMatch(/^CLI-/);
		expect(body.data).toMatchObject({ count: 2, totals: { mine: 3 } });
	});

	test('shows an admin the apps of all users, and a member only their own', async () => {
		await registerClient('owner-app');
		await connect(owner, 'owner-app');
		await registerClient('member-app');
		await connect(member, 'member-app');

		const all = await listAs(admin, { ownership: 'all' }).expect(200);
		expect(all.body.data.items).toHaveLength(2);
		expect(all.body.data.items).toContainEqual(
			expect.objectContaining({
				clientId: 'member-app',
				owner: expect.objectContaining({ id: member.id, email: member.email }),
			}),
		);

		const mine = await listAs(member).expect(200);
		expect(mine.body.data.items).toMatchObject([{ clientId: 'member-app' }]);
		expect(mine.body.data.totals).toEqual({ mine: 1 });

		await listAs(member, { ownership: 'all' }).expect(403);
	});
});

describe('DELETE /rest/connected-apps/:clientId', () => {
	test('ends the access to the public API and keeps the MCP connection of the client', async () => {
		await registerClient('both');
		const mcp = await connect(member, 'both', { to: 'mcp' });
		await connect(member, 'both', { to: 'public-api' });

		await revokeAs(member, 'both').expect(200);

		expect(await tokensOf(member)).toEqual([mcp.accessToken, mcp.refreshToken].sort());
		expect(await consents.findBy({ userId: member.id })).toMatchObject([
			{ clientId: 'both', isPublicApi: false },
		]);
		expect(mailer.notifyConnectedAppRevoked).not.toHaveBeenCalled();
	});

	test('is not affected when the MCP connection of the client is revoked', async () => {
		await registerClient('both');
		await connect(owner, 'both', { to: 'mcp' });
		const api = await connect(owner, 'both', { to: 'public-api' });

		await testServer.authAgentFor(owner).delete('/mcp/oauth-clients/both').expect(200);

		expect(await tokensOf(owner)).toEqual([api.accessToken, api.refreshToken].sort());
		const { body } = await listAs(owner).expect(200);
		expect(body.data.items).toMatchObject([{ clientId: 'both', status: 'active' }]);
	});

	test('deletes the registration of the client with its last connection', async () => {
		await registerClient('cli');
		await connect(member, 'cli');

		await revokeAs(member, 'cli').expect(200);

		expect(await dataSource.getRepository(OAuthClient).findOneBy({ id: 'cli' })).toBeNull();
	});

	test('lets an admin revoke the app of one user, and tells that user', async () => {
		await registerClient('shared', 'Shared app');
		const kept = await connect(owner, 'shared');
		await connect(member, 'shared');

		await revokeAs(admin, 'shared', { userId: member.id }).expect(200);

		expect(await tokensOf(member)).toEqual([]);
		expect(await tokensOf(owner)).toEqual([kept.accessToken, kept.refreshToken].sort());
		expect(mailer.notifyConnectedAppRevoked).toHaveBeenCalledExactlyOnceWith({
			appName: 'Shared app',
			owner: expect.objectContaining({ email: member.email }),
			revoker: expect.objectContaining({ id: admin.id }),
		});
	});

	test('does not let a member revoke the app of another user', async () => {
		await registerClient('cli');
		await connect(owner, 'cli');

		await revokeAs(member, 'cli', { userId: owner.id }).expect(403);
		await revokeAs(member, 'cli').expect(404);

		expect(await tokensOf(owner)).toHaveLength(2);
	});

	test('answers 404 for a client that is connected only to MCP', async () => {
		await registerClient('only-mcp');
		await connect(member, 'only-mcp', { to: 'mcp' });

		await revokeAs(member, 'only-mcp').expect(404);

		expect(await tokensOf(member)).toHaveLength(2);
	});
});
