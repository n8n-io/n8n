import type { ServiceAccountResponse } from '@n8n/api-types';
import { EventService } from '@n8n/backend-services';
import {
	createTeamProject,
	createWorkflow,
	getPersonalProject,
	linkUserToProject,
} from '@n8n/backend-test-utils';
import { LICENSE_FEATURES } from '@n8n/constants';
import {
	GLOBAL_AGENT_ROLE,
	GLOBAL_MEMBER_ROLE,
	Project,
	ProjectRelation,
	ServiceAccountRepository,
	User,
	WorkflowEntity,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import type { MockInstance } from 'vitest';
import { v7 as uuidv7 } from 'uuid';

import { ExternalHooks } from '@/external-hooks';
import { OwnershipService } from '@/services/ownership.service';
import { ServiceAccountService } from '@/services/service-account.service';
import { OAuthClientCredential } from '@/modules/oauth-server/database/entities/oauth-client-credential.entity';
import { OAuthClient } from '@/modules/oauth-server/database/entities/oauth-client.entity';
import { createCustomRoleWithScopeSlugs } from '@test-integration/db/roles';
import { createAdmin, createMember, createOwner } from '@test-integration/db/users';
import * as utils from '@test-integration/utils';

const FLAG = 'N8N_ENV_FEAT_SERVICE_ACCOUNTS';

const testServer = utils.setupTestServer({
	endpointGroups: ['service-accounts', 'users'],
	modules: ['oauth-server'],
	enabledFeatures: [LICENSE_FEATURES.CUSTOM_ROLES],
});

let owner: User;
let admin: User;
let member: User;
let emit: MockInstance;
let runHook: MockInstance;

const repo = <T extends object>(entity: new () => T) =>
	Container.get(DataSource).getRepository<T>(entity);

async function createAccount(name = 'Deploy bot'): Promise<ServiceAccountResponse> {
	const response = await testServer
		.authAgentFor(owner)
		.post('/service-accounts')
		.send({ name, description: 'Deploys workflows', role: 'global:member' });
	expect(response.statusCode).toBe(200);
	return response.body.data;
}

async function listAccounts(): Promise<ServiceAccountResponse[]> {
	const response = await testServer.authAgentFor(owner).get('/service-accounts');
	return response.body.data.items;
}

/** The names of the events and hooks that the action sent, without the ones before it. */
function sentEventsAndHooks() {
	return {
		events: emit.mock.calls.map(([name]) => String(name)),
		hooks: runHook.mock.calls.map(([name]) => String(name)),
	};
}

beforeAll(async () => {
	owner = await createOwner();
	admin = await createAdmin();
	member = await createMember();
});

beforeEach(() => {
	vi.stubEnv(FLAG, 'true');
});

afterEach(async () => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	await repo(User).delete({ kind: 'service' });
});

/** Spies on events and hooks from here on, so the creation in the test setup does not count. */
function watchEventsAndHooks() {
	emit = vi.spyOn(Container.get(EventService), 'emit');
	runHook = vi.spyOn(Container.get(ExternalHooks), 'run');
}

describe('PATCH /service-accounts/:id', () => {
	test('an admin changes the name, the description and the role', async () => {
		const account = await createAccount();
		const role = await createCustomRoleWithScopeSlugs(['tag:list', 'credential:list'], {
			slug: 'global:integration',
			roleType: 'global',
			displayName: 'Integration',
		});
		watchEventsAndHooks();

		const response = await testServer
			.authAgentFor(admin)
			.patch(`/service-accounts/${account.id}`)
			.send({ name: 'Release bot', description: 'Releases', role: role.slug });

		expect(response.statusCode).toBe(200);
		expect(response.body.data).toMatchObject({
			name: 'Release bot',
			description: 'Releases',
			role: role.slug,
		});
		expect((await listAccounts())[0]).toMatchObject({ name: 'Release bot', role: role.slug });
		expect(emit).toHaveBeenCalledWith(
			'service-account-updated',
			expect.objectContaining({
				user: expect.objectContaining({ id: admin.id }),
				serviceAccountId: account.id,
				serviceAccountName: 'Release bot',
				changedFields: ['name', 'description', 'role'],
				previousName: 'Deploy bot',
				previousRole: 'global:member',
				role: role.slug,
			}),
		);
	});

	test('a new name also renames the personal project and the client', async () => {
		const account = await createAccount();

		await testServer
			.authAgentFor(owner)
			.patch(`/service-accounts/${account.id}`)
			.send({ name: 'Release bot' })
			.expect(200);

		const project = await repo(Project).findOneByOrFail({
			type: 'personal',
			creatorId: account.id,
		});
		expect(project.name).toBe('Release bot');
		expect(await repo(OAuthClient).findOneByOrFail({ serviceAccountId: account.id })).toMatchObject(
			{ name: 'Release bot' },
		);
	});

	test('an empty description removes the description', async () => {
		const account = await createAccount();
		watchEventsAndHooks();

		const response = await testServer
			.authAgentFor(owner)
			.patch(`/service-accounts/${account.id}`)
			.send({ description: '' });

		expect(response.body.data.description).toBeNull();
		const [, event] = emit.mock.calls.find(([name]) => name === 'service-account-updated') ?? [];
		expect(event).toMatchObject({ changedFields: ['description'] });
		expect(event).not.toHaveProperty('previousName');
		expect(event).not.toHaveProperty('previousRole');
	});

	test.each(['global:owner', 'global:admin', 'global:agent', 'global:chatUser'])(
		'refuses a change to the %s role',
		async (role) => {
			const account = await createAccount();

			const response = await testServer
				.authAgentFor(owner)
				.patch(`/service-accounts/${account.id}`)
				.send({ role });

			expect(response.statusCode).toBe(400);
			expect((await listAccounts())[0].role).toBe('global:member');
		},
	);

	test('refuses a change to a custom role with a scope outside the allow list', async () => {
		const account = await createAccount();
		const role = await createCustomRoleWithScopeSlugs(['tag:list', 'user:create'], {
			slug: 'global:people-manager',
			roleType: 'global',
			displayName: 'People manager',
		});

		const response = await testServer
			.authAgentFor(owner)
			.patch(`/service-accounts/${account.id}`)
			.send({ role: role.slug });

		expect(response.statusCode).toBe(400);
		expect(response.body.message).toContain('user:create');
	});

	test('refuses a request that changes nothing', async () => {
		const account = await createAccount();

		const response = await testServer
			.authAgentFor(owner)
			.patch(`/service-accounts/${account.id}`)
			.send({});

		expect(response.statusCode).toBe(400);
	});

	test('sends no event when the values are the same', async () => {
		const account = await createAccount();
		watchEventsAndHooks();

		await testServer
			.authAgentFor(owner)
			.patch(`/service-accounts/${account.id}`)
			.send({ name: account.name, role: account.role })
			.expect(200);

		expect(emit).not.toHaveBeenCalledWith('service-account-updated', expect.anything());
	});
});

describe('the cache of project owners', () => {
	test('a role change replaces the cached role of the account as the owner of its project', async () => {
		const account = await createAccount();
		const role = await createCustomRoleWithScopeSlugs(['tag:list'], {
			slug: 'global:cache-check',
			roleType: 'global',
			displayName: 'Cache check',
		});
		const ownership = Container.get(OwnershipService);
		const { id: projectId } = await getPersonalProject({ id: account.id } as User);
		// Read once, so that the owner and its role are in the cache.
		expect((await ownership.getPersonalProjectOwnerCached(projectId))?.role.slug).toBe(
			'global:member',
		);

		await testServer
			.authAgentFor(owner)
			.patch(`/service-accounts/${account.id}`)
			.send({ role: role.slug })
			.expect(200);

		expect((await ownership.getPersonalProjectOwnerCached(projectId))?.role.slug).toBe(role.slug);
	});
});

describe('POST /service-accounts/:id/disable and /enable', () => {
	test('an admin disables an account, the list shows it, and enable reverses it', async () => {
		const account = await createAccount();
		watchEventsAndHooks();

		const disabled = await testServer
			.authAgentFor(admin)
			.post(`/service-accounts/${account.id}/disable`);

		expect(disabled.statusCode).toBe(200);
		expect(disabled.body.data.disabled).toBe(true);
		expect((await listAccounts())[0].disabled).toBe(true);
		expect(emit).toHaveBeenCalledWith(
			'service-account-disabled',
			expect.objectContaining({
				user: expect.objectContaining({ id: admin.id }),
				serviceAccountId: account.id,
				serviceAccountName: 'Deploy bot',
			}),
		);

		const enabled = await testServer
			.authAgentFor(admin)
			.post(`/service-accounts/${account.id}/enable`);

		expect(enabled.body.data.disabled).toBe(false);
		expect((await listAccounts())[0].disabled).toBe(false);
		expect(emit).toHaveBeenCalledWith(
			'service-account-enabled',
			expect.objectContaining({ serviceAccountId: account.id }),
		);
	});

	test('disabling a disabled account changes nothing and sends no second event', async () => {
		const account = await createAccount();
		await testServer.authAgentFor(owner).post(`/service-accounts/${account.id}/disable`);
		watchEventsAndHooks();

		const response = await testServer
			.authAgentFor(owner)
			.post(`/service-accounts/${account.id}/disable`);

		expect(response.body.data.disabled).toBe(true);
		expect(emit).not.toHaveBeenCalledWith('service-account-disabled', expect.anything());
	});
});

describe('DELETE /service-accounts/:id', () => {
	test('an admin deletes an account with its client, credentials, memberships and project', async () => {
		const account = await createAccount();
		const client = await repo(OAuthClient).findOneByOrFail({ serviceAccountId: account.id });
		await repo(OAuthClientCredential).save({
			id: uuidv7(),
			clientId: client.id,
			name: 'Secret',
			type: 'client_secret',
			verifier: 'hash',
			expiresAt: null,
			createdById: owner.id,
			lastUsedAt: null,
			revokedAt: null,
			revokedById: null,
		});
		const teamProject = await createTeamProject('Platform', owner);
		const user = await repo(User).findOneByOrFail({ id: account.id });
		await linkUserToProject(user, teamProject, 'project:editor');
		const personalProject = await getPersonalProject(user);
		const workflow = await createWorkflow({}, personalProject);
		watchEventsAndHooks();

		const response = await testServer.authAgentFor(admin).delete(`/service-accounts/${account.id}`);

		expect(response.statusCode).toBe(200);
		expect(await listAccounts()).toEqual([]);
		expect(await repo(OAuthClient).countBy({ id: client.id })).toBe(0);
		expect(await repo(OAuthClientCredential).countBy({ clientId: client.id })).toBe(0);
		expect(await repo(ProjectRelation).countBy({ userId: account.id })).toBe(0);
		expect(await repo(Project).countBy({ id: personalProject.id })).toBe(0);
		expect(await repo(WorkflowEntity).countBy({ id: workflow.id })).toBe(0);
		expect(await repo(Project).countBy({ id: teamProject.id })).toBe(1);
		expect(emit).toHaveBeenCalledWith(
			'service-account-deleted',
			expect.objectContaining({
				user: expect.objectContaining({ id: admin.id }),
				serviceAccountId: account.id,
				serviceAccountName: 'Deploy bot',
			}),
		);
	});
});

// An account that a trusted source provisioned has no creator and no client at the OAuth server.
describe('an account with no creator and no client', () => {
	const createProvisionedAccount = async () => {
		const { serviceAccount } = await Container.get(
			ServiceAccountRepository,
		).createWithPersonalProject({ name: 'client-a', role: GLOBAL_MEMBER_ROLE });
		return serviceAccount;
	};

	test('shows in the list', async () => {
		const account = await createProvisionedAccount();

		expect(await listAccounts()).toEqual([
			expect.objectContaining({
				id: account.id,
				name: 'client-a',
				role: 'global:member',
				clientId: null,
				createdBy: null,
				disabled: false,
			}),
		]);
	});

	test('an admin renames, disables and deletes it', async () => {
		const account = await createProvisionedAccount();
		const agent = testServer.authAgentFor(admin);

		const renamed = await agent
			.patch(`/service-accounts/${account.id}`)
			.send({ name: 'Deploy bot' });
		const disabled = await agent.post(`/service-accounts/${account.id}/disable`);

		expect(renamed.statusCode).toBe(200);
		expect(disabled.statusCode).toBe(200);
		expect(await listAccounts()).toEqual([
			expect.objectContaining({
				id: account.id,
				name: 'Deploy bot',
				disabled: true,
				clientId: null,
			}),
		]);
		expect(await repo(Project).countBy({ creatorId: account.id, name: 'Deploy bot' })).toBe(1);

		const deleted = await agent.delete(`/service-accounts/${account.id}`);

		expect(deleted.statusCode).toBe(200);
		expect(await listAccounts()).toEqual([]);
		expect(await repo(Project).countBy({ creatorId: account.id })).toBe(0);
	});
});

describe('writes that race with another request', () => {
	const repository = () => Container.get(ServiceAccountRepository);

	test('setDisabled changes a row only when the account is in the other state', async () => {
		const account = await createAccount();

		expect(await repository().setDisabled(account.id, true)).toBe(true);
		expect(await repository().setDisabled(account.id, true)).toBe(false);
		expect(await repository().setDisabled(account.id, false)).toBe(true);
	});

	test('setDisabled and update change nothing for a deleted account', async () => {
		const account = await createAccount();
		await repo(User).delete({ id: account.id });

		expect(await repository().setDisabled(account.id, true)).toBe(false);
		expect(await repository().update(account.id, { name: 'Gone' })).toBe(false);
	});

	test('a disable that another request already made sends no second event', async () => {
		const account = await createAccount();
		// The other request flips the state between the lookup and this write.
		vi.spyOn(repository(), 'setDisabled').mockResolvedValue(false);
		watchEventsAndHooks();

		const response = await testServer
			.authAgentFor(owner)
			.post(`/service-accounts/${account.id}/disable`);

		expect(response.statusCode).toBe(200);
		expect(emit).not.toHaveBeenCalledWith('service-account-disabled', expect.anything());
	});

	test('an update of an account that another request deleted answers 404 and sends no event', async () => {
		const account = await createAccount();
		// The other request deletes it between the first lookup and the locked read.
		vi.spyOn(repository(), 'findStandaloneAccountByIdForUpdate').mockResolvedValue(null);
		watchEventsAndHooks();

		const response = await testServer
			.authAgentFor(owner)
			.patch(`/service-accounts/${account.id}`)
			.send({ name: 'Release bot' });

		expect(response.statusCode).toBe(404);
		expect(emit).not.toHaveBeenCalledWith('service-account-updated', expect.anything());
	});

	test('the event of an update names the values that its own write replaced', async () => {
		const account = await createAccount();
		const stale = await repository().findStandaloneAccountById(account.id);
		// Another request renames the account after the first lookup of this one.
		await repository().update(account.id, { name: 'Release bot' });
		vi.spyOn(repository(), 'findStandaloneAccountById').mockResolvedValueOnce(stale);
		watchEventsAndHooks();

		const response = await testServer
			.authAgentFor(owner)
			.patch(`/service-accounts/${account.id}`)
			.send({ name: 'Final bot' });

		expect(response.statusCode).toBe(200);
		expect(emit).toHaveBeenCalledWith(
			'service-account-updated',
			expect.objectContaining({
				serviceAccountName: 'Final bot',
				changedFields: ['name'],
				previousName: 'Release bot',
			}),
		);
	});

	test('an update to the value that another request already set sends no event', async () => {
		const account = await createAccount();
		const stale = await repository().findStandaloneAccountById(account.id);
		await repository().update(account.id, { name: 'Release bot' });
		vi.spyOn(repository(), 'findStandaloneAccountById').mockResolvedValueOnce(stale);
		watchEventsAndHooks();

		const response = await testServer
			.authAgentFor(owner)
			.patch(`/service-accounts/${account.id}`)
			.send({ name: 'Release bot' });

		expect(response.statusCode).toBe(200);
		expect(response.body.data.name).toBe('Release bot');
		expect(emit).not.toHaveBeenCalledWith('service-account-updated', expect.anything());
	});
});

test('a delete that loses a race with another delete answers 404 and sends no event', async () => {
	const account = await createAccount();
	vi.spyOn(Container.get(ServiceAccountService), 'remove').mockResolvedValue(false);
	watchEventsAndHooks();

	const response = await testServer.authAgentFor(owner).delete(`/service-accounts/${account.id}`);

	expect(response.statusCode).toBe(404);
	expect(emit).not.toHaveBeenCalledWith('service-account-deleted', expect.anything());
});

describe('every lifecycle action', () => {
	type Action = {
		method: 'patch' | 'post' | 'delete';
		path: (id: string) => string;
		body?: Record<string, unknown>;
	};
	const update: Action = {
		method: 'patch',
		path: (id) => `/service-accounts/${id}`,
		body: { name: 'New name' },
	};
	const disable: Action = { method: 'post', path: (id) => `/service-accounts/${id}/disable` };
	const enable: Action = { method: 'post', path: (id) => `/service-accounts/${id}/enable` };
	const remove: Action = { method: 'delete', path: (id) => `/service-accounts/${id}` };
	const actions: Array<[string, Action]> = [
		['update', update],
		['disable', disable],
		['enable', enable],
		['delete', remove],
	];

	async function call(by: User, { method, path, body }: Action, id: string) {
		const agent = testServer.authAgentFor(by);
		const request =
			method === 'patch'
				? agent.patch(path(id))
				: method === 'post'
					? agent.post(path(id))
					: agent.delete(path(id));
		return body ? await request.send(body) : await request;
	}

	test.each(actions)('a member cannot %s a service account', async (_, action) => {
		const account = await createAccount();

		expect((await call(member, action, account.id)).statusCode).toBe(403);
		expect((await listAccounts()).map(({ id }) => id)).toEqual([account.id]);
	});

	test.each(actions)('cannot %s the account of an agent', async (_, action) => {
		const { serviceAccount } = await Container.get(
			ServiceAccountRepository,
		).createWithPersonalProject({ name: 'Agent', role: GLOBAL_AGENT_ROLE });

		expect((await call(owner, action, serviceAccount.id)).statusCode).toBe(404);
		expect(await repo(User).countBy({ id: serviceAccount.id })).toBe(1);
	});

	test.each(actions)(
		'%s sends no event or cloud hook that is meant for people',
		async (_, action) => {
			const account = await createAccount();
			if (_ === 'enable') {
				await testServer.authAgentFor(owner).post(`/service-accounts/${account.id}/disable`);
			}
			watchEventsAndHooks();

			await call(owner, action, account.id);

			const { events, hooks } = sentEventsAndHooks();
			// The internal `user-deleted` event cleans up module data; its relays skip service accounts.
			expect(events.filter((name) => name.startsWith('user-') && name !== 'user-deleted')).toEqual(
				[],
			);
			expect(hooks.filter((name) => name.startsWith('user.'))).toEqual([]);
		},
	);
});

describe('the user management for people', () => {
	test('cannot delete a service account', async () => {
		const account = await createAccount();

		const response = await testServer.authAgentFor(owner).delete(`/users/${account.id}`);

		expect(response.statusCode).toBe(400);
		expect(response.body.message).toContain('service account');
		expect((await listAccounts()).map(({ id }) => id)).toEqual([account.id]);
	});
});
