import type { ServiceAccountResponse } from '@n8n/api-types';
import { EventService } from '@n8n/backend-services';
import { AgentsConfig } from '@n8n/config';
import { LICENSE_FEATURES } from '@n8n/constants';
import {
	GLOBAL_AGENT_ROLE,
	GLOBAL_MEMBER_ROLE,
	ProjectRepository,
	ServiceAccountRepository,
	User,
} from '@n8n/db';
import { createTeamProject, linkUserToProject } from '@n8n/backend-test-utils';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import type { MockInstance } from 'vitest';

import { ExternalHooks } from '@/external-hooks';
import { OAuthClient } from '@/modules/oauth-server/database/entities/oauth-client.entity';
import { OAuthClientRepository } from '@/modules/oauth-server/database/repositories/oauth-client.repository';
import { createCustomRoleWithScopeSlugs } from '@test-integration/db/roles';
import { createAdmin, createMember, createOwner } from '@test-integration/db/users';
import * as utils from '@test-integration/utils';

const FLAG = 'N8N_ENV_FEAT_SERVICE_ACCOUNTS';

const testServer = utils.setupTestServer({
	endpointGroups: ['service-accounts', 'users', 'project'],
	modules: ['oauth-server'],
	enabledFeatures: [LICENSE_FEATURES.CUSTOM_ROLES],
});

let owner: User;
let admin: User;
let member: User;
let emit: MockInstance;
let runHook: MockInstance;

async function countStandaloneAccounts() {
	const [, count] = await Container.get(ServiceAccountRepository).findStandaloneAccountsAndCount({
		skip: 0,
		take: 1,
	});
	return count;
}

async function create(by: User, body: Record<string, unknown>) {
	return await testServer.authAgentFor(by).post('/service-accounts').send(body);
}

async function createOk(body: Record<string, unknown> = {}): Promise<ServiceAccountResponse> {
	const response = await create(owner, { name: 'Deploy bot', role: 'global:member', ...body });
	expect(response.statusCode).toBe(200);
	return response.body.data;
}

beforeAll(async () => {
	owner = await createOwner();
	admin = await createAdmin();
	member = await createMember();
});

beforeEach(async () => {
	vi.stubEnv(FLAG, 'true');
	emit = vi.spyOn(Container.get(EventService), 'emit');
	runHook = vi.spyOn(Container.get(ExternalHooks), 'run');
});

afterEach(async () => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	// Deleting the accounts also deletes their details, clients and project relations.
	await Container.get(DataSource).getRepository(User).delete({ kind: 'service' });
});

describe('POST /service-accounts', () => {
	test.each([
		['an owner', () => owner],
		['an admin', () => admin],
	])('%s creates a service account with the member role', async (_, actor) => {
		const response = await create(actor(), {
			name: 'Deploy bot',
			description: 'Deploys workflows',
			role: 'global:member',
		});

		expect(response.statusCode).toBe(200);
		const account: ServiceAccountResponse = response.body.data;
		expect(account).toMatchObject({
			name: 'Deploy bot',
			description: 'Deploys workflows',
			role: 'global:member',
			createdBy: expect.objectContaining({ id: actor().id }),
		});
		expect(account.clientId).toEqual(expect.any(String));
		expect(account.clientId).not.toBe(account.id);
	});

	test('gives the account exactly one client at the OAuth server', async () => {
		const account = await createOk();

		const clients = await Container.get(DataSource)
			.getRepository(OAuthClient)
			.findBy({ serviceAccountId: account.id });
		expect(clients).toEqual([
			expect.objectContaining({
				id: account.clientId,
				grantTypes: ['client_credentials'],
				redirectUris: [],
				clientSecret: null,
			}),
		]);
	});

	test('gives the account a personal project', async () => {
		const account = await createOk();

		const project = await Container.get(ProjectRepository).findOneBy({
			type: 'personal',
			creatorId: account.id,
		});
		expect(project).toMatchObject({ name: 'Deploy bot' });
	});

	test('accepts a licensed custom global role', async () => {
		const role = await createCustomRoleWithScopeSlugs(
			['tag:list', 'user:list', 'credential:list'],
			{
				slug: 'global:integration',
				roleType: 'global',
				displayName: 'Integration',
			},
		);

		const account = await createOk({ role: role.slug });

		expect(account.role).toBe(role.slug);
	});

	test.each(['global:owner', 'global:admin', 'global:agent', 'global:chatUser'])(
		'refuses the %s role',
		async (role) => {
			const response = await create(owner, { name: 'Bot', role });

			expect(response.statusCode).toBe(400);
			expect(await countStandaloneAccounts()).toBe(0);
		},
	);

	test('refuses a role that does not exist', async () => {
		expect((await create(owner, { name: 'Bot', role: 'global:missing' })).statusCode).toBe(400);
	});

	test('refuses a custom role that can manage people', async () => {
		const role = await createCustomRoleWithScopeSlugs(['tag:list', 'user:create'], {
			slug: 'global:user-manager',
			roleType: 'global',
			displayName: 'User manager',
		});

		const response = await create(owner, { name: 'Bot', role: role.slug });

		expect(response.statusCode).toBe(400);
		expect(response.body.message).toContain('user:create');
	});

	test('refuses a custom role with a scope outside the allow list', async () => {
		const role = await createCustomRoleWithScopeSlugs(['tag:list', 'apiKey:create'], {
			slug: 'global:key-holder',
			roleType: 'global',
			displayName: 'Key holder',
		});

		const response = await create(owner, { name: 'Bot', role: role.slug });

		expect(response.statusCode).toBe(400);
		expect(response.body.message).toContain('apiKey:create');
		expect(response.body.message).not.toContain('tag:list');
	});

	test('refuses a project role', async () => {
		expect((await create(owner, { name: 'Bot', role: 'project:editor' })).statusCode).toBe(400);
	});

	test('a member cannot create a service account', async () => {
		expect((await create(member, { name: 'Bot', role: 'global:member' })).statusCode).toBe(403);
	});

	test('creates nothing when the client cannot be registered', async () => {
		vi.spyOn(
			Container.get(OAuthClientRepository),
			'registerServiceAccountClient',
		).mockRejectedValue(new Error('Registration failed'));

		const response = await create(owner, { name: 'Bot', role: 'global:member' });

		expect(response.statusCode).toBe(500);
		expect(await countStandaloneAccounts()).toBe(0);
		expect(emit).not.toHaveBeenCalledWith('service-account-created', expect.anything());
	});

	test('sends the audit event with the admin and the account, and no event or hook for people', async () => {
		const account = await createOk();

		expect(emit).toHaveBeenCalledWith(
			'service-account-created',
			expect.objectContaining({
				user: expect.objectContaining({ id: owner.id }),
				serviceAccountId: account.id,
				serviceAccountName: 'Deploy bot',
				role: 'global:member',
				clientId: account.clientId,
			}),
		);
		const eventNames = emit.mock.calls.map(([name]) => String(name));
		expect(eventNames.filter((name) => name.startsWith('user-'))).toEqual([]);
		const hookNames = runHook.mock.calls.map(([name]) => String(name));
		expect(hookNames.filter((name) => name.startsWith('user.'))).toEqual([]);
	});

	test('the account does not show in the user list or the user count', async () => {
		const listUsers = async () =>
			await testServer.authAgentFor(owner).get('/users').query({ take: 100 });
		const before = await listUsers();

		const account = await createOk();

		const after = await listUsers();
		expect(after.statusCode).toBe(200);
		const ids = (after.body.data.items as Array<{ id: string }>).map(({ id }) => id);
		expect(ids).not.toContain(account.id);
		expect(after.body.data.count).toBe(before.body.data.count);
	});
});

describe('GET /service-accounts', () => {
	test('lists the accounts with their role, creator and client ID', async () => {
		const first = await createOk({ name: 'First' });
		const second = await createOk({ name: 'Second' });

		const response = await testServer.authAgentFor(admin).get('/service-accounts');

		expect(response.statusCode).toBe(200);
		expect(response.body.data.count).toBe(2);
		expect(response.body.data.items).toEqual([
			expect.objectContaining({
				id: second.id,
				role: 'global:member',
				createdBy: expect.objectContaining({ id: owner.id }),
				clientId: second.clientId,
			}),
			expect.objectContaining({ id: first.id, clientId: first.clientId }),
		]);
	});

	test('pages the list', async () => {
		await createOk({ name: 'First' });
		const second = await createOk({ name: 'Second' });

		const response = await testServer
			.authAgentFor(owner)
			.get('/service-accounts')
			.query({ skip: 0, take: 1 });

		expect(response.body.data.count).toBe(2);
		expect(response.body.data.items.map(({ id }: { id: string }) => id)).toEqual([second.id]);
	});

	test('leaves out the accounts of agents', async () => {
		await Container.get(ServiceAccountRepository).createWithPersonalProject({
			name: 'Agent',
			role: GLOBAL_AGENT_ROLE,
		});
		const account = await createOk();

		const response = await testServer.authAgentFor(owner).get('/service-accounts');

		expect(response.body.data.items.map(({ id }: { id: string }) => id)).toEqual([account.id]);
	});

	describe('projects', () => {
		test('lists the team projects of each account by name, without its personal project', async () => {
			const withProjects = await createOk({ name: 'Deploy bot' });
			await createOk({ name: 'Report bot' });
			const user = await Container.get(DataSource)
				.getRepository(User)
				.findOneByOrFail({ id: withProjects.id });
			const [platform, research] = await Promise.all([
				createTeamProject('Platform', owner),
				createTeamProject('Product research', owner),
			]);
			await linkUserToProject(user, research, 'project:viewer');
			await linkUserToProject(user, platform, 'project:editor');

			const list = await testServer.authAgentFor(owner).get('/service-accounts').expect(200);
			const one = await testServer
				.authAgentFor(owner)
				.get(`/service-accounts/${withProjects.id}`)
				.expect(200);

			const expected = [
				{ id: platform.id, name: 'Platform' },
				{ id: research.id, name: 'Product research' },
			];
			const items: ServiceAccountResponse[] = list.body.data.items;
			expect(items.find(({ name }) => name === 'Deploy bot')?.projects).toEqual(expected);
			expect(items.find(({ name }) => name === 'Report bot')?.projects).toEqual([]);
			expect(one.body.data.projects).toEqual(expected);
		});
	});

	describe('search', () => {
		const namesFor = async (search: string) => {
			const response = await testServer
				.authAgentFor(owner)
				.get('/service-accounts')
				.query({ search });
			return {
				count: response.body.data.count,
				names: response.body.data.items.map(({ name }: { name: string }) => name),
			};
		};

		test('matches part of the name, in any case, and counts only the matches', async () => {
			await createOk({ name: 'Deploy bot' });
			await createOk({ name: 'Report bot' });
			await createOk({ name: 'Backup' });

			expect(await namesFor('BOT')).toEqual({ count: 2, names: ['Report bot', 'Deploy bot'] });
			expect(await namesFor('deploy')).toEqual({ count: 1, names: ['Deploy bot'] });
		});

		test('matches a percent sign and an underscore literally', async () => {
			await createOk({ name: '100% sync' });
			await createOk({ name: 'nightly_job' });
			await createOk({ name: 'Other' });

			expect((await namesFor('%')).names).toEqual(['100% sync']);
			expect((await namesFor('_')).names).toEqual(['nightly_job']);
		});

		test('returns nothing when no name matches', async () => {
			await createOk({ name: 'Deploy bot' });

			expect(await namesFor('missing')).toEqual({ count: 0, names: [] });
		});

		test('an empty search lists all accounts', async () => {
			await createOk({ name: 'Deploy bot' });
			await createOk({ name: 'Report bot' });

			expect((await namesFor('  ')).count).toBe(2);
		});

		test('leaves out the accounts of agents that match', async () => {
			await Container.get(ServiceAccountRepository).createWithPersonalProject({
				name: 'Support bot',
				role: GLOBAL_AGENT_ROLE,
			});
			await createOk({ name: 'Deploy bot' });

			expect((await namesFor('bot')).names).toEqual(['Deploy bot']);
		});
	});

	test('a member cannot list service accounts', async () => {
		expect((await testServer.authAgentFor(member).get('/service-accounts')).statusCode).toBe(403);
	});
});

describe('GET /service-accounts/:id', () => {
	test('reads one account', async () => {
		const account = await createOk({ description: 'Deploys workflows' });

		const response = await testServer.authAgentFor(admin).get(`/service-accounts/${account.id}`);

		expect(response.statusCode).toBe(200);
		expect(response.body.data).toEqual(account);
	});

	test('does not find an ID that is not a UUID', async () => {
		const response = await testServer.authAgentFor(owner).get('/service-accounts/not-a-uuid');

		expect(response.statusCode).toBe(404);
	});

	test('does not find the account of an agent', async () => {
		const { serviceAccount } = await Container.get(
			ServiceAccountRepository,
		).createWithPersonalProject({ name: 'Agent', role: GLOBAL_AGENT_ROLE });

		const response = await testServer
			.authAgentFor(owner)
			.get(`/service-accounts/${serviceAccount.id}`);

		expect(response.statusCode).toBe(404);
	});

	test('a member cannot read a service account', async () => {
		const account = await createOk();

		const response = await testServer.authAgentFor(member).get(`/service-accounts/${account.id}`);

		expect(response.statusCode).toBe(403);
	});
});

describe('sharing with a service account', () => {
	async function sharingCandidateIds(by: User) {
		const response = await testServer
			.authAgentFor(by)
			.get('/projects/sharing-candidates')
			.query({ take: 100, skip: 0 });
		expect(response.statusCode).toBe(200);
		return (response.body.data as Array<{ id: string }>).map(({ id }) => id);
	}

	async function personalProjectIdOf(accountId: string) {
		const project = await Container.get(ProjectRepository).findOneByOrFail({
			type: 'personal',
			creatorId: accountId,
		});
		return project.id;
	}

	test('a member can pick the personal project of a service account', async () => {
		const account = await createOk();

		expect(await sharingCandidateIds(member)).toContain(await personalProjectIdOf(account.id));
	});

	test('with the flag off, nobody can pick it', async () => {
		const account = await createOk();
		vi.stubEnv(FLAG, '');

		const projectId = await personalProjectIdOf(account.id);
		expect(await sharingCandidateIds(member)).not.toContain(projectId);
		expect(await sharingCandidateIds(owner)).not.toContain(projectId);
	});

	test('the accounts of agents stay out while the agents switch is off', async () => {
		const { project } = await Container.get(ServiceAccountRepository).createWithPersonalProject({
			name: 'Agent',
			role: GLOBAL_AGENT_ROLE,
		});
		Container.get(AgentsConfig).serviceAccountsEnabled = false;

		expect(await sharingCandidateIds(owner)).not.toContain(project.id);
		expect(await sharingCandidateIds(member)).not.toContain(project.id);
	});

	test('a service account with the member role holds the member role', async () => {
		const account = await createOk();

		const stored = await Container.get(ServiceAccountRepository).findStandaloneAccountById(
			account.id,
		);
		expect(stored?.role.slug).toBe(GLOBAL_MEMBER_ROLE.slug);
	});
});
