import { EventService, RoleCacheService } from '@n8n/backend-services';
import {
	createTeamProject,
	createWorkflow,
	linkUserToProject,
	mockInstance,
	testDb,
} from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import { AuthRolesService, GLOBAL_MEMBER_ROLE, ServiceAccountRepository, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { FeatureNotLicensedError } from '@/errors/feature-not-licensed.error';
import { Telemetry } from '@/telemetry';
import { LocalesService } from '@/services/locales/locales.service';
import { CHANGE_ROLE_ERROR_MESSAGES, UserService } from '@/services/user.service';
import { createCustomRoleWithScopeSlugs, createRole } from '@test-integration/db/roles';
import {
	addApiKey,
	createAdminWithApiKey,
	createMember,
	createMemberWithApiKey,
	createOwner,
	createOwnerWithApiKey,
	createUser,
	getUserById,
} from '@test-integration/db/users';
import { setupTestServer } from '@test-integration/utils';

describe('Users in Public API', () => {
	const testServer = setupTestServer({ endpointGroups: ['publicApi'] });

	mockInstance(Telemetry);

	beforeAll(async () => {
		await testDb.init();
	});

	beforeEach(async () => {
		await testDb.truncate(['User']);
	});

	describe('GET /users', () => {
		it('if not authenticated, should reject', async () => {
			const response = await testServer.publicApiAgentWithApiKey('').get('/users');

			expect(response.status).toBe(401);
		});

		it('if missing scope, should reject', async () => {
			const memberWithoutScope = await createMemberWithApiKey({ scopes: ['user:read'] });

			const response = await testServer.publicApiAgentFor(memberWithoutScope).get('/users');

			expect(response.status).toBe(403);
			expect(response.body).toHaveProperty('message', 'Forbidden');
		});

		it('with a non-numeric limit, should reject', async () => {
			const owner = await createOwnerWithApiKey();

			const response = await testServer
				.publicApiAgentFor(owner)
				.get('/users')
				.query({ limit: 'abc' });

			expect(response.status).toBe(400);
			expect(response.body).toStrictEqual({
				message: 'request/query/limit Param `limit` must be a valid integer',
			});
		});

		it('with an invalid includeRole, should reject', async () => {
			const owner = await createOwnerWithApiKey();

			const response = await testServer
				.publicApiAgentFor(owner)
				.get('/users')
				.query({ includeRole: 'not-a-boolean' });

			expect(response.status).toBe(400);
			expect(response.body).toStrictEqual({
				message:
					"request/query/includeRole Invalid enum value. Expected 'true' | 'false', received 'not-a-boolean'",
			});
		});

		it('should reject an invalid cursor', async () => {
			const owner = await createOwnerWithApiKey();

			const response = await testServer
				.publicApiAgentFor(owner)
				.get('/users')
				.query({ cursor: 'not-a-cursor' });

			expect(response.status).toBe(400);
			expect(response.body).toHaveProperty('message', 'An invalid cursor was provided');
		});

		it('should return users with roles', async () => {
			const owner = await createOwnerWithApiKey();
			const includeRole = true;

			await createMember();
			await createMember();
			await createMember();

			const response = await testServer
				.publicApiAgentFor(owner)
				.get('/users')
				.query({ includeRole });

			expect(response.status).toBe(200);
			const { data: users } = response.body;

			expect(users).toHaveLength(4);
			users.forEach((user: any) => {
				expect(user).toHaveProperty('id');
				expect(user).toHaveProperty('email');
				expect(user).toHaveProperty('firstName');
				expect(user).toHaveProperty('lastName');
				expect(user).toHaveProperty('createdAt');
				expect(user).toHaveProperty('updatedAt');
				expect(user).toHaveProperty('isPending');
				expect(user).toHaveProperty('role');
				expect(user).toHaveProperty('mfaEnabled');
			});

			const members = users.filter((user: any) => user.role === 'global:member');
			expect(members).toHaveLength(3);
			const owners = users.filter((user: any) => user.role === 'global:owner');
			expect(owners).toHaveLength(1);
		});

		it('should return mfaEnabled status for users', async () => {
			const owner = await createOwnerWithApiKey();
			const memberWithMfa = await createMember();
			// Manually enable MFA for this member
			const { PersonRepository } = await import('@n8n/db');
			const { Container } = await import('@n8n/di');
			await Container.get(PersonRepository).save(
				Object.assign(memberWithMfa, { mfaEnabled: true }),
			);

			const memberWithoutMfa = await createMember();

			const response = await testServer.publicApiAgentFor(owner).get('/users');

			expect(response.status).toBe(200);
			const { data: users } = response.body;

			const userWithMfa = users.find((u: any) => u.id === memberWithMfa.id);
			const userWithoutMfa = users.find((u: any) => u.id === memberWithoutMfa.id);

			expect(userWithMfa).toHaveProperty('mfaEnabled', true);
			expect(userWithoutMfa).toHaveProperty('mfaEnabled', false);
		});

		describe('with a service account', () => {
			const createServiceAccount = async () =>
				await Container.get(ServiceAccountRepository).create({
					name: 'Deploy bot',
					role: GLOBAL_MEMBER_ROLE,
				});
			const idsOf = (users: Array<{ id: string }>) => users.map(({ id }) => id).sort();

			it('should return persons only', async () => {
				const owner = await createOwnerWithApiKey();
				const member = await createMember();
				await createServiceAccount();

				const response = await testServer
					.publicApiAgentFor(owner)
					.get('/users')
					.query({ limit: 2 });

				expect(response.status).toBe(200);
				expect(idsOf(response.body.data)).toEqual([owner.id, member.id].sort());
				// The count covers persons only, so a full page of persons is the last page.
				expect(response.body.nextCursor).toBeNull();
			});

			it('should return persons only when filtering by project', async () => {
				const owner = await createOwnerWithApiKey();
				const member = await createMember();
				const serviceAccount = await createServiceAccount();
				const project = await createTeamProject('service-account-project', member);
				await linkUserToProject(serviceAccount, project, 'project:editor');

				const response = await testServer
					.publicApiAgentFor(owner)
					.get('/users')
					.query({ projectId: project.id });

				expect(response.status).toBe(200);
				expect(idsOf(response.body.data)).toEqual([member.id]);
			});
		});
	});

	describe('GET /users/:id', () => {
		it('if not authenticated, should reject', async () => {
			const member = await createMember();

			const response = await testServer.publicApiAgentWithApiKey('').get(`/users/${member.id}`);

			expect(response.status).toBe(401);
		});

		it('should return a user with role', async () => {
			const owner = await createOwnerWithApiKey();
			const member = await createMember();
			const includeRole = true;

			const response = await testServer
				.publicApiAgentFor(owner)
				.get(`/users/${member.id}`)
				.query({ includeRole });

			expect(response.status).toBe(200);
			const returnedUser = response.body;

			expect(returnedUser).toHaveProperty('id', member.id);
			expect(returnedUser).toHaveProperty('email', member.email);
			expect(returnedUser).toHaveProperty('firstName', member.firstName);
			expect(returnedUser).toHaveProperty('lastName', member.lastName);
			expect(returnedUser).toHaveProperty('createdAt');
			expect(returnedUser).toHaveProperty('updatedAt');
			expect(returnedUser).toHaveProperty('isPending', member.isPending);
			expect(returnedUser).toHaveProperty('role', 'global:member');
			expect(returnedUser).toHaveProperty('mfaEnabled', false);
		});

		it('should return mfaEnabled status for a single user', async () => {
			const owner = await createOwnerWithApiKey();
			const member = await createMember();
			// Enable MFA for this member
			const { PersonRepository } = await import('@n8n/db');
			const { Container } = await import('@n8n/di');
			await Container.get(PersonRepository).save(Object.assign(member, { mfaEnabled: true }));

			const response = await testServer.publicApiAgentFor(owner).get(`/users/${member.id}`);

			expect(response.status).toBe(200);
			const returnedUser = response.body;

			expect(returnedUser).toHaveProperty('mfaEnabled', true);
		});

		it('if the identifier is neither a valid ID nor a valid email, should reject', async () => {
			const owner = await createOwnerWithApiKey();

			const response = await testServer.publicApiAgentFor(owner).get('/users/not-an-id');

			expect(response.status).toBe(400);
			expect(response.body).toStrictEqual({
				message: 'request/params/userId must be a valid ID or email',
			});
		});
	});

	describe('POST /users', () => {
		it('if not authenticated, should reject', async () => {
			const payload = { email: 'test@test.com', role: 'global:admin' };

			const response = await testServer.publicApiAgentWithApiKey('').post('/users').send(payload);

			expect(response.status).toBe(401);
		});

		it('if missing scope, should reject', async () => {
			testServer.license.enable('feat:advancedPermissions');
			const member = await createMemberWithApiKey();
			const payload = [{ email: 'test@test.com', role: 'global:admin' }];

			const response = await testServer.publicApiAgentFor(member).post('/users').send(payload);

			expect(response.status).toBe(403);
			expect(response.body).toHaveProperty('message', 'Forbidden');
		});

		it('should fail if role does not exist', async () => {
			testServer.license.enable('feat:advancedPermissions');
			const owner = await createOwnerWithApiKey();
			const payload = [{ email: 'test@test.com', role: 'non-existing-role' }];

			const response = await testServer.publicApiAgentFor(owner).post('/users').send(payload);

			expect(response.status).toBe(400);
			expect(response.body).toHaveProperty('message', 'Role non-existing-role does not exist');
		});

		it('should create a user', async () => {
			testServer.license.enable('feat:advancedPermissions');
			const owner = await createOwnerWithApiKey();
			const payload = [{ email: 'test@test.com', role: 'global:admin' }];
			const emit = vi.spyOn(Container.get(EventService), 'emit');

			const response = await testServer.publicApiAgentFor(owner).post('/users').send(payload);

			expect(response.status).toBe(201);
			expect(emit).toHaveBeenCalledWith(
				'user-invited',
				expect.objectContaining({ publicApi: 'other' }),
			);
			emit.mockRestore();

			expect(response.body).toHaveLength(1);

			const [result] = response.body;
			const { user: returnedUser, error } = result;
			const payloadUser = payload[0];

			expect(returnedUser).toHaveProperty('email', payload[0].email);
			expect(typeof returnedUser.inviteAcceptUrl).toBe('string');
			expect(typeof returnedUser.emailSent).toBe('boolean');
			expect(error).toBe('');

			const storedUser = await getUserById(returnedUser.id);
			expect(returnedUser.id).toBe(storedUser.id);
			expect(returnedUser.email).toBe(storedUser.toIUser().email);
			expect(returnedUser.email).toBe(payloadUser.email);
			expect(storedUser.role.slug).toBe(payloadUser.role);
		});

		it('should create a user with an existing custom role', async () => {
			testServer.license.enable('feat:advancedPermissions');
			const owner = await createOwnerWithApiKey();
			const customRole = 'custom:role';
			await createRole({ slug: customRole, displayName: 'Custom role', roleType: 'global' });
			const payload = [{ email: 'test@test.com', role: customRole }];

			const response = await testServer.publicApiAgentFor(owner).post('/users').send(payload);

			expect(response.status).toBe(201);
		});
	});

	describe('DELETE /users/:id', () => {
		it('if not authenticated, should reject', async () => {
			const member = await createMember();

			const response = await testServer.publicApiAgentWithApiKey('').delete(`/users/${member.id}`);

			expect(response.status).toBe(401);
		});

		it('if missing scope, should reject', async () => {
			testServer.license.enable('feat:advancedPermissions');
			const member = await createMemberWithApiKey();
			const secondMember = await createMember();

			const response = await testServer
				.publicApiAgentFor(member)
				.delete(`/users/${secondMember.id}`);

			expect(response.status).toBe(403);
			expect(response.body).toHaveProperty('message', 'Forbidden');
		});

		it('should delete a user', async () => {
			testServer.license.enable('feat:advancedPermissions');
			const owner = await createOwnerWithApiKey();
			const member = await createMember();
			const workflow = await createWorkflow({}, member);
			const emit = vi.spyOn(Container.get(EventService), 'emit');

			const response = await testServer.publicApiAgentFor(owner).delete(`/users/${member.id}`);

			expect(response.status).toBe(204);
			expect(emit).toHaveBeenCalledWith(
				'user-deleted',
				expect.objectContaining({ targetUserId: member.id, publicApi: 'other' }),
			);
			expect(emit).toHaveBeenCalledWith(
				'workflow-deleted',
				expect.objectContaining({ workflowId: workflow.id, publicApi: 'other' }),
			);
			emit.mockRestore();
			await expect(getUserById(member.id)).rejects.toThrow();
		});

		it('if the id is not a valid UUID, should reject', async () => {
			const owner = await createOwnerWithApiKey();

			const response = await testServer.publicApiAgentFor(owner).delete('/users/not-an-id');

			expect(response.status).toBe(400);
			expect(response.body).toStrictEqual({
				message: 'request/params/userId must be a valid ID',
			});
		});
	});

	describe('PATCH /users/:id/role', () => {
		it('if not authenticated, should reject', async () => {
			const member = await createMember();

			const response = await testServer
				.publicApiAgentWithApiKey('')
				.patch(`/users/${member.id}/role`);

			expect(response.status).toBe(401);
		});

		it('if not licensed, should reject', async () => {
			const owner = await createOwnerWithApiKey();
			const member = await createMember();
			const payload = { newRoleName: 'global:admin' };

			const response = await testServer
				.publicApiAgentFor(owner)
				.patch(`/users/${member.id}/role`)
				.send(payload);

			expect(response.status).toBe(403);
			expect(response.body).toHaveProperty(
				'message',
				new FeatureNotLicensedError('feat:advancedPermissions').message,
			);
		});

		it('if missing scope, should reject', async () => {
			testServer.license.enable('feat:advancedPermissions');
			const member = await createMemberWithApiKey();
			const secondMember = await createMember();
			const payload = { newRoleName: 'global:admin' };

			const response = await testServer
				.publicApiAgentFor(member)
				.patch(`/users/${secondMember.id}/role`)
				.send(payload);

			expect(response.status).toBe(403);
			expect(response.body).toHaveProperty('message', 'Forbidden');
		});

		it('should return a 400 on invalid payload', async () => {
			testServer.license.enable('feat:advancedPermissions');
			const owner = await createOwnerWithApiKey();
			const member = await createMember();
			const payload = { newRoleName: 'invalid' };

			const response = await testServer
				.publicApiAgentFor(owner)
				.patch(`/users/${member.id}/role`)
				.send(payload);

			expect(response.status).toBe(400);
		});

		it('if the id is not a valid UUID, should reject', async () => {
			testServer.license.enable('feat:advancedPermissions');
			const owner = await createOwnerWithApiKey();
			const payload = { newRoleName: 'global:admin' };

			const response = await testServer
				.publicApiAgentFor(owner)
				.patch('/users/not-an-id/role')
				.send(payload);

			expect(response.status).toBe(400);
			expect(response.body).toStrictEqual({
				message: 'request/params/userId must be a valid ID',
			});
		});

		it("should change a user's role", async () => {
			testServer.license.enable('feat:advancedPermissions');
			const owner = await createOwnerWithApiKey();
			const member = await createMember();
			const payload = { newRoleName: 'global:admin' };

			const response = await testServer
				.publicApiAgentFor(owner)
				.patch(`/users/${member.id}/role`)
				.send(payload);

			expect(response.status).toBe(204);
			const storedUser = await getUserById(member.id);
			expect(storedUser.role.slug).toBe(payload.newRoleName);
		});

		it('should change a user role to an existing custom role', async () => {
			testServer.license.enable('feat:advancedPermissions');
			testServer.license.enable('feat:customRoles');
			const owner = await createOwnerWithApiKey();
			const member = await createMember();
			const customRole = 'custom:role';
			await createRole({ slug: customRole, displayName: 'Custom role', roleType: 'global' });
			const payload = { newRoleName: customRole };
			const emit = vi.spyOn(Container.get(EventService), 'emit');

			const response = await testServer
				.publicApiAgentFor(owner)
				.patch(`/users/${member.id}/role`)
				.send(payload);

			expect(response.status).toBe(204);
			expect(emit).toHaveBeenCalledWith(
				'user-changed-role',
				expect.objectContaining({ targetUserId: member.id, publicApi: 'other' }),
			);
			emit.mockRestore();
			const storedUser = await getUserById(member.id);
			expect(storedUser.role.slug).toBe(payload.newRoleName);
		});

		describe('as a user with a custom role', () => {
			const createUserManagerWithApiKey = async () => {
				const role = await createCustomRoleWithScopeSlugs(
					['user:list', 'user:read', 'user:changeRole'],
					{ roleType: 'global' },
				);
				const userManager = await createUser({ role });
				userManager.apiKeys = [await addApiKey(userManager, { scopes: ['user:changeRole'] })];
				return userManager;
			};

			beforeEach(() => {
				testServer.license.enable('feat:advancedPermissions');
			});

			it("should not change the owner's role", async () => {
				const owner = await createOwner();
				const userManager = await createUserManagerWithApiKey();

				const response = await testServer
					.publicApiAgentFor(userManager)
					.patch(`/users/${owner.id}/role`)
					.send({ newRoleName: 'global:member' });

				expect(response.status).toBe(403);
				expect(response.body).toHaveProperty(
					'message',
					CHANGE_ROLE_ERROR_MESSAGES.NO_ADMIN_ON_OWNER,
				);
				const storedOwner = await getUserById(owner.id);
				expect(storedOwner.role.slug).toBe('global:owner');
			});

			it("should change a member's role", async () => {
				const member = await createMember();
				const userManager = await createUserManagerWithApiKey();

				const response = await testServer
					.publicApiAgentFor(userManager)
					.patch(`/users/${member.id}/role`)
					.send({ newRoleName: 'global:admin' });

				expect(response.status).toBe(204);
				const storedUser = await getUserById(member.id);
				expect(storedUser.role.slug).toBe('global:admin');
			});
		});
	});

	describe('PATCH /users/:id/locale', () => {
		let localesDir: string;

		/** Re-runs the system role sync, as a restart does, and drops the role cache. */
		const syncRoles = async () => {
			await Container.get(AuthRolesService).init();
			await Container.get(RoleCacheService).invalidateCache();
		};

		beforeAll(async () => {
			Container.get(GlobalConfig).canvasOnly.enabled = true;
			await syncRoles();
			localesDir = mkdtempSync(path.join(tmpdir(), 'n8n-user-locale-test-'));
			for (const code of ['de', 'pt-BR']) {
				mkdirSync(path.join(localesDir, code));
				writeFileSync(path.join(localesDir, code, 'ui.json'), '{"generic.save":"Speichern"}');
			}
			await Container.get(LocalesService).loadFromDir(localesDir);
		});

		beforeEach(() => {
			Container.get(GlobalConfig).canvasOnly.enabled = true;
		});

		afterAll(async () => {
			Container.get(GlobalConfig).canvasOnly.enabled = false;
			await syncRoles();
			rmSync(localesDir, { recursive: true, force: true });
		});

		const changeLocale = async (caller: User, userId: string, body: object) =>
			await testServer.publicApiAgentFor(caller).patch(`/users/${userId}/locale`).send(body);

		it('if not authenticated, should reject', async () => {
			const member = await createMember();

			const response = await testServer
				.publicApiAgentWithApiKey('')
				.patch(`/users/${member.id}/locale`)
				.send({ locale: 'de' });

			expect(response.status).toBe(401);
		});

		it('if canvas-only mode is off, should return 404 and keep the language', async () => {
			Container.get(GlobalConfig).canvasOnly.enabled = false;
			const owner = await createOwnerWithApiKey({ scopes: ['user:changeLocale'] });
			const member = await createMember();

			const response = await changeLocale(owner, member.id, { locale: 'de' });

			expect(response.status).toBe(404);
			expect((await getUserById(member.id)).settings?.locale).toBeUndefined();
		});

		it('if canvas-only mode is off, should not give the owner role the scope', async () => {
			Container.get(GlobalConfig).canvasOnly.enabled = false;
			await syncRoles();
			try {
				const owner = await createOwnerWithApiKey({ scopes: ['user:changeLocale'] });
				const member = await createMember();

				const response = await changeLocale(owner, member.id, { locale: 'de' });

				expect(response.status).toBe(403);
			} finally {
				Container.get(GlobalConfig).canvasOnly.enabled = true;
				await syncRoles();
			}
		});

		it('if the API key is missing the scope, should reject', async () => {
			const owner = await createOwnerWithApiKey({ scopes: ['user:read'] });
			const member = await createMember();

			const response = await changeLocale(owner, member.id, { locale: 'de' });

			expect(response.status).toBe(403);
			expect(response.body).toHaveProperty('message', 'Forbidden');
		});

		it('if the role of the caller is missing the scope, should reject', async () => {
			const member = await createMemberWithApiKey({ scopes: ['user:changeLocale'] });
			const secondMember = await createMember();

			const response = await changeLocale(member, secondMember.id, { locale: 'de' });

			expect(response.status).toBe(403);
			expect((await getUserById(secondMember.id)).settings?.locale).toBeUndefined();
		});

		it("should set a user's locale and return no body", async () => {
			const owner = await createOwnerWithApiKey({ scopes: ['user:changeLocale'] });
			const member = await createMember();

			const response = await changeLocale(owner, member.id, { locale: 'de' });

			expect(response.status).toBe(204);
			expect(response.body).toEqual({});
			expect((await getUserById(member.id)).settings?.locale).toBe('de');
		});

		it('should store the canonical code of the locale', async () => {
			const owner = await createOwnerWithApiKey({ scopes: ['user:changeLocale'] });
			const member = await createMember();

			const response = await changeLocale(owner, member.id, { locale: 'pt-br' });

			expect(response.status).toBe(204);
			expect((await getUserById(member.id)).settings?.locale).toBe('pt-BR');
		});

		it("should clear a user's locale with null and keep the other settings", async () => {
			const owner = await createOwnerWithApiKey({ scopes: ['user:changeLocale'] });
			const member = await createMember();
			await Container.get(UserService).updateSettings(member.id, { userActivated: true });
			await changeLocale(owner, member.id, { locale: 'de' });

			const response = await changeLocale(owner, member.id, { locale: null });

			expect(response.status).toBe(204);
			expect((await getUserById(member.id)).settings).toEqual({ userActivated: true });
		});

		it('should reject a locale that the instance does not offer', async () => {
			const owner = await createOwnerWithApiKey({ scopes: ['user:changeLocale'] });
			const member = await createMember();
			await changeLocale(owner, member.id, { locale: 'de' });

			const response = await changeLocale(owner, member.id, { locale: 'fr' });

			expect(response.status).toBe(400);
			expect(response.body).toHaveProperty('message', 'The locale "fr" is not available');
			expect((await getUserById(member.id)).settings?.locale).toBe('de');
		});

		it.each([
			['an empty locale', { locale: '' }],
			['a missing locale', {}],
			['an unknown field', { locale: 'de', theme: 'dark' }],
		])('should reject %s', async (_, body) => {
			const owner = await createOwnerWithApiKey({ scopes: ['user:changeLocale'] });
			const member = await createMember();

			const response = await changeLocale(owner, member.id, body);

			expect(response.status).toBe(400);
			expect((await getUserById(member.id)).settings?.locale).toBeUndefined();
		});

		it('if the id is not a valid UUID, should reject', async () => {
			const owner = await createOwnerWithApiKey({ scopes: ['user:changeLocale'] });

			const response = await changeLocale(owner, 'not-an-id', { locale: 'de' });

			expect(response.status).toBe(400);
			expect(response.body).toStrictEqual({ message: 'request/params/userId must be a valid ID' });
		});

		it('if no user has the id, should return 404', async () => {
			const owner = await createOwnerWithApiKey({ scopes: ['user:changeLocale'] });

			const response = await changeLocale(owner, '00000000-0000-4000-8000-000000000000', {
				locale: 'de',
			});

			expect(response.status).toBe(404);
		});

		it('should let an admin set a locale', async () => {
			const admin = await createAdminWithApiKey({ scopes: ['user:changeLocale'] });
			const member = await createMember();

			const response = await changeLocale(admin, member.id, { locale: 'de' });

			expect(response.status).toBe(204);
			expect((await getUserById(member.id)).settings?.locale).toBe('de');
		});
	});
});
