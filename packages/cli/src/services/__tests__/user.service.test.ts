import type { OperationContext, TransactionRunner } from '@n8n/db';
import { InviteUsersRequestDto } from '@n8n/api-types';
import { type EventService, UrlService, type RoleService, JwtService } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import {
	Project,
	GLOBAL_ADMIN_ROLE,
	GLOBAL_AGENT_ROLE,
	GLOBAL_MEMBER_ROLE,
	GLOBAL_OWNER_ROLE,
	Person,
	type PersonRepository,
	ProjectRelation,
	ProjectRepository,
	Role,
	ServiceAccount,
	type SharedCredentialsRepository,
	type SharedWorkflowRepository,
	User,
	UserRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { PROJECT_OWNER_ROLE_SLUG, PROJECT_VIEWER_ROLE_SLUG } from '@n8n/permissions';
import type { SecurityContext } from '@n8n/permissions';
import type { EntityManager } from '@n8n/typeorm';
import { v4 as uuid } from 'uuid';
import { mock } from 'vitest-mock-extended';

import { RESPONSE_ERROR_MESSAGES } from '@/constants';
import { BadRequestError, ForbiddenError, NotFoundError } from '@n8n/errors';
import type { ExternalHooks } from '@/external-hooks';
import type { License } from '@/license';
import { ProvisioningService } from '@/modules/provisioning.ee/provisioning.service.ee';
import { INVITE_ROLE_MANAGED_MESSAGE, UserService } from '@/services/user.service';
import type { ScimSwitchReader } from '@/sso.ee/scim-switch-reader';
import * as ssoHelpers from '@/sso.ee/sso-helpers';
import type { UserManagementMailer } from '@/user-management/email';

import type { OwnershipTransferService } from '../ownership-transfer/ownership-transfer.service';
import type { LocalesService } from '../locales/locales.service';
import type { OwnershipService } from '../ownership.service';
import type { ProjectService } from '../project.service.ee';
import type { PublicApiKeyService } from '../public-api-key.service';
import type { ServiceAccountUsage } from '../service-account-usage.contracts';
import { ServiceAccountUsageProxy } from '../service-account-usage-proxy.service';

describe('UserService', () => {
	const globalConfig = mockInstance(GlobalConfig, {
		host: 'localhost',
		path: '/',
		endpoints: { rest: 'rest' },
		port: 5678,
		listen_address: '::',
		protocol: 'http',
		editorBaseUrl: '',
		webhookUrl: '',
	});
	const urlService = new UrlService(globalConfig);
	const manager = mock<EntityManager>();
	const userRepository = mockInstance(UserRepository, {
		manager,
	});
	const projectRepository = mockInstance(ProjectRepository, {
		manager,
	});
	const ownershipService = mock<OwnershipService>();
	const roleService = mock<RoleService>();
	const mailer = mock<UserManagementMailer>();
	const publicApiKeyService = mock<PublicApiKeyService>();
	const projectService = mock<ProjectService>();
	const eventService = mock<EventService>();
	const license = mock<License>();
	const externalHooks = mock<ExternalHooks>();
	const jwtService = mockInstance(JwtService, {
		sign: vi.fn().mockReturnValue('mock-jwt-token'),
	});
	const sharedCredentialsRepository = mock<SharedCredentialsRepository>();
	const sharedWorkflowRepository = mock<SharedWorkflowRepository>();
	const personRepository = mock<PersonRepository>();
	const scimSwitchReader = mock<ScimSwitchReader>();
	const transactions = mock<TransactionRunner>();
	transactions.run.mockImplementation(async (ctx, fn) => await fn(ctx));
	const serviceAccountUsage = mock<ServiceAccountUsage>();
	const serviceAccountUsageProxy = new ServiceAccountUsageProxy();
	const localesService = mock<LocalesService>();
	serviceAccountUsageProxy.register(serviceAccountUsage);
	const userService = new UserService(
		mock(),
		userRepository,
		projectRepository,
		mailer,
		urlService,
		eventService,
		ownershipService,
		publicApiKeyService,
		roleService,
		globalConfig,
		jwtService,
		projectService,
		license,
		externalHooks,
		sharedCredentialsRepository,
		sharedWorkflowRepository,
		personRepository,
		scimSwitchReader,
		transactions,
		serviceAccountUsageProxy,
		localesService,
		mock(),
	);

	const commonMockPerson = Object.assign(new Person(), {
		id: uuid(),
		password: 'passwordHash',
		role: GLOBAL_MEMBER_ROLE,
	});

	afterEach(() => {
		vi.clearAllMocks();
		// Restore default transaction implementation after each test (because some mock it)
		manager.transaction.mockImplementation(async (arg1: unknown, arg2?: unknown) => {
			const runInTransaction = (arg2 ?? arg1) as (entityManager: EntityManager) => Promise<unknown>;
			return await runInTransaction(mock<EntityManager>());
		});
	});

	describe('toPublic', () => {
		it('should remove sensitive properties', async () => {
			const mockPerson = Object.assign(new Person(), {
				id: uuid(),
				password: 'passwordHash',
				mfaEnabled: false,
				mfaSecret: 'test',
				mfaRecoveryCodes: ['test'],
				sessionGeneration: 2,
				updatedAt: new Date(),
				authIdentities: [],
				role: GLOBAL_MEMBER_ROLE,
			});

			type MaybeSensitiveProperties = Partial<
				Pick<
					Person,
					| 'password'
					| 'updatedAt'
					| 'authIdentities'
					| 'mfaSecret'
					| 'mfaRecoveryCodes'
					| 'sessionGeneration'
				>
			>;

			// to prevent typechecking from blocking assertions
			const publicUser: MaybeSensitiveProperties = await userService.toPublic(mockPerson);

			expect(publicUser.password).toBeUndefined();
			expect(publicUser.updatedAt).toBeUndefined();
			expect(publicUser.authIdentities).toBeUndefined();
			expect(publicUser.mfaSecret).toBeUndefined();
			expect(publicUser.mfaRecoveryCodes).toBeUndefined();
			expect(publicUser.sessionGeneration).toBeUndefined();
		});

		it('includes inactive pictures only for the person who owns them', async () => {
			const person = Object.assign(new Person(), { id: 'member', role: GLOBAL_MEMBER_ROLE });
			person.avatar = {
				source: 'upload',
				background: 'pink',
				upload: { storedAt: 'db', storageKey: 'key', hash: 'abcd', mimeType: 'image/png' },
				generated: {
					variant: 'ring',
					seed: 'seed',
					colors: ['#000000', '#111111', '#222222', '#333333', '#444444'],
				},
			};
			const selected = {
				source: 'upload',
				background: 'pink',
				upload: { url: '/rest/users/member/avatar/upload?v=abcd' },
			};

			expect((await userService.toPublic(person)).avatar).toStrictEqual(selected);
			expect((await userService.toPublic(person, { viewerId: 'other' })).avatar).toStrictEqual(
				selected,
			);
			expect((await userService.toPublic(person, { viewerId: person.id })).avatar).toStrictEqual({
				...selected,
				generated: person.avatar.generated,
			});
		});

		it('returns only the public fields of a service account', async () => {
			const createdAt = new Date();
			const serviceAccount = Object.assign(new ServiceAccount(), {
				id: 'sa-1',
				createdAt,
				disabled: false,
				settings: { userActivated: true },
				mfaEnabled: false,
				mfaRecoveryCodes: [],
				role: GLOBAL_MEMBER_ROLE,
			});

			const publicUser = await userService.toPublic(serviceAccount);

			expect(publicUser).toEqual({
				id: 'sa-1',
				createdAt,
				disabled: false,
				settings: { userActivated: true },
				isPending: false,
				signInType: 'email',
				role: GLOBAL_MEMBER_ROLE.slug,
				isOwner: false,
				mfaAuthenticated: false,
			});
		});

		it('should add scopes if requested', async () => {
			const scoped = await userService.toPublic(commonMockPerson, { withScopes: true });
			const unscoped = await userService.toPublic(commonMockPerson);

			expect(scoped.globalScopes).toEqual(GLOBAL_MEMBER_ROLE.scopes.map((s) => s.slug));
			expect(unscoped.globalScopes).toBeUndefined();
		});
	});

	describe('inviteUrl visibility', () => {
		// The accept page rejects invite links under SSO, so a link would not
		// work. `inviteLinksEmailOnly` has no effect under SSO.
		describe('under SAML or OIDC', () => {
			beforeEach(() => {
				vi.spyOn(ssoHelpers, 'isSsoCurrentAuthenticationMethod').mockReturnValue(true);
				roleService.checkRolesExist.mockResolvedValue();
				personRepository.findManyByEmail.mockResolvedValue([]);
				personRepository.createPersonWithProject.mockImplementation(async (userData) => {
					return { user: { ...userData, id: uuid() } as Person, project: mock<Project>() };
				});
			});

			afterEach(() => {
				vi.mocked(ssoHelpers.isSsoCurrentAuthenticationMethod).mockRestore();
			});

			it.each([true, false])(
				'links the email to the sign-in page and returns no link when emailSent is %s',
				async (emailSent) => {
					const owner = Object.assign(new User(), { id: uuid(), role: GLOBAL_ADMIN_ROLE });
					mailer.invite.mockResolvedValue({ emailSent });

					const result = await userService.inviteUsers(owner, [
						{ email: 'test@example.com', role: GLOBAL_MEMBER_ROLE.slug },
					]);

					expect(mailer.invite).toHaveBeenCalledWith({
						email: 'test@example.com',
						inviteAcceptUrl: `${urlService.getInstanceBaseUrl()}/signin`,
					});
					expect(jwtService.sign).not.toHaveBeenCalled();
					expect(result.usersInvited[0].user.inviteAcceptUrl).toBeUndefined();
				},
			);
		});

		describe('when inviteLinksEmailOnly = false', () => {
			beforeEach(() => {
				globalConfig.userManagement.inviteLinksEmailOnly = false;
			});

			describe('toPublic', () => {
				it('should not include inviteAcceptUrl', async () => {
					const pendingPerson = Object.assign(new Person(), {
						id: uuid(),
						role: GLOBAL_MEMBER_ROLE,
						isPending: true,
					});

					const result = await userService.toPublic(pendingPerson);

					expect(result.inviteAcceptUrl).toBeUndefined();
				});
			});

			describe('inviteUsers', () => {
				it('should include inviteAcceptUrl if email was not sent', async () => {
					const owner = Object.assign(new User(), { id: uuid(), role: GLOBAL_ADMIN_ROLE });
					const invitations = [{ email: 'test@example.com', role: GLOBAL_MEMBER_ROLE.slug }];

					roleService.checkRolesExist.mockResolvedValue();
					personRepository.findManyByEmail.mockResolvedValue([]);
					personRepository.createPersonWithProject.mockImplementation(async (userData) => {
						return { user: { ...userData, id: uuid() } as Person, project: mock<Project>() };
					});
					mailer.invite.mockResolvedValue({ emailSent: false });

					const result = await userService.inviteUsers(owner, invitations);

					expect(result.usersInvited[0].user.inviteAcceptUrl).toBeDefined();
					expect(result.usersInvited[0].user.inviteAcceptUrl).toContain('token=mock-jwt-token');
					expect(jwtService.sign).toHaveBeenCalled();
				});

				it('should not include inviteAcceptUrl if email was sent', async () => {
					const owner = Object.assign(new User(), { id: uuid(), role: GLOBAL_ADMIN_ROLE });
					const invitations = [{ email: 'test@example.com', role: GLOBAL_MEMBER_ROLE.slug }];

					roleService.checkRolesExist.mockResolvedValue();
					personRepository.findManyByEmail.mockResolvedValue([]);
					personRepository.createPersonWithProject.mockImplementation(async (userData) => {
						return { user: { ...userData, id: uuid() } as Person, project: mock<Project>() };
					});
					mailer.invite.mockResolvedValue({ emailSent: true });

					const result = await userService.inviteUsers(owner, invitations);

					expect(result.usersInvited[0].user.inviteAcceptUrl).toBeUndefined();
				});
			});
		});

		describe('when inviteLinksEmailOnly = true', () => {
			beforeEach(() => {
				globalConfig.userManagement.inviteLinksEmailOnly = true;
			});

			describe('toPublic', () => {
				it('should not include inviteAcceptUrl', async () => {
					const pendingPerson = Object.assign(new Person(), {
						id: uuid(),
						role: GLOBAL_MEMBER_ROLE,
						isPending: true,
					});

					const result = await userService.toPublic(pendingPerson);

					expect(result.inviteAcceptUrl).toBeUndefined();
				});
			});

			describe('inviteUsers', () => {
				it('should not include inviteAcceptUrl if email was not sent', async () => {
					const owner = Object.assign(new User(), { id: uuid(), role: GLOBAL_ADMIN_ROLE });
					const invitations = [{ email: 'test@example.com', role: GLOBAL_MEMBER_ROLE.slug }];

					roleService.checkRolesExist.mockResolvedValue();
					personRepository.findManyByEmail.mockResolvedValue([]);
					personRepository.createPersonWithProject.mockImplementation(async (userData) => {
						return { user: { ...userData, id: uuid() } as Person, project: mock<Project>() };
					});
					mailer.invite.mockResolvedValue({ emailSent: false });

					const result = await userService.inviteUsers(owner, invitations);

					expect(result.usersInvited[0].user.inviteAcceptUrl).toBeUndefined();
				});

				it('should not include inviteAcceptUrl if email was sent', async () => {
					const owner = Object.assign(new User(), { id: uuid(), role: GLOBAL_ADMIN_ROLE });
					const invitations = [{ email: 'test@example.com', role: GLOBAL_MEMBER_ROLE.slug }];

					roleService.checkRolesExist.mockResolvedValue();
					personRepository.findManyByEmail.mockResolvedValue([]);
					personRepository.createPersonWithProject.mockImplementation(async (userData) => {
						return { user: { ...userData, id: uuid() } as Person, project: mock<Project>() };
					});
					mailer.invite.mockResolvedValue({ emailSent: true });

					const result = await userService.inviteUsers(owner, invitations);

					expect(result.usersInvited[0].user.inviteAcceptUrl).toBeUndefined();
				});
			});
		});
	});

	describe('updateSettings', () => {
		it('merges and saves the settings of a service account', async () => {
			const serviceAccount = Object.assign(new ServiceAccount(), {
				id: 'sa-1',
				settings: { instanceAi: { modelName: 'old-model' } },
			});
			userRepository.findOneBy.mockResolvedValueOnce(serviceAccount);

			const settings = await userService.updateSettings('sa-1', { userActivated: true });

			expect(settings).toEqual({ instanceAi: { modelName: 'old-model' }, userActivated: true });
			expect(userRepository.save).toHaveBeenCalledWith(serviceAccount);
		});

		it('throws when no account has the id', async () => {
			userRepository.findOneBy.mockResolvedValueOnce(null);

			await expect(userService.updateSettings('missing', {})).rejects.toThrow(NotFoundError);
			expect(userRepository.save).not.toHaveBeenCalled();
		});
	});

	describe('update', () => {
		// We need to use `save` so that that the subscriber in
		// packages/@n8n/db/src/entities/Project.ts receives the full user.
		// With `update` it would only receive the updated fields, e.g. the `id`
		// would be missing.
		it('should use `save` instead of `update`', async () => {
			const person = new Person();
			person.firstName = 'Not Nathan';
			person.lastName = 'Nathaniel';

			const userId = '1234';
			const data = {
				firstName: 'Nathan',
			};

			personRepository.findById.mockResolvedValueOnce(person);

			await userService.update(userId, data);

			expect(personRepository.save).toHaveBeenCalledWith(person);
			expect(person.firstName).toBe('Nathan');
			expect(person.lastName).toBe('Nathaniel');
		});

		it('should not save when no person has the id', async () => {
			personRepository.findById.mockResolvedValueOnce(null);

			await userService.update('1234', { firstName: 'Nathan' });

			expect(personRepository.save).not.toHaveBeenCalled();
		});
	});

	describe('findUserWithAuthIdentities', () => {
		it('should throw NotFoundError when no person has the id', async () => {
			personRepository.findByIdWithAuthIdentities.mockResolvedValueOnce(null);

			await expect(userService.findUserWithAuthIdentities('1234')).rejects.toThrow(NotFoundError);
		});
	});

	describe('inviteUsers', () => {
		it('should invite users', async () => {
			const owner = Object.assign(new User(), { id: uuid() });
			const invitations = [
				{ email: 'test1@example.com', role: GLOBAL_ADMIN_ROLE.slug },
				{ email: 'test2@example.com', role: GLOBAL_MEMBER_ROLE.slug },
				{ email: 'test3@example.com', role: 'custom:role' },
			];

			roleService.checkRolesExist.mockResolvedValue();
			personRepository.findManyByEmail.mockResolvedValue([]);
			personRepository.createPersonWithProject.mockImplementation(async (userData) => {
				return { user: { ...userData, id: uuid() } as Person, project: mock<Project>() };
			});

			await userService.inviteUsers(owner, invitations);

			expect(personRepository.createPersonWithProject).toHaveBeenCalledTimes(3);
		});

		describe('login id on the invite events', () => {
			const owner = Object.assign(new User(), { id: uuid(), role: GLOBAL_ADMIN_ROLE });
			const invitations = [{ email: 'test@example.com', role: GLOBAL_MEMBER_ROLE.slug }];
			const ctx: OperationContext = {
				security: mock<SecurityContext>({ subIdentityId: 'login-1' }),
			};

			beforeEach(() => {
				roleService.checkRolesExist.mockResolvedValue();
				personRepository.findManyByEmail.mockResolvedValue([]);
				personRepository.createPersonWithProject.mockImplementation(async (userData) => {
					return { user: { ...userData, id: uuid() } as Person, project: mock<Project>() };
				});
			});

			it('passes the login id to the user-invited event', async () => {
				mailer.invite.mockResolvedValue({ emailSent: true });

				await userService.inviteUsers(owner, invitations, false, ctx);

				expect(eventService.emit).toHaveBeenCalledWith(
					'user-invited',
					expect.objectContaining({ loginId: 'login-1' }),
				);
			});

			it('passes the login id to the email-failed event', async () => {
				mailer.invite.mockRejectedValue(new Error('SMTP is down'));

				await userService.inviteUsers(owner, invitations, false, ctx);

				expect(eventService.emit).toHaveBeenCalledWith(
					'email-failed',
					expect.objectContaining({ loginId: 'login-1' }),
				);
			});

			it.each(['user-invited', 'email-failed'])(
				'emits no login id on %s without an operation context',
				async (eventName) => {
					if (eventName === 'email-failed') {
						mailer.invite.mockRejectedValue(new Error('SMTP is down'));
					} else {
						mailer.invite.mockResolvedValue({ emailSent: true });
					}

					await userService.inviteUsers(owner, invitations);

					const call = eventService.emit.mock.calls.find(([name]) => name === eventName);
					expect(call?.[1]).toMatchObject({ loginId: undefined });
				},
			);
		});

		it('should fail if role do not exist', async () => {
			const owner = Object.assign(new User(), { id: uuid() });
			const invitations = [{ email: 'test1@example.com', role: 'nonexistent:role' }];

			roleService.checkRolesExist.mockRejectedValue(
				new BadRequestError('Role nonexistent:role does not exist'),
			);
			personRepository.findManyByEmail.mockResolvedValue([]);
			personRepository.createPersonWithProject.mockImplementation(async (userData) => {
				return { user: { ...userData, id: uuid() } as Person, project: mock<Project>() };
			});

			await expect(userService.inviteUsers(owner, invitations)).rejects.toThrowError(
				'Role nonexistent:role does not exist',
			);
		});
	});

	describe('changeUserRole', () => {
		beforeEach(() => {
			vi.clearAllMocks();
			// The new license guard calls isRoleLicensed; default it to licensed so the
			// existing branch tests below exercise the role-change logic, not the guard.
			roleService.isRoleLicensed.mockReturnValue(true);
			manager.transaction.mockImplementation(async (arg1: unknown, arg2?: unknown) => {
				const runInTransaction = (arg2 ?? arg1) as (
					entityManager: EntityManager,
				) => Promise<unknown>;
				return await runInTransaction(manager);
			});
		});

		it('throws an error if provided user role does not exist', async () => {
			const user = new User();
			user.role = new Role();
			user.role.slug = 'global:member';

			await expect(
				userService.changeUserRole(user, { newRoleName: 'global:invalid' }),
			).rejects.toThrowError('Role nonexistent:role does not exist');
		});

		it('updates the role of the given user', async () => {
			const user = new User();
			user.id = uuid();
			user.role = new Role();
			user.role.slug = 'global:member';
			roleService.checkRolesExist.mockResolvedValueOnce();

			await userService.changeUserRole(user, { newRoleName: 'global:admin' });

			expect(manager.update).toHaveBeenCalledWith(
				User,
				{ id: user.id },
				{ role: { slug: 'global:admin' } },
			);
			expect(publicApiKeyService.removeOwnerOnlyScopesFromApiKeys).not.toHaveBeenCalled();
			expect(publicApiKeyService.deleteAllApiKeysForUser).not.toHaveBeenCalled();
		});

		it('invalidates the project-owner cache after role change', async () => {
			const user = new User();
			user.id = uuid();
			user.role = new Role();
			user.role.slug = 'global:member';
			roleService.checkRolesExist.mockResolvedValueOnce();

			await userService.changeUserRole(user, { newRoleName: 'global:admin' });

			expect(ownershipService.invalidateProjectOwnerCacheByUserId).toHaveBeenCalledWith(user.id);
		});

		it('removes higher privilege scopes from API tokens of user who is demoted from admin', async () => {
			const user = new User();
			user.id = uuid();
			user.role = new Role();
			user.role.slug = 'global:admin';
			roleService.checkRolesExist.mockResolvedValueOnce();

			await userService.changeUserRole(user, { newRoleName: 'global:member' });

			expect(manager.update).toHaveBeenCalledWith(
				User,
				{ id: user.id },
				{ role: { slug: 'global:member' } },
			);
			expect(publicApiKeyService.removeOwnerOnlyScopesFromApiKeys).toHaveBeenCalled();
			expect(publicApiKeyService.deleteAllApiKeysForUser).not.toHaveBeenCalled();
		});

		it('removes project roles of user who is demoted to chat user from member', async () => {
			const user = new User();
			user.id = uuid();
			user.role = new Role();
			user.role.slug = 'global:member';
			roleService.checkRolesExist.mockResolvedValueOnce();

			const personalProject = new Project();
			personalProject.id = uuid();
			personalProject.type = 'personal';
			personalProject.creatorId = user.id;

			const projectId = uuid();
			manager.find.mockResolvedValueOnce([
				Object.assign(new ProjectRelation(), {
					userId: user.id,
					role: Object.assign(new Role(), { slug: PROJECT_VIEWER_ROLE_SLUG }),
					projectId,
				}),
			]);

			projectRepository.getPersonalProjectForUserOrFail.mockResolvedValueOnce(personalProject);

			await userService.changeUserRole(user, { newRoleName: 'global:chatUser' });

			expect(manager.delete).toHaveBeenCalledTimes(1);
			expect(manager.delete).toHaveBeenCalledWith(ProjectRelation, {
				userId: user.id,
				projectId,
			});

			expect(manager.update).toHaveBeenCalledWith(
				ProjectRelation,
				{
					userId: user.id,
					role: { slug: PROJECT_OWNER_ROLE_SLUG },
					projectId: personalProject.id,
				},
				{ role: { slug: PROJECT_VIEWER_ROLE_SLUG } },
			);

			// Ensure all their API keys are revoked
			expect(publicApiKeyService.removeOwnerOnlyScopesFromApiKeys).not.toHaveBeenCalled();
			expect(publicApiKeyService.deleteAllApiKeysForUser).toHaveBeenCalledWith(user, manager);
		});

		it('assigns chat user project:viewer on their personal project when demoted from member', async () => {
			const user = new User();
			user.id = uuid();
			user.role = new Role();
			user.role.slug = 'global:member';
			roleService.checkRolesExist.mockResolvedValueOnce();

			const personalProject = new Project();
			personalProject.id = uuid();
			personalProject.type = 'personal';
			personalProject.creatorId = user.id;

			manager.find.mockResolvedValueOnce([]);
			projectRepository.getPersonalProjectForUserOrFail.mockResolvedValueOnce(personalProject);

			await userService.changeUserRole(user, { newRoleName: 'global:chatUser' });

			expect(manager.update).toHaveBeenCalledWith(
				ProjectRelation,
				{
					userId: user.id,
					role: { slug: PROJECT_OWNER_ROLE_SLUG },
					projectId: personalProject.id,
				},
				{ role: { slug: PROJECT_VIEWER_ROLE_SLUG } },
			);

			// Ensure all their API keys are revoked
			expect(publicApiKeyService.removeOwnerOnlyScopesFromApiKeys).not.toHaveBeenCalled();
			expect(publicApiKeyService.deleteAllApiKeysForUser).toHaveBeenCalledWith(user, manager);
		});

		it('assigns chat user project:viewer on their personal project when demoted from admin', async () => {
			const user = new User();
			user.id = uuid();
			user.role = new Role();
			user.role.slug = 'global:admin';
			roleService.checkRolesExist.mockResolvedValueOnce();

			const personalProject = new Project();
			personalProject.id = uuid();
			personalProject.type = 'personal';
			personalProject.creatorId = user.id;

			manager.find.mockResolvedValueOnce([]);
			projectRepository.getPersonalProjectForUserOrFail.mockResolvedValueOnce(personalProject);

			await userService.changeUserRole(user, { newRoleName: 'global:chatUser' });

			expect(manager.update).toHaveBeenCalledWith(
				ProjectRelation,
				{
					userId: user.id,
					role: { slug: PROJECT_OWNER_ROLE_SLUG },
					projectId: personalProject.id,
				},
				{ role: { slug: PROJECT_VIEWER_ROLE_SLUG } },
			);

			// Ensure all their API keys are revoked.
			expect(publicApiKeyService.removeOwnerOnlyScopesFromApiKeys).not.toHaveBeenCalled();
			expect(publicApiKeyService.deleteAllApiKeysForUser).toHaveBeenCalledWith(user, manager);
		});

		it('assigns chat user project:personalOwner when upgraded to member', async () => {
			const user = new User();
			user.id = uuid();
			user.role = new Role();
			user.role.slug = 'global:chatUser';
			roleService.checkRolesExist.mockResolvedValueOnce();

			const personalProject = new Project();
			personalProject.id = uuid();
			personalProject.type = 'personal';
			personalProject.creatorId = user.id;

			projectRepository.getPersonalProjectForUserOrFail.mockResolvedValueOnce(personalProject);

			await userService.changeUserRole(user, { newRoleName: 'global:member' });

			expect(manager.update).toHaveBeenCalledWith(
				ProjectRelation,
				{
					userId: user.id,
					role: { slug: PROJECT_VIEWER_ROLE_SLUG },
					projectId: personalProject.id,
				},
				{ role: { slug: PROJECT_OWNER_ROLE_SLUG } },
			);
		});

		it('assigns a custom global role when it is licensed', async () => {
			const user = new User();
			user.id = uuid();
			user.role = new Role();
			user.role.slug = 'global:member';
			roleService.checkRolesExist.mockResolvedValueOnce();

			await userService.changeUserRole(user, { newRoleName: 'global:custom-role-abc' });

			expect(roleService.isRoleLicensed).toHaveBeenCalledWith('global:custom-role-abc');
			expect(manager.update).toHaveBeenCalledWith(
				User,
				{ id: user.id },
				{ role: { slug: 'global:custom-role-abc' } },
			);
		});

		it('rejects assigning a role that is not covered by the license', async () => {
			const user = new User();
			user.id = uuid();
			user.role = new Role();
			user.role.slug = 'global:member';
			roleService.checkRolesExist.mockResolvedValueOnce();
			roleService.isRoleLicensed.mockReturnValueOnce(false);

			await expect(
				userService.changeUserRole(user, { newRoleName: 'global:custom-role-abc' }),
			).rejects.toThrow(ForbiddenError);

			expect(manager.update).not.toHaveBeenCalled();
		});
	});

	describe('getInvitationIdsFromPayload', () => {
		it('should extract inviterId and inviteeId from valid JWT token', async () => {
			const inviterId = uuid();
			const inviteeId = uuid();
			const token = 'valid-jwt-token';
			const instanceOwner = Object.assign(new User(), {
				id: uuid(),
				createdAt: new Date(),
				role: GLOBAL_OWNER_ROLE,
			});

			jwtService.verify.mockReturnValue({
				inviterId,
				inviteeId,
			});

			userRepository.findOne.mockResolvedValue(instanceOwner);

			const result = await userService.getInvitationIdsFromPayload(token);

			expect(result).toEqual({ inviterId, inviteeId });
			expect(jwtService.verify).toHaveBeenCalledWith('invite', token);
			expect(userRepository.findOne).toHaveBeenCalledWith({
				where: { role: { slug: GLOBAL_OWNER_ROLE.slug } },
			});
		});

		it('should throw BadRequestError if JWT token verification fails', async () => {
			const token = 'invalid-jwt-token';
			const instanceOwner = Object.assign(new User(), {
				id: uuid(),
				createdAt: new Date(),
				role: GLOBAL_OWNER_ROLE,
			});

			jwtService.verify.mockImplementation(() => {
				throw new Error('Invalid token');
			});

			userRepository.findOne.mockResolvedValue(instanceOwner);

			await expect(userService.getInvitationIdsFromPayload(token)).rejects.toThrow(BadRequestError);
			await expect(userService.getInvitationIdsFromPayload(token)).rejects.toThrow(
				'Invalid invite URL',
			);
		});

		it('should throw BadRequestError if JWT token payload is missing inviterId', async () => {
			const token = 'valid-jwt-token';
			const inviteeId = uuid();
			const instanceOwner = Object.assign(new User(), {
				id: uuid(),
				createdAt: new Date(),
				role: GLOBAL_OWNER_ROLE,
			});

			jwtService.verify.mockReturnValue({
				inviteeId,
			});

			userRepository.findOne.mockResolvedValue(instanceOwner);

			await expect(userService.getInvitationIdsFromPayload(token)).rejects.toThrow(BadRequestError);
			await expect(userService.getInvitationIdsFromPayload(token)).rejects.toThrow(
				'Invalid invite URL',
			);
		});

		it('should throw BadRequestError if JWT token payload is missing inviteeId', async () => {
			const token = 'valid-jwt-token';
			const inviterId = uuid();
			const instanceOwner = Object.assign(new User(), {
				id: uuid(),
				createdAt: new Date(),
				role: GLOBAL_OWNER_ROLE,
			});

			jwtService.verify.mockReturnValue({
				inviterId,
			});

			userRepository.findOne.mockResolvedValue(instanceOwner);

			await expect(userService.getInvitationIdsFromPayload(token)).rejects.toThrow(BadRequestError);
			await expect(userService.getInvitationIdsFromPayload(token)).rejects.toThrow(
				'Invalid invite URL',
			);
		});

		it('should throw error when instance owner is not found', async () => {
			const inviterId = uuid();
			const inviteeId = uuid();
			const token = 'valid-jwt-token';

			jwtService.verify.mockReturnValue({
				inviterId,
				inviteeId,
			});

			userRepository.findOne.mockResolvedValue(null);

			await expect(userService.getInvitationIdsFromPayload(token)).rejects.toThrow(BadRequestError);
			await expect(userService.getInvitationIdsFromPayload(token)).rejects.toThrow(
				'Instance owner not found',
			);
		});
	});

	describe('findSsoIdentity', () => {
		it('should return undefined when user has no SSO identity', async () => {
			const userId = uuid();
			personRepository.findByIdWithAuthIdentities.mockResolvedValue(
				Object.assign(new Person(), {
					id: userId,
					authIdentities: [{ providerType: 'email' }],
				}),
			);

			const result = await userService.findSsoIdentity(userId);

			expect(result).toBeUndefined();
		});

		it('should return SSO identity when user has LDAP identity', async () => {
			const userId = uuid();
			const ldapIdentity = { providerType: 'ldap', providerId: 'ldap-id' };
			personRepository.findByIdWithAuthIdentities.mockResolvedValue(
				Object.assign(new Person(), {
					id: userId,
					authIdentities: [ldapIdentity],
				}),
			);

			const result = await userService.findSsoIdentity(userId);

			expect(result).toEqual(ldapIdentity);
		});

		it('should return SSO identity when user has both email and SSO identity', async () => {
			const userId = uuid();
			const samlIdentity = { providerType: 'saml', providerId: 'saml-id' };
			personRepository.findByIdWithAuthIdentities.mockResolvedValue(
				Object.assign(new Person(), {
					id: userId,
					authIdentities: [{ providerType: 'email' }, samlIdentity],
				}),
			);

			const result = await userService.findSsoIdentity(userId);

			expect(result).toEqual(samlIdentity);
		});
	});

	describe('assertGetUsersAccess', () => {
		it('should allow global member to list all users without project filter', async () => {
			const member = Object.assign(new User(), { role: GLOBAL_MEMBER_ROLE });

			await expect(userService.assertGetUsersAccess(member)).resolves.toBeUndefined();

			expect(projectService.getProjectIdsWithScope).not.toHaveBeenCalled();
		});

		it('should allow non-admin members to list users by projectId', async () => {
			const member = Object.assign(new User(), { role: GLOBAL_MEMBER_ROLE });
			projectService.getProjectWithScope.mockResolvedValueOnce(mock<Project>());

			await expect(userService.assertGetUsersAccess(member, 'project-1')).resolves.toBeUndefined();

			expect(projectService.getProjectWithScope).toHaveBeenCalledWith(member, 'project-1', [
				'project:list',
			]);
		});

		it('should throw NotFoundError when filtering by unknown projectId', async () => {
			const member = Object.assign(new User(), { role: GLOBAL_MEMBER_ROLE });
			projectService.getProjectWithScope.mockResolvedValueOnce(null);

			await expect(userService.assertGetUsersAccess(member, 'unknown-project')).rejects.toThrow(
				NotFoundError,
			);
		});
	});

	describe('getUser', () => {
		it('looks up by id when the identifier is a uuid', async () => {
			const id = uuid();
			const person = Object.assign(new Person(), {
				id,
				email: 'member@example.com',
				role: GLOBAL_MEMBER_ROLE,
			});
			userRepository.findByIdWithRole.mockResolvedValue(person);

			const result = await userService.getUser(id);

			expect(userRepository.findByIdWithRole).toHaveBeenCalledWith(id);
			expect(result).toBe(person);
		});

		it('looks up by email when the identifier is not a uuid', async () => {
			const person = Object.assign(new Person(), {
				id: uuid(),
				email: 'member@example.com',
				role: GLOBAL_MEMBER_ROLE,
			});
			personRepository.findByEmailWithRole.mockResolvedValue(person);

			const result = await userService.getUser('member@example.com');

			expect(personRepository.findByEmailWithRole).toHaveBeenCalledWith('member@example.com');
			expect(result).toBe(person);
		});
	});

	describe('getUsersAndCount', () => {
		it('returns a page of persons and the total count of persons', async () => {
			const users = [
				Object.assign(new User(), { id: uuid(), role: GLOBAL_MEMBER_ROLE }),
				Object.assign(new User(), { id: uuid(), role: GLOBAL_OWNER_ROLE }),
			];
			userRepository.findManyByIds.mockResolvedValue(users);
			userRepository.countAccounts.mockResolvedValue(10);

			const ids = [users[0].id];
			const { users: result, count } = await userService.getUsersAndCount({
				limit: 2,
				offset: 0,
				ids,
			});

			expect(userRepository.findManyByIds).toHaveBeenCalledWith(ids, {
				includeRole: true,
				offset: 0,
				limit: 2,
				kind: 'person',
			});
			expect(userRepository.countAccounts).toHaveBeenCalledWith({ kind: 'person' });
			expect(count).toBe(10);
			expect(result).toEqual(users);
		});

		it('lists all persons when no ids are given', async () => {
			const users = [Object.assign(new User(), { id: uuid(), role: GLOBAL_MEMBER_ROLE })];
			userRepository.findMany.mockResolvedValue(users);
			userRepository.countAccounts.mockResolvedValue(1);

			const { users: result, count } = await userService.getUsersAndCount({
				limit: 10,
				offset: 0,
			});

			expect(userRepository.findMany).toHaveBeenCalledWith({
				includeRole: true,
				offset: 0,
				limit: 10,
				kind: 'person',
			});
			expect(userRepository.countAccounts).toHaveBeenCalledWith({ kind: 'person' });
			expect(userRepository.findManyByIds).not.toHaveBeenCalled();
			expect(count).toBe(1);
			expect(result).toEqual(users);
		});
	});

	describe('inviteUser', () => {
		const inviter = mock<Person>({ id: '123', email: 'owner@example.com' });
		const payload = new InviteUsersRequestDto({
			email: 'valid@email.com',
			role: 'global:member',
		});

		beforeEach(() => {
			vi.spyOn(ssoHelpers, 'isSsoCurrentAuthenticationMethod').mockReturnValue(false);
			vi.spyOn(ssoHelpers, 'isSamlOrOidcLoginEnabled').mockReturnValue(false);
			license.isWithinUsersLimit.mockReturnValue(true);
			license.isAdvancedPermissionsLicensed.mockReturnValue(true);
			ownershipService.hasInstanceOwner.mockResolvedValue(true);
		});

		it('throws a BadRequestError if SSO is enabled', async () => {
			vi.spyOn(ssoHelpers, 'isSsoCurrentAuthenticationMethod').mockReturnValue(true);

			await expect(userService.inviteUser(inviter, payload)).rejects.toThrow(BadRequestError);
			await expect(userService.inviteUser(inviter, payload)).rejects.toThrow(
				'SSO is enabled, so users are managed by the Identity Provider and cannot be added through invites',
			);
		});

		describe('with SCIM provisioning', () => {
			const provisioningService = mockInstance(ProvisioningService);

			beforeEach(() => {
				vi.spyOn(ssoHelpers, 'isSsoCurrentAuthenticationMethod').mockReturnValue(true);
				vi.spyOn(ssoHelpers, 'isSamlOrOidcLoginEnabled').mockReturnValue(true);
				vi.spyOn(userService, 'inviteUsers').mockResolvedValue({
					usersInvited: [],
					usersCreated: [],
				});
				scimSwitchReader.isEnabled.mockResolvedValue(true);
			});

			afterEach(() => {
				vi.mocked(userService.inviteUsers).mockRestore();
			});

			it('invites users under SSO while SCIM provisioning is on', async () => {
				await expect(userService.inviteUser(inviter, payload)).resolves.toEqual([]);
				expect(userService.inviteUsers).toHaveBeenCalledWith(
					inviter,
					[{ email: 'valid@email.com', role: 'global:member' }],
					false,
					{},
				);
			});

			it('rejects a role other than member while single sign-on assigns the instance roles', async () => {
				provisioningService.isInstanceRoleManaged.mockResolvedValueOnce(true);

				const result = userService.inviteUser(
					inviter,
					new InviteUsersRequestDto({ email: 'valid@email.com', role: 'global:admin' }),
				);

				await expect(result).rejects.toThrow(ForbiddenError);
				await expect(result).rejects.toThrow(INVITE_ROLE_MANAGED_MESSAGE);
				expect(userService.inviteUsers).not.toHaveBeenCalled();
			});
		});

		it('throws a ForbiddenError if the user limit quota has been reached', async () => {
			license.isWithinUsersLimit.mockReturnValue(false);

			await expect(userService.inviteUser(inviter, payload)).rejects.toThrow(ForbiddenError);
			await expect(userService.inviteUser(inviter, payload)).rejects.toThrow(
				RESPONSE_ERROR_MESSAGES.USERS_QUOTA_REACHED,
			);
		});

		it('throws a BadRequestError if the owner account is not set up', async () => {
			ownershipService.hasInstanceOwner.mockResolvedValue(false);

			await expect(userService.inviteUser(inviter, payload)).rejects.toThrow(BadRequestError);
			await expect(userService.inviteUser(inviter, payload)).rejects.toThrow(
				'You must set up your own account before inviting others',
			);
		});

		it('throws a ForbiddenError when inviting an admin without advanced permissions', async () => {
			license.isAdvancedPermissionsLicensed.mockReturnValue(false);
			const adminPayload = new InviteUsersRequestDto({
				email: 'admin@example.com',
				role: 'global:admin',
			});

			await expect(userService.inviteUser(inviter, adminPayload)).rejects.toThrow(ForbiddenError);
			await expect(userService.inviteUser(inviter, adminPayload)).rejects.toThrow(
				'Cannot invite admin user without advanced permissions. Please upgrade to a license that includes this feature.',
			);
		});

		it('invites users and runs the invited hook', async () => {
			const inviteUsersResult = {
				usersInvited: [
					{
						user: {
							id: '123',
							email: 'valid@email.com',
							emailSent: false,
							role: 'global:member' as const,
							inviteAcceptUrl: 'https://n8n.io/signup?inviterId=123&inviteeId=123',
						},
						error: '',
					},
				],
				usersCreated: ['123'],
			};
			vi.spyOn(userService, 'inviteUsers').mockResolvedValue(inviteUsersResult);

			await expect(userService.inviteUser(inviter, payload)).resolves.toEqual(
				inviteUsersResult.usersInvited,
			);
			expect(userService.inviteUsers).toHaveBeenCalledWith(
				inviter,
				[{ email: 'valid@email.com', role: 'global:member' }],
				false,
				{},
			);
			expect(externalHooks.run).toHaveBeenCalledWith('user.invited', [
				inviteUsersResult.usersCreated,
			]);
		});

		it('passes the operation context on to the invitations', async () => {
			vi.spyOn(userService, 'inviteUsers').mockResolvedValue({
				usersInvited: [],
				usersCreated: [],
			});
			const ctx: OperationContext = {
				security: mock<SecurityContext>({ subIdentityId: 'login-1' }),
			};

			await userService.inviteUser(inviter, payload, false, ctx);

			expect(userService.inviteUsers).toHaveBeenCalledWith(inviter, expect.any(Array), false, ctx);
		});
	});

	describe('deleteUser', () => {
		const actor = Object.assign(new User(), { id: 'owner-1', role: GLOBAL_OWNER_ROLE });
		const userToDelete = Object.assign(new User(), { id: 'member-1', role: GLOBAL_MEMBER_ROLE });
		const personalProject = Object.assign(new Project(), { id: 'personal-1', type: 'personal' });
		const transfereeProject = Object.assign(new Project(), { id: 'team-1', type: 'team' });
		const ownershipTransferService = mock<OwnershipTransferService>();
		const afterUserDeleted = vi.fn<() => Promise<void>>();

		beforeEach(() => {
			afterUserDeleted.mockResolvedValue(undefined);
			ownershipTransferService.finalizeUserDeletion.mockResolvedValue(afterUserDeleted);
			userRepository.findByIdWithRole.mockResolvedValue(userToDelete);
			projectRepository.getPersonalProjectForUserOrFail.mockResolvedValue(personalProject);
			projectService.findProject.mockResolvedValue(transfereeProject);
			userRepository.findOneByProjectId.mockResolvedValue(
				Object.assign(new User(), { id: 'transferee-1' }),
			);
			sharedWorkflowRepository.find.mockResolvedValue([]);
			sharedCredentialsRepository.find.mockResolvedValue([]);
			ownershipTransferService.enforceTransferPolicy.mockResolvedValue(undefined);
			ownershipTransferService.transferAllResources.mockResolvedValue(undefined);
			serviceAccountUsage.findAgent.mockResolvedValue(null);
			vi.spyOn(
				userService as unknown as { getOwnershipTransferService: () => unknown },
				'getOwnershipTransferService',
			).mockResolvedValue(ownershipTransferService);
			vi.spyOn(
				userService as unknown as { getWorkflowService: () => unknown },
				'getWorkflowService',
			).mockResolvedValue({ delete: vi.fn() });
			vi.spyOn(
				userService as unknown as { getCredentialsService: () => unknown },
				'getCredentialsService',
			).mockResolvedValue({ delete: vi.fn() });
		});

		it('checks the transferee project policy before transferring anything', async () => {
			await userService.deleteUser(actor, userToDelete.id, transfereeProject.id);

			expect(ownershipTransferService.enforceTransferPolicy).toHaveBeenCalledExactlyOnceWith(
				personalProject.id,
				transfereeProject.id,
				{ kind: 'user', user: actor },
			);
			expect(
				ownershipTransferService.enforceTransferPolicy.mock.invocationCallOrder[0],
			).toBeLessThan(ownershipTransferService.transferAllResources.mock.invocationCallOrder[0]);
		});

		it('rejects the deletion and transfers nothing when the policy check throws', async () => {
			const violation = new Error('blocked by policy');
			ownershipTransferService.enforceTransferPolicy.mockRejectedValue(violation);

			await expect(
				userService.deleteUser(actor, userToDelete.id, transfereeProject.id),
			).rejects.toThrow(violation);

			expect(ownershipTransferService.transferAllResources).not.toHaveBeenCalled();
			expect(transactions.run).not.toHaveBeenCalled();
		});

		it('skips the policy check when the user is deleted without a transferee', async () => {
			await userService.deleteUser(actor, userToDelete.id);

			expect(ownershipTransferService.enforceTransferPolicy).not.toHaveBeenCalled();
		});

		it('does not delete the account or emit events when module finalization fails', async () => {
			const error = new Error('Marker cleanup failed');
			ownershipTransferService.finalizeUserDeletion.mockRejectedValueOnce(error);
			await expect(userService.deleteUser(actor, userToDelete.id)).rejects.toThrow(error);
			expect(userRepository.deleteAccount).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
			expect(externalHooks.run).not.toHaveBeenCalled();
		});

		it('runs the module work that waits for the commit only after the commit', async () => {
			const events: string[] = [];
			transactions.run.mockImplementationOnce(async (ctx, run) => {
				const result = await run(ctx);
				events.push('commit');
				return result;
			});
			afterUserDeleted.mockImplementationOnce(async () => {
				events.push('module work');
			});

			await userService.deleteUser(actor, userToDelete.id);

			expect(events).toEqual(['commit', 'module work']);
		});

		it.each([
			['without a transferee', undefined],
			['with a transferee', transfereeProject.id],
		])(
			'deletes the private module resources of the user before the delete transaction, %s',
			async (_case, transferId) => {
				await userService.deleteUser(actor, userToDelete.id, transferId);

				expect(
					ownershipTransferService.deleteUserOwnedModuleResources,
				).toHaveBeenCalledExactlyOnceWith([userToDelete.id], { actor, transferId, ctx: {} });
				expect(
					ownershipTransferService.deleteUserOwnedModuleResources.mock.invocationCallOrder[0],
				).toBeLessThan(transactions.run.mock.invocationCallOrder[0]);
			},
		);

		it('deletes the project module resources only without a transferee', async () => {
			await userService.deleteUser(actor, userToDelete.id, transfereeProject.id);
			expect(ownershipTransferService.deleteModuleOwnedResources).not.toHaveBeenCalled();

			await userService.deleteUser(actor, userToDelete.id);
			expect(ownershipTransferService.deleteModuleOwnedResources).toHaveBeenCalledExactlyOnceWith([
				personalProject.id,
			]);
		});

		it('transfers the work to a team project without members', async () => {
			userRepository.findOneByProjectId.mockResolvedValue(null);

			await userService.deleteUser(actor, userToDelete.id, transfereeProject.id);

			expect(ownershipTransferService.transferAllResources).toHaveBeenCalledWith(
				[personalProject.id],
				transfereeProject.id,
			);
			expect(eventService.emit).toHaveBeenCalledWith(
				'user-deleted',
				expect.objectContaining({
					migrationStrategy: 'transfer_data',
					migrationUserId: undefined,
				}),
			);
		});

		it('passes the login id to the user-deleted event', async () => {
			await userService.deleteUser(actor, userToDelete.id, undefined, false, {
				security: mock<SecurityContext>({ subIdentityId: 'login-1' }),
			});

			expect(eventService.emit).toHaveBeenCalledWith(
				'user-deleted',
				expect.objectContaining({ loginId: 'login-1' }),
			);
		});

		it('passes the operation context to the module cleanup of the user', async () => {
			const ctx = { security: mock<SecurityContext>({ subIdentityId: 'login-1' }) };

			await userService.deleteUser(actor, userToDelete.id, undefined, false, ctx);

			expect(ownershipTransferService.deleteUserOwnedModuleResources).toHaveBeenCalledWith(
				[userToDelete.id],
				expect.objectContaining({ ctx }),
			);
		});

		it('runs the user.deleted hook for a person', async () => {
			await userService.deleteUser(actor, userToDelete.id);

			expect(externalHooks.run).toHaveBeenCalledWith('user.deleted', [expect.anything()]);
			expect(eventService.emit).toHaveBeenCalledWith(
				'user-deleted',
				expect.objectContaining({ targetUserKind: 'person' }),
			);
		});

		it('emits no login id on user-deleted without an operation context', async () => {
			await userService.deleteUser(actor, userToDelete.id);

			const call = eventService.emit.mock.calls.find(([name]) => name === 'user-deleted');
			expect(call?.[1]).toMatchObject({ loginId: undefined });
		});

		describe('of a service account', () => {
			const serviceAccount = Object.assign(new ServiceAccount(), {
				id: 'service-1',
				role: GLOBAL_AGENT_ROLE,
			});

			beforeEach(() => {
				userRepository.findByIdWithRole.mockResolvedValue(serviceAccount);
			});

			// A service account is deleted only as a service account, with its own scope and event.
			it('refuses a service account that no agent acts as, and changes nothing', async () => {
				const result = userService.deleteUser(actor, serviceAccount.id);

				await expect(result).rejects.toThrow(BadRequestError);
				await expect(result).rejects.toThrow('This account is a service account');
				expect(serviceAccountUsage.findAgent).toHaveBeenCalledWith(serviceAccount.id);
				expect(ownershipTransferService.transferAllResources).not.toHaveBeenCalled();
				expect(transactions.run).not.toHaveBeenCalled();
			});

			it('marks the internal event as a service account and runs no hook for people', async () => {
				await userService.deleteServiceAccount(
					actor,
					serviceAccount.id,
					undefined,
					{},
					{
						cleanUp: async () => {},
						deleteInTransaction: async () => {},
					},
				);

				// Modules still clean up after the account; audit and telemetry skip it.
				expect(eventService.emit).toHaveBeenCalledWith(
					'user-deleted',
					expect.objectContaining({ targetUserId: serviceAccount.id, targetUserKind: 'service' }),
				);
				expect(externalHooks.run).not.toHaveBeenCalledWith('user.deleted', expect.anything());
			});

			it('rejects the service account of an agent and changes nothing', async () => {
				serviceAccountUsage.findAgent.mockResolvedValue({ id: 'agent-1', name: 'Support' });

				const result = userService.deleteUser(actor, serviceAccount.id, transfereeProject.id);

				await expect(result).rejects.toThrow(BadRequestError);
				await expect(result).rejects.toThrow('belongs to the agent "Support"');
				expect(ownershipTransferService.transferAllResources).not.toHaveBeenCalled();
				expect(transactions.run).not.toHaveBeenCalled();
			});

			it('deletes the service account of an agent that is being deleted', async () => {
				serviceAccountUsage.findAgent.mockResolvedValue({ id: 'agent-1', name: 'Support' });

				const owner = {
					cleanUp: vi.fn(async () => {}),
					deleteInTransaction: vi.fn(async () => {}),
				};

				await userService.deleteServiceAccount(
					actor,
					serviceAccount.id,
					transfereeProject.id,
					{ security: mock<SecurityContext>({ subIdentityId: 'login-1' }) },
					owner,
				);

				// The agent data goes after the work moved. The agent row goes in the
				// transaction that deletes the account, before the account row.
				expect(owner.cleanUp.mock.invocationCallOrder[0]).toBeGreaterThan(
					ownershipTransferService.transferAllResources.mock.invocationCallOrder[0],
				);
				expect(owner.deleteInTransaction.mock.invocationCallOrder[0]).toBeGreaterThan(
					owner.cleanUp.mock.invocationCallOrder[0],
				);
				expect(owner.deleteInTransaction.mock.invocationCallOrder[0]).toBeLessThan(
					userRepository.deleteAccount.mock.invocationCallOrder[0],
				);

				expect(serviceAccountUsage.findAgent).not.toHaveBeenCalled();
				expect(ownershipTransferService.transferAllResources).toHaveBeenCalledWith(
					[personalProject.id],
					transfereeProject.id,
				);
				expect(userRepository.deleteAccount).toHaveBeenCalledWith(
					serviceAccount.id,
					personalProject.id,
					expect.anything(),
				);
				expect(eventService.emit).toHaveBeenCalledWith(
					'user-deleted',
					expect.objectContaining({
						user: actor,
						targetUserId: serviceAccount.id,
						loginId: 'login-1',
					}),
				);
			});
		});

		it('does not ask about agents for a person', async () => {
			await userService.deleteUser(actor, userToDelete.id);

			expect(serviceAccountUsage.findAgent).not.toHaveBeenCalled();
		});

		describe('with a system actor', () => {
			const systemActor = { kind: 'system', reason: 'scim' } as const;

			it('checks the transfer policy with the system actor', async () => {
				await userService.deleteUser(systemActor, userToDelete.id, transfereeProject.id);

				expect(ownershipTransferService.enforceTransferPolicy).toHaveBeenCalledExactlyOnceWith(
					personalProject.id,
					transfereeProject.id,
					systemActor,
				);
			});

			// The deleted user did not delete itself, so the event names no user.
			it('names the system and no user as the actor of the event', async () => {
				await userService.deleteUser(systemActor, userToDelete.id);

				expect(eventService.emit).toHaveBeenCalledWith('user-deleted', {
					user: null,
					source: 'scim',
					publicApi: false,
					targetUserOldStatus: 'active',
					targetUserId: userToDelete.id,
					targetUserKind: 'person',
					migrationStrategy: 'delete_data',
					migrationUserId: undefined,
				});
			});

			it('refuses the instance owner', async () => {
				userRepository.findByIdWithRole.mockResolvedValue(
					Object.assign(new User(), { id: 'owner-1', role: GLOBAL_OWNER_ROLE }),
				);

				const result = userService.deleteUser(systemActor, 'owner-1');

				await expect(result).rejects.toThrow(ForbiddenError);
				await expect(result).rejects.toThrow('Instance owner cannot be deleted.');
				expect(transactions.run).not.toHaveBeenCalled();
			});
		});
	});

	describe('changeGlobalRole', () => {
		const provisioningService = mock<ProvisioningService>();
		let containerGetSpy: ReturnType<typeof vi.spyOn>;
		let changeUserRoleSpy: ReturnType<typeof vi.spyOn>;

		beforeEach(() => {
			provisioningService.isInstanceRoleManaged.mockResolvedValue(false);
			containerGetSpy = vi.spyOn(Container, 'get').mockReturnValue(provisioningService);
			changeUserRoleSpy = vi.spyOn(userService, 'changeUserRole').mockResolvedValue();
		});

		afterEach(() => {
			containerGetSpy.mockRestore();
		});

		it('should emit event user-changed-role', async () => {
			const actor = mock<User>({ id: '123', role: { slug: GLOBAL_OWNER_ROLE.slug } });
			userRepository.findByIdWithRole.mockResolvedValue(
				Object.assign(mock<User>(), { id: '456', role: GLOBAL_MEMBER_ROLE }),
			);

			await userService.changeGlobalRole(actor, '456', { newRoleName: 'global:member' });

			expect(eventService.emit).toHaveBeenCalledWith('user-changed-role', {
				userId: '123',
				targetUserId: '456',
				targetUserNewRole: 'global:member',
				publicApi: false,
			});
		});

		it('rejects an owner changing another owner, protecting the last owner', async () => {
			const actor = mock<User>({ id: '123', role: { slug: GLOBAL_OWNER_ROLE.slug } });
			userRepository.findByIdWithRole.mockResolvedValue(
				mock<User>({ id: '456', role: { slug: GLOBAL_OWNER_ROLE.slug } }),
			);

			await expect(
				userService.changeGlobalRole(actor, '456', { newRoleName: 'global:custom-role-abc' }),
			).rejects.toThrow(ForbiddenError);

			expect(changeUserRoleSpy).not.toHaveBeenCalled();
		});

		it('rejects an admin changing an owner', async () => {
			const actor = mock<User>({ id: '123', role: { slug: GLOBAL_ADMIN_ROLE.slug } });
			userRepository.findByIdWithRole.mockResolvedValue(
				mock<User>({ id: '456', role: { slug: GLOBAL_OWNER_ROLE.slug } }),
			);

			await expect(
				userService.changeGlobalRole(actor, '456', { newRoleName: 'global:admin' }),
			).rejects.toThrow(ForbiddenError);

			expect(changeUserRoleSpy).not.toHaveBeenCalled();
		});

		it('rejects a user changing their own global role', async () => {
			const actor = mock<User>({ id: '123', role: { slug: GLOBAL_ADMIN_ROLE.slug } });
			userRepository.findByIdWithRole.mockResolvedValue(
				mock<User>({ id: '123', role: { slug: GLOBAL_ADMIN_ROLE.slug } }),
			);

			await expect(
				userService.changeGlobalRole(actor, '123', { newRoleName: 'global:member' }),
			).rejects.toThrow(ForbiddenError);

			expect(changeUserRoleSpy).not.toHaveBeenCalled();
		});
	});
});
