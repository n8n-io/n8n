import {
	CredentialConnectionCleanupProxy,
	RoleCacheService,
	RoleService,
} from '@n8n/backend-services';
import {
	createTeamProject,
	linkUserToProject,
	randomCredentialPayload,
	testDb,
} from '@n8n/backend-test-utils';
import {
	type Person,
	type Project,
	Role,
	RoleRepository,
	ScopeRepository,
	UserRepository,
} from '@n8n/db';
import { CredentialResolverError, type CredentialResolverHandle } from '@n8n/decorators';
import { Container } from '@n8n/di';
import type { AssignableProjectRole } from '@n8n/permissions';
import type { ICredentialContext } from 'n8n-workflow';

import { AuthService } from '@/auth/auth.service';
import {
	SYSTEM_RESOLVER_ID,
	SYSTEM_RESOLVER_NAME,
	SYSTEM_RESOLVER_TYPE,
} from '@/modules/dynamic-credentials.ee/constants';
import { N8NCredentialResolver } from '@/modules/dynamic-credentials.ee/credential-resolvers/n8n-credential-resolver';
import { DynamicCredentialResolverRepository } from '@/modules/dynamic-credentials.ee/database/repositories/credential-resolver.repository';
import { DynamicCredentialUserEntryRepository } from '@/modules/dynamic-credentials.ee/database/repositories/dynamic-credential-user-entry.repository';

import { saveCredential, shareCredentialWithProjects } from '../shared/db/credentials';
import { createMember, createOwner } from '../shared/db/users';
import { setupTestServer } from '../shared/utils';
import { roleEndpoints } from '@test-integration/endpoint-groups/role';
import { credentialsEndpoints } from '@test-integration/endpoint-groups/credentials';

// Verify that removing `credential:connect` through a custom role update or reassignment
// deletes orphaned per-user dynamic credential connections.
const testServer = setupTestServer({
	endpointGroups: [roleEndpoints, credentialsEndpoints],
	enabledFeatures: ['feat:sharing', 'feat:customRoles', 'feat:dynamicCredentials'],
	modules: ['dynamic-credentials'],
});

const systemResolverHandle: CredentialResolverHandle = {
	resolverId: SYSTEM_RESOLVER_ID,
	resolverName: SYSTEM_RESOLVER_NAME,
	configuration: {},
};

let roleService: RoleService;
let roleRepository: RoleRepository;
let roleCacheService: RoleCacheService;
let authService: AuthService;
let n8nResolver: N8NCredentialResolver;
let userEntryRepository: DynamicCredentialUserEntryRepository;

let owner: Person;
let teamProject: Project;

const createManualContext = (user: Person): ICredentialContext => ({
	version: 1,
	identity: authService.issueJWT(user, user.mfaEnabled, 'test-browser-id'),
	metadata: { source: 'manual-execution' },
});

const saveResolvableCredential = async (project: Project = teamProject) =>
	await saveCredential(randomCredentialPayload({ isResolvable: true }), {
		project,
		role: 'credential:owner',
	});

describe('RoleService.updateCustomRole — dynamic credential connection cleanup', () => {
	beforeEach(async () => {
		await testDb.truncate([
			'DynamicCredentialUserEntry',
			'DynamicCredentialResolver',
			'SharedCredentials',
			'CredentialsEntity',
			'ProjectRelation',
			'Project',
			'User',
		]);

		roleService = Container.get(RoleService);
		roleRepository = Container.get(RoleRepository);
		roleCacheService = Container.get(RoleCacheService);
		authService = Container.get(AuthService);
		n8nResolver = Container.get(N8NCredentialResolver);
		userEntryRepository = Container.get(DynamicCredentialUserEntryRepository);

		await roleRepository.delete({ systemRole: false });
		await roleCacheService.refreshCache();

		// Re-seed the system resolver after truncation.
		const resolverRepository = Container.get(DynamicCredentialResolverRepository);
		await resolverRepository.save(
			resolverRepository.create({
				id: SYSTEM_RESOLVER_ID,
				name: SYSTEM_RESOLVER_NAME,
				type: SYSTEM_RESOLVER_TYPE,
				config: '{}',
			}),
		);

		owner = await createOwner();
		teamProject = await createTeamProject(undefined, owner);
	});

	afterEach(async () => {
		await testDb.truncate(['DynamicCredentialUserEntry', 'ProjectRelation', 'User']);
		await roleRepository.delete({ systemRole: false });
		await roleCacheService.refreshCache();
	});

	test('removes per-user dynamic credential connections when credential:connect is removed from a custom project role', async () => {
		const member = await createMember();
		const customRole = await roleService.createCustomRole({
			displayName: 'Custom Dynamic Connector',
			roleType: 'project',
			scopes: ['credential:read', 'credential:connect', 'workflow:execute'],
		});
		await linkUserToProject(member, teamProject, customRole.slug as AssignableProjectRole);

		const credential = await saveResolvableCredential();
		const memberContext = createManualContext(member);
		await n8nResolver.setSecret(
			credential.id,
			memberContext,
			{ oauthTokenData: { access_token: 'stored-user-token' } },
			systemResolverHandle,
		);

		// Confirm the connection is stored and resolvable before the role edit.
		expect(
			await userEntryRepository.countBy({ credentialId: credential.id, userId: member.id }),
		).toBe(1);
		expect(await n8nResolver.getSecret(credential.id, memberContext, systemResolverHandle)).toEqual(
			{ oauthTokenData: { access_token: 'stored-user-token' } },
		);

		// Remove credential:connect while keeping credential:read and workflow:execute.
		await roleService.updateCustomRole({
			slug: customRole.slug,
			newRole: {
				scopes: ['credential:read', 'workflow:execute'],
			},
			userId: owner.id,
		});

		expect(
			await userEntryRepository.countBy({ credentialId: credential.id, userId: member.id }),
		).toBe(0);
		await expect(
			n8nResolver.getSecret(credential.id, memberContext, systemResolverHandle),
		).rejects.toThrow(CredentialResolverError);
	});

	test('removes connections for all members on the updated role without affecting members on other roles', async () => {
		const memberA = await createMember();
		const memberB = await createMember();
		const editor = await createMember();

		const customRole = await roleService.createCustomRole({
			displayName: 'Shared Custom Connector',
			roleType: 'project',
			scopes: ['credential:read', 'credential:connect', 'workflow:execute'],
		});
		await linkUserToProject(memberA, teamProject, customRole.slug as AssignableProjectRole);
		await linkUserToProject(memberB, teamProject, customRole.slug as AssignableProjectRole);
		await linkUserToProject(editor, teamProject, 'project:editor');

		const credential = await saveResolvableCredential();
		await n8nResolver.setSecret(
			credential.id,
			createManualContext(memberA),
			{ oauthTokenData: { access_token: 'token-a' } },
			systemResolverHandle,
		);
		await n8nResolver.setSecret(
			credential.id,
			createManualContext(memberB),
			{ oauthTokenData: { access_token: 'token-b' } },
			systemResolverHandle,
		);
		await n8nResolver.setSecret(
			credential.id,
			createManualContext(editor),
			{ oauthTokenData: { access_token: 'token-editor' } },
			systemResolverHandle,
		);

		await roleService.updateCustomRole({
			slug: customRole.slug,
			newRole: {
				scopes: ['credential:read', 'workflow:execute'],
			},
			userId: owner.id,
		});

		expect(
			await userEntryRepository.countBy({ credentialId: credential.id, userId: memberA.id }),
		).toBe(0);
		expect(
			await userEntryRepository.countBy({ credentialId: credential.id, userId: memberB.id }),
		).toBe(0);
		expect(
			await userEntryRepository.countBy({ credentialId: credential.id, userId: editor.id }),
		).toBe(1);
	});

	test('keeps per-user connections when credential:connect is retained on the custom role', async () => {
		const member = await createMember();
		const customRole = await roleService.createCustomRole({
			displayName: 'Retained Connector Role',
			roleType: 'project',
			scopes: ['credential:read', 'credential:connect', 'workflow:read', 'workflow:execute'],
		});
		await linkUserToProject(member, teamProject, customRole.slug as AssignableProjectRole);

		const credential = await saveResolvableCredential();
		const memberContext = createManualContext(member);
		await n8nResolver.setSecret(
			credential.id,
			memberContext,
			{ oauthTokenData: { access_token: 'retained-token' } },
			systemResolverHandle,
		);

		await roleService.updateCustomRole({
			slug: customRole.slug,
			newRole: {
				scopes: ['credential:read', 'credential:connect', 'workflow:execute'],
			},
			userId: owner.id,
		});

		expect(
			await userEntryRepository.countBy({ credentialId: credential.id, userId: member.id }),
		).toBe(1);
		expect(await n8nResolver.getSecret(credential.id, memberContext, systemResolverHandle)).toEqual(
			{ oauthTokenData: { access_token: 'retained-token' } },
		);
	});

	test('keeps a member connection when they still hold credential:connect through another shared project', async () => {
		const member = await createMember();
		const customRole = await roleService.createCustomRole({
			displayName: 'Primary Project Connector',
			roleType: 'project',
			scopes: ['credential:read', 'credential:connect', 'workflow:execute'],
		});
		await linkUserToProject(member, teamProject, customRole.slug as AssignableProjectRole);

		const secondProject = await createTeamProject(undefined, owner);
		await linkUserToProject(member, secondProject, 'project:editor');

		const credential = await saveResolvableCredential();
		await shareCredentialWithProjects(credential, [secondProject]);

		const memberContext = createManualContext(member);
		await n8nResolver.setSecret(
			credential.id,
			memberContext,
			{ oauthTokenData: { access_token: 'shared-access-token' } },
			systemResolverHandle,
		);

		await roleService.updateCustomRole({
			slug: customRole.slug,
			newRole: {
				scopes: ['credential:read', 'workflow:execute'],
			},
			userId: owner.id,
		});

		expect(
			await userEntryRepository.countBy({ credentialId: credential.id, userId: member.id }),
		).toBe(1);
	});

	test('removes per-user connections when credential:connect is removed from a custom global role', async () => {
		const scopeRepository = Container.get(ScopeRepository);
		const userRepository = Container.get(UserRepository);
		const [connectScope] = await scopeRepository.findByListOrFail(['credential:connect'], {});

		const customGlobalRole = new Role();
		customGlobalRole.slug = 'global:custom-connector';
		customGlobalRole.displayName = 'Custom Global Connector';
		customGlobalRole.roleType = 'global';
		customGlobalRole.systemRole = false;
		customGlobalRole.scopes = [connectScope];
		await roleRepository.save(customGlobalRole);
		await roleCacheService.refreshCache();

		const member = await createMember();
		await userRepository.update({ id: member.id }, { role: customGlobalRole });
		const reloadedMember = (await userRepository.findOne({
			where: { id: member.id },
			relations: { role: { scopes: true } },
		})) as Person;

		const credential = await saveResolvableCredential();
		const memberContext = createManualContext(reloadedMember);
		await n8nResolver.setSecret(
			credential.id,
			memberContext,
			{ oauthTokenData: { access_token: 'global-role-token' } },
			systemResolverHandle,
		);

		expect(
			await userEntryRepository.countBy({ credentialId: credential.id, userId: member.id }),
		).toBe(1);

		await roleService.updateCustomRole({
			slug: customGlobalRole.slug,
			newRole: {
				scopes: ['insights:read'],
			},
			userId: owner.id,
		});

		expect(
			await userEntryRepository.countBy({ credentialId: credential.id, userId: member.id }),
		).toBe(0);
		await expect(
			n8nResolver.getSecret(credential.id, memberContext, systemResolverHandle),
		).rejects.toThrow(CredentialResolverError);
	});

	test('rolls back role scope update if connection cleanup fails', async () => {
		const member = await createMember();
		const customRole = await roleService.createCustomRole({
			displayName: 'Transactional Role',
			roleType: 'project',
			scopes: ['credential:read', 'credential:connect', 'workflow:execute'],
		});
		await linkUserToProject(member, teamProject, customRole.slug as AssignableProjectRole);

		const credential = await saveResolvableCredential();
		await n8nResolver.setSecret(
			credential.id,
			createManualContext(member),
			{ oauthTokenData: { access_token: 'transactional-token' } },
			systemResolverHandle,
		);

		const cleanupProxy = Container.get(CredentialConnectionCleanupProxy);
		const cleanupSpy = vi
			.spyOn(cleanupProxy, 'cleanupOrphanedEntriesForUsers')
			.mockRejectedValueOnce(new Error('cleanup failure'));

		try {
			await expect(
				roleService.updateCustomRole({
					slug: customRole.slug,
					newRole: {
						scopes: ['credential:read', 'workflow:execute'],
					},
					userId: owner.id,
				}),
			).rejects.toThrow('cleanup failure');

			const persistedRole = await roleRepository.findBySlug(customRole.slug);
			expect(persistedRole?.scopes.map((s) => s.slug)).toContain('credential:connect');
			expect(
				await userEntryRepository.countBy({ credentialId: credential.id, userId: member.id }),
			).toBe(1);
		} finally {
			cleanupSpy.mockRestore();
		}
	});

	test('invalidates the role cache when deleteByPairs throws during a scope update', async () => {
		const member = await createMember();
		const customRole = await roleService.createCustomRole({
			displayName: 'Cache Rollback Role',
			roleType: 'project',
			scopes: ['credential:read', 'credential:connect', 'workflow:execute'],
		});
		await linkUserToProject(member, teamProject, customRole.slug as AssignableProjectRole);

		const credential = await saveResolvableCredential();
		await n8nResolver.setSecret(
			credential.id,
			createManualContext(member),
			{ oauthTokenData: { access_token: 'cache-rollback-token' } },
			systemResolverHandle,
		);

		// Clear the role cache so cleanup refills it inside the open transaction.
		await roleCacheService.invalidateCache();

		const deleteSpy = vi
			.spyOn(userEntryRepository, 'deleteByPairs')
			.mockRejectedValueOnce(new Error('delete failure'));

		try {
			await expect(
				roleService.updateCustomRole({
					slug: customRole.slug,
					newRole: {
						scopes: ['credential:read', 'workflow:execute', 'workflow:update'],
					},
					userId: owner.id,
				}),
			).rejects.toThrow('delete failure');

			const persistedRole = await roleRepository.findBySlug(customRole.slug);
			const persistedScopes = persistedRole?.scopes.map((s) => s.slug) ?? [];
			expect(persistedScopes).toContain('credential:connect');
			expect(persistedScopes).not.toContain('workflow:update');

			expect(await roleService.rolesWithScope('project', 'workflow:update')).not.toContain(
				customRole.slug,
			);
			expect(await roleService.rolesWithScope('project', 'credential:connect')).toContain(
				customRole.slug,
			);
		} finally {
			deleteSpy.mockRestore();
		}
	});

	test('removes per-user connections when custom project role is updated through PATCH /roles/:slug', async () => {
		const member = await createMember();
		const customRole = await roleService.createCustomRole({
			displayName: 'HTTP Updated Connector',
			roleType: 'project',
			scopes: ['credential:read', 'credential:connect', 'workflow:execute'],
		});
		await linkUserToProject(member, teamProject, customRole.slug as AssignableProjectRole);

		const credential = await saveResolvableCredential();
		const memberContext = createManualContext(member);
		await n8nResolver.setSecret(
			credential.id,
			memberContext,
			{ oauthTokenData: { access_token: 'http-updated-token' } },
			systemResolverHandle,
		);

		await testServer
			.authAgentFor(owner)
			.patch(`/roles/${customRole.slug}`)
			.send({ scopes: ['credential:read', 'workflow:execute'] })
			.expect(200);

		expect(
			await userEntryRepository.countBy({ credentialId: credential.id, userId: member.id }),
		).toBe(0);
		await expect(
			n8nResolver.getSecret(credential.id, memberContext, systemResolverHandle),
		).rejects.toThrow(CredentialResolverError);
	});

	describe('RoleService.removeCustomRole — dynamic credential connection cleanup on reassignment', () => {
		test('removes per-user connections when a custom project role is deleted and reassigned to a role without credential:connect', async () => {
			const member = await createMember();
			const editor = await createMember();
			const customRole = await roleService.createCustomRole({
				displayName: 'Reassigned Project Connector',
				roleType: 'project',
				scopes: ['credential:read', 'credential:connect', 'workflow:execute'],
			});
			await linkUserToProject(member, teamProject, customRole.slug as AssignableProjectRole);
			await linkUserToProject(editor, teamProject, 'project:editor');

			const credential = await saveResolvableCredential();
			const memberContext = createManualContext(member);
			await n8nResolver.setSecret(
				credential.id,
				memberContext,
				{ oauthTokenData: { access_token: 'reassigned-member-token' } },
				systemResolverHandle,
			);
			await n8nResolver.setSecret(
				credential.id,
				createManualContext(editor),
				{ oauthTokenData: { access_token: 'untouched-editor-token' } },
				systemResolverHandle,
			);

			await roleService.removeCustomRole({
				slug: customRole.slug,
				reassignRoleSlug: 'project:viewer',
				userId: owner.id,
			});

			expect(
				await userEntryRepository.countBy({ credentialId: credential.id, userId: member.id }),
			).toBe(0);
			await expect(
				n8nResolver.getSecret(credential.id, memberContext, systemResolverHandle),
			).rejects.toThrow(CredentialResolverError);
			expect(
				await userEntryRepository.countBy({ credentialId: credential.id, userId: editor.id }),
			).toBe(1);
		});

		test('keeps per-user connections when a custom project role is reassigned to a role that retains credential:connect', async () => {
			const member = await createMember();
			const customRole = await roleService.createCustomRole({
				displayName: 'Promoted Project Connector',
				roleType: 'project',
				scopes: ['credential:read', 'credential:connect', 'workflow:execute'],
			});
			await linkUserToProject(member, teamProject, customRole.slug as AssignableProjectRole);

			const credential = await saveResolvableCredential();
			const memberContext = createManualContext(member);
			await n8nResolver.setSecret(
				credential.id,
				memberContext,
				{ oauthTokenData: { access_token: 'retained-after-reassign-token' } },
				systemResolverHandle,
			);

			await roleService.removeCustomRole({
				slug: customRole.slug,
				reassignRoleSlug: 'project:editor',
				userId: owner.id,
			});

			expect(
				await userEntryRepository.countBy({ credentialId: credential.id, userId: member.id }),
			).toBe(1);
			expect(
				await n8nResolver.getSecret(credential.id, memberContext, systemResolverHandle),
			).toEqual({ oauthTokenData: { access_token: 'retained-after-reassign-token' } });
		});

		test('removes per-user connections when a custom global role is deleted and reassigned to global:member', async () => {
			const scopeRepository = Container.get(ScopeRepository);
			const userRepository = Container.get(UserRepository);
			const [connectScope] = await scopeRepository.findByListOrFail(['credential:connect'], {});

			const customGlobalRole = new Role();
			customGlobalRole.slug = 'global:reassigned-connector';
			customGlobalRole.displayName = 'Reassigned Global Connector';
			customGlobalRole.roleType = 'global';
			customGlobalRole.systemRole = false;
			customGlobalRole.scopes = [connectScope];
			await roleRepository.save(customGlobalRole);
			await roleCacheService.refreshCache();

			const member = await createMember();
			await userRepository.update({ id: member.id }, { role: customGlobalRole });
			const reloadedMember = (await userRepository.findOne({
				where: { id: member.id },
				relations: { role: { scopes: true } },
			})) as Person;

			const credential = await saveResolvableCredential();
			const memberContext = createManualContext(reloadedMember);
			await n8nResolver.setSecret(
				credential.id,
				memberContext,
				{ oauthTokenData: { access_token: 'reassigned-global-token' } },
				systemResolverHandle,
			);

			await roleService.removeCustomRole({
				slug: customGlobalRole.slug,
				reassignRoleSlug: 'global:member',
				userId: owner.id,
			});

			expect(
				await userEntryRepository.countBy({ credentialId: credential.id, userId: member.id }),
			).toBe(0);
			await expect(
				n8nResolver.getSecret(credential.id, memberContext, systemResolverHandle),
			).rejects.toThrow(CredentialResolverError);
		});

		test('invalidates the role cache when deleteByPairs throws during reassignment', async () => {
			const member = await createMember();
			const customRole = await roleService.createCustomRole({
				displayName: 'Rollback Reassigned Connector',
				roleType: 'project',
				scopes: ['credential:read', 'credential:connect', 'workflow:execute'],
			});
			await linkUserToProject(member, teamProject, customRole.slug as AssignableProjectRole);

			const credential = await saveResolvableCredential();
			await n8nResolver.setSecret(
				credential.id,
				createManualContext(member),
				{ oauthTokenData: { access_token: 'reassigned-rollback-token' } },
				systemResolverHandle,
			);

			// Clear the role cache so cleanup refills it inside the open transaction.
			await roleCacheService.invalidateCache();

			const deleteSpy = vi
				.spyOn(userEntryRepository, 'deleteByPairs')
				.mockRejectedValueOnce(new Error('delete failure'));

			try {
				await expect(
					roleService.removeCustomRole({
						slug: customRole.slug,
						reassignRoleSlug: 'project:viewer',
						userId: owner.id,
					}),
				).rejects.toThrow('delete failure');

				const persistedRole = await roleRepository.findBySlug(customRole.slug);
				expect(persistedRole).not.toBeNull();
				expect(persistedRole?.scopes.map((s) => s.slug)).toContain('credential:connect');
				expect(await roleService.rolesWithScope('project', 'credential:connect')).toContain(
					customRole.slug,
				);
			} finally {
				deleteSpy.mockRestore();
			}
		});
	});
});
