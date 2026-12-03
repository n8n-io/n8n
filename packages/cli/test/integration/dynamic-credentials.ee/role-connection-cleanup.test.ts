import { RoleCacheService, RoleService } from '@n8n/backend-services';
import {
	createTeamProject,
	linkUserToProject,
	randomCredentialPayload,
	testDb,
} from '@n8n/backend-test-utils';
import { type Person, type Project, RoleRepository } from '@n8n/db';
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

// Regression tests for IAM-2013: updating a custom role to remove `credential:connect`
// must clean up orphaned per-user dynamic credential connections.
setupTestServer({
	endpointGroups: ['role', 'credentials'],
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
});
