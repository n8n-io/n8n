import type { CreateRoleDto, UpdateRoleDto } from '@n8n/api-types';
import { LicenseState } from '@n8n/backend-common';
import { createWorkflow, testDb } from '@n8n/backend-test-utils';
import { ProjectRepository } from '@n8n/db';
import { RoleMappingRuleRepository, RoleRepository, UserRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import {
	ALL_ROLES,
	GLOBAL_CUSTOM_ROLE_SCOPE_GROUPS,
	MANDATORY_INSTANCE_SCOPES,
} from '@n8n/permissions';
import type { INode } from 'n8n-workflow';

import { BadRequestError, NotFoundError, UserError } from '@n8n/errors';
import { CredentialsPermissionChecker } from '@/executions/pre-execution-checks';
import { License } from '@/license';
import { ProvisioningRoleDeletionChecker } from '@/modules/provisioning.ee/role-deletion-checker.ee';
import { ProjectService } from '@/services/project.service.ee';
import {
	CacheService,
	PROJECT_OWNER_CACHE_KEY,
	RoleDeletionCheckProxy,
	RoleService,
} from '@n8n/backend-services';

import { createCredentials } from '../shared/db/credentials';
import {
	createRole,
	createSystemRole,
	createCustomRoleWithScopes,
	createTestScopes,
	cleanupRolesAndScopes,
} from '../shared/db/roles';
import { createMember, createServiceAccountWithProject, createUser } from '../shared/db/users';

let roleService: RoleService;
let roleRepository: RoleRepository;
let license: License;
let licenseState: LicenseState;
let userRepository: UserRepository;
let projectRepository: ProjectRepository;
let projectService: ProjectService;

const ALL_ROLES_SET = ALL_ROLES.global.concat(
	ALL_ROLES.project,
	ALL_ROLES.credential,
	ALL_ROLES.workflow,
	ALL_ROLES.secretsProviderConnection,
);

beforeAll(async () => {
	await testDb.init();

	roleService = Container.get(RoleService);
	roleRepository = Container.get(RoleRepository);
	license = Container.get(License);
	licenseState = Container.get(LicenseState);
	licenseState.setLicenseProvider(license);
	userRepository = Container.get(UserRepository);
	projectRepository = Container.get(ProjectRepository);
	projectService = Container.get(ProjectService);
});

afterAll(async () => {
	await testDb.terminate();
});

afterEach(async () => {
	await testDb.truncate(['User', 'ProjectRelation']);
	await cleanupRolesAndScopes();
});

describe('RoleService', () => {
	describe('getAllRoles', () => {
		it('should return all roles with licensing information', async () => {
			//
			// ARRANGE
			//
			const testScopes = await createTestScopes();
			const customRole = await createCustomRoleWithScopes(
				[testScopes.readScope, testScopes.writeScope],
				{
					displayName: 'Custom Test Role',
					description: 'A custom role for testing',
				},
			);
			const systemRole = await createSystemRole({
				displayName: 'System Test Role',
			});

			//
			// ACT
			//
			const roles = await roleService.getAllRoles();

			//
			// ASSERT
			//
			expect(roles).toBeDefined();
			expect(Array.isArray(roles)).toBe(true);
			expect(roles.length).toBeGreaterThanOrEqual(2);

			// Find our test roles
			const returnedCustomRole = roles.find((r) => r.slug === customRole.slug);
			const returnedSystemRole = roles.find((r) => r.slug === systemRole.slug);

			expect(returnedCustomRole).toBeDefined();
			expect(returnedSystemRole).toBeDefined();

			// Verify role structure
			expect(returnedCustomRole).toMatchObject({
				slug: customRole.slug,
				displayName: customRole.displayName,
				description: customRole.description,
				systemRole: false,
				roleType: customRole.roleType,
				scopes: expect.any(Array),
				licensed: expect.any(Boolean),
			});

			// Verify scopes are converted to slugs
			expect(returnedCustomRole?.scopes).toEqual(
				expect.arrayContaining([testScopes.readScope.slug, testScopes.writeScope.slug]),
			);
		});

		it('should return built-in system roles when no custom roles exist', async () => {
			//
			// ARRANGE
			// (only built-in system roles exist in database)

			//
			// ACT
			//
			const roles = await roleService.getAllRoles();

			//
			// ASSERT
			//
			expect(roles).toBeDefined();
			expect(Array.isArray(roles)).toBe(true);
			expect(roles.length).toBeGreaterThan(0);

			// Verify all returned roles have proper structure
			roles.forEach((role) => {
				expect(role).toHaveProperty('slug');
				expect(role).toHaveProperty('displayName');
				expect(role).toHaveProperty('systemRole');
				expect(role.systemRole).toBe(true);
				expect(role).toHaveProperty('roleType');
				expect(role).toHaveProperty('scopes');
				expect(role).toHaveProperty('licensed');
				expect(Array.isArray(role.scopes)).toBe(true);
				expect(typeof role.licensed).toBe('boolean');
				expect(ALL_ROLES_SET.some((r) => r.slug === role.slug)).toBe(true);
			});
		});

		it('should mark global:chatUser as unlicensed when advancedPermissions is not licensed', async () => {
			//
			// ARRANGE
			//
			const isLicensedSpy = vi
				.spyOn(license, 'isLicensed')
				.mockImplementation((feature) => feature !== 'feat:advancedPermissions');

			try {
				//
				// ACT
				//
				const roles = await roleService.getAllRoles();

				//
				// ASSERT
				//
				const adminRole = roles.find((r) => r.slug === 'global:admin');
				const chatUserRole = roles.find((r) => r.slug === 'global:chatUser');

				expect(adminRole?.licensed).toBe(false);
				expect(chatUserRole).toBeDefined();
				expect(chatUserRole?.licensed).toBe(false);
			} finally {
				isLicensedSpy.mockRestore();
			}
		});

		it('should mark global:chatUser as licensed when advancedPermissions is licensed', async () => {
			//
			// ARRANGE
			//
			const isLicensedSpy = vi
				.spyOn(license, 'isLicensed')
				.mockImplementation((feature) => feature === 'feat:advancedPermissions');

			try {
				//
				// ACT
				//
				const roles = await roleService.getAllRoles();

				//
				// ASSERT
				//
				const chatUserRole = roles.find((r) => r.slug === 'global:chatUser');

				expect(chatUserRole).toBeDefined();
				expect(chatUserRole?.licensed).toBe(true);
			} finally {
				isLicensedSpy.mockRestore();
			}
		});
	});

	describe('getAllRoles with usage counting', () => {
		it('should return roles without usage counts when withCount=false', async () => {
			//
			// ARRANGE
			//
			const testScopes = await createTestScopes();
			const customRole = await createCustomRoleWithScopes(
				[testScopes.readScope, testScopes.writeScope],
				{
					displayName: 'Custom Test Role',
					description: 'A custom role for testing',
				},
			);
			const systemRole = await createSystemRole({
				displayName: 'System Test Role',
			});

			const mockfindAllRoleCounts = vi.spyOn(roleRepository, 'findAllRoleCounts');

			//
			// ACT
			//
			const roles = await roleService.getAllRoles(false);

			//
			// ASSERT
			//
			expect(roles).toBeDefined();
			expect(Array.isArray(roles)).toBe(true);

			// Find our test roles
			const returnedCustomRole = roles.find((r) => r.slug === customRole.slug);
			const returnedSystemRole = roles.find((r) => r.slug === systemRole.slug);

			expect(returnedCustomRole).toBeDefined();
			expect(returnedSystemRole).toBeDefined();

			// Verify usedByUsers is undefined when withCount=false
			expect(returnedCustomRole?.usedByUsers).toBeUndefined();
			expect(returnedSystemRole?.usedByUsers).toBeUndefined();

			expect(mockfindAllRoleCounts).not.toHaveBeenCalled();
			mockfindAllRoleCounts.mockRestore();

			// Verify other properties are correct
			expect(returnedCustomRole).toMatchObject({
				slug: customRole.slug,
				displayName: customRole.displayName,
				description: customRole.description,
				systemRole: false,
				roleType: customRole.roleType,
				scopes: expect.any(Array),
				licensed: expect.any(Boolean),
			});
		});

		it('should return roles with usage counts when withCount=true', async () => {
			//
			// ARRANGE
			//
			const testScopes = await createTestScopes();
			const customRole = await createCustomRoleWithScopes(
				[testScopes.readScope, testScopes.writeScope],
				{
					displayName: 'Custom Role With Usage',
					description: 'A custom role for usage testing',
				},
			);
			const systemRole = await createSystemRole({
				displayName: 'System Role With Usage',
			});

			// Mock roleRepository.findAllRoleCounts to return predictable usage counts
			const mockfindAllRoleCounts = vi.spyOn(roleRepository, 'findAllRoleCounts');
			mockfindAllRoleCounts.mockResolvedValue({
				[customRole.slug]: 3,
				[systemRole.slug]: 1,
			});

			//
			// ACT
			//
			const roles = await roleService.getAllRoles(true);

			//
			// ASSERT
			//
			expect(roles).toBeDefined();
			expect(Array.isArray(roles)).toBe(true);

			// Find our test roles
			const returnedCustomRole = roles.find((r) => r.slug === customRole.slug);
			const returnedSystemRole = roles.find((r) => r.slug === systemRole.slug);

			expect(returnedCustomRole).toBeDefined();
			expect(returnedSystemRole).toBeDefined();

			// Verify usedByUsers is included when withCount=true
			expect(returnedCustomRole?.usedByUsers).toBe(3);
			expect(returnedSystemRole?.usedByUsers).toBe(1);

			// Verify other properties are preserved
			expect(returnedCustomRole).toMatchObject({
				slug: customRole.slug,
				displayName: customRole.displayName,
				description: customRole.description,
				systemRole: false,
				roleType: customRole.roleType,
				scopes: expect.any(Array),
				licensed: expect.any(Boolean),
			});

			// Verify findAllRoleCounts was called only once
			expect(mockfindAllRoleCounts).toBeCalledTimes(1);

			mockfindAllRoleCounts.mockRestore();
		});

		it('should return roles with zero usage count', async () => {
			//
			// ARRANGE
			//
			const testScopes = await createTestScopes();
			const unusedRole = await createCustomRoleWithScopes([testScopes.readScope], {
				displayName: 'Unused Role',
				description: 'A role with no users',
			});

			// Mock roleRepository.findAllRoleCounts to return 0 for all roles
			const mockfindAllRoleCounts = vi.spyOn(roleRepository, 'findAllRoleCounts');
			mockfindAllRoleCounts.mockResolvedValue({ [unusedRole.slug]: 0 });

			//
			// ACT
			//
			const roles = await roleService.getAllRoles(true);

			//
			// ASSERT
			//
			const returnedRole = roles.find((r) => r.slug === unusedRole.slug);

			expect(returnedRole).toBeDefined();
			expect(returnedRole?.usedByUsers).toBe(0);

			mockfindAllRoleCounts.mockRestore();
		});

		it('should handle mixed system and custom roles with different usage counts', async () => {
			//
			// ARRANGE
			//
			const testScopes = await createTestScopes();
			const customRole1 = await createCustomRoleWithScopes([testScopes.readScope], {
				displayName: 'Custom Role 1',
			});
			const customRole2 = await createCustomRoleWithScopes([testScopes.writeScope], {
				displayName: 'Custom Role 2',
			});
			const systemRole = await createSystemRole({
				displayName: 'System Role',
			});

			// Mock different usage counts for each role
			const mockfindAllRoleCounts = vi.spyOn(roleRepository, 'findAllRoleCounts');
			mockfindAllRoleCounts.mockResolvedValue({
				[customRole1.slug]: 5,
				[customRole2.slug]: 2,
				[systemRole.slug]: 10,
			});

			//
			// ACT
			//
			const roles = await roleService.getAllRoles(true);

			//
			// ASSERT
			//
			const returnedCustomRole1 = roles.find((r) => r.slug === customRole1.slug);
			const returnedCustomRole2 = roles.find((r) => r.slug === customRole2.slug);
			const returnedSystemRole = roles.find((r) => r.slug === systemRole.slug);

			expect(returnedCustomRole1?.usedByUsers).toBe(5);
			expect(returnedCustomRole2?.usedByUsers).toBe(2);
			expect(returnedSystemRole?.usedByUsers).toBe(10);

			// Verify role types are preserved
			expect(returnedCustomRole1?.systemRole).toBe(false);
			expect(returnedCustomRole2?.systemRole).toBe(false);
			expect(returnedSystemRole?.systemRole).toBe(true);

			expect(mockfindAllRoleCounts).toHaveBeenCalledTimes(1);
			mockfindAllRoleCounts.mockRestore();
		});

		it('should preserve complete role structure when adding usage counts', async () => {
			//
			// ARRANGE
			//
			const testScopes = await createTestScopes();
			const fullRole = await createCustomRoleWithScopes(
				[testScopes.readScope, testScopes.writeScope, testScopes.deleteScope],
				{
					displayName: 'Complete Role',
					description: 'A role with full properties',
				},
			);

			// Mock usage count
			const mockfindAllRoleCounts = vi.spyOn(roleRepository, 'findAllRoleCounts');
			mockfindAllRoleCounts.mockResolvedValue({
				[fullRole.slug]: 7,
			});

			//
			// ACT
			//
			const roles = await roleService.getAllRoles(true);

			//
			// ASSERT
			//
			const returnedRole = roles.find((r) => r.slug === fullRole.slug);

			expect(returnedRole).toBeDefined();
			expect(returnedRole).toMatchObject({
				slug: fullRole.slug,
				displayName: fullRole.displayName,
				description: fullRole.description,
				systemRole: false,
				roleType: fullRole.roleType,
				scopes: expect.arrayContaining([
					testScopes.readScope.slug,
					testScopes.writeScope.slug,
					testScopes.deleteScope.slug,
				]),
				licensed: expect.any(Boolean),
				usedByUsers: 7,
				createdAt: expect.any(Date),
				updatedAt: expect.any(Date),
			});

			// Verify all scopes are correctly converted to slugs
			expect(returnedRole?.scopes).toHaveLength(3);

			mockfindAllRoleCounts.mockRestore();
		});

		it('should verify repository findAllRoleCounts is called correctly', async () => {
			//
			// ARRANGE
			//
			const testScopes = await createTestScopes();
			const role1 = await createCustomRoleWithScopes([testScopes.readScope]);
			const role2 = await createSystemRole();

			const mockfindAllRoleCounts = vi.spyOn(roleRepository, 'findAllRoleCounts');
			mockfindAllRoleCounts.mockResolvedValue({
				[role1.slug]: 4,
				[role2.slug]: 6,
			});

			//
			// ACT
			//
			await roleService.getAllRoles(true);

			//
			// ASSERT
			//
			// Verify findAllRoleCounts was called only once
			expect(mockfindAllRoleCounts).toHaveBeenCalledTimes(1);

			mockfindAllRoleCounts.mockRestore();
		});

		it('should not call findAllRoleCounts when withCount=false', async () => {
			//
			// ARRANGE
			//
			const testScopes = await createTestScopes();
			await createCustomRoleWithScopes([testScopes.readScope]);

			const mockfindAllRoleCounts = vi.spyOn(roleRepository, 'findAllRoleCounts');

			//
			// ACT
			//
			await roleService.getAllRoles(false);

			//
			// ASSERT
			//
			// Verify findAllRoleCounts was never called
			expect(mockfindAllRoleCounts).not.toHaveBeenCalled();

			mockfindAllRoleCounts.mockRestore();
		});
	});

	describe('getRole', () => {
		it('should return role with licensing information when role exists', async () => {
			//
			// ARRANGE
			//
			const testScopes = await createTestScopes();
			const role = await createCustomRoleWithScopes([testScopes.adminScope], {
				displayName: 'Admin Role',
				description: 'Administrator role',
			});

			//
			// ACT
			//
			const result = await roleService.getRole(role.slug);

			//
			// ASSERT
			//
			expect(result).toMatchObject({
				slug: role.slug,
				displayName: role.displayName,
				description: role.description,
				systemRole: false,
				roleType: role.roleType,
				scopes: [testScopes.adminScope.slug],
				licensed: expect.any(Boolean),
			});
		});

		it('should throw NotFoundError when role does not exist', async () => {
			//
			// ARRANGE
			//
			const nonExistentSlug = 'non-existent-role';

			//
			// ACT & ASSERT
			//
			await expect(roleService.getRole(nonExistentSlug)).rejects.toThrow(NotFoundError);
			await expect(roleService.getRole(nonExistentSlug)).rejects.toThrow('Role not found');
		});
	});

	describe('getRoleMembers', () => {
		it('should return members and total for a global role', async () => {
			//
			// ARRANGE
			//
			const globalRole = await createRole({
				roleType: 'global',
				displayName: 'Global Members Role',
			});
			const user1 = await createUser({ role: globalRole });
			const user2 = await createUser({ role: globalRole });

			//
			// ACT
			//
			const result = await roleService.getRoleMembers(globalRole.slug);

			//
			// ASSERT
			//
			expect(result.total).toBe(2);
			expect(result.members).toEqual(
				expect.arrayContaining(
					[user1, user2].map((u) =>
						expect.objectContaining({ userId: u.id, email: u.email, role: globalRole.slug }),
					),
				),
			);
		});

		it('should throw NotFoundError when the role does not exist', async () => {
			//
			// ACT & ASSERT
			//
			await expect(roleService.getRoleMembers('non-existent-role')).rejects.toThrow(NotFoundError);
		});

		it('should throw BadRequestError when the role is not a global role', async () => {
			//
			// ARRANGE
			//
			const projectRole = await createRole({ roleType: 'project' });

			//
			// ACT & ASSERT
			//
			await expect(roleService.getRoleMembers(projectRole.slug)).rejects.toThrow(BadRequestError);
		});
	});

	describe('getRole with usage counting', () => {
		it('should return role without usage count when withCount=false', async () => {
			//
			// ARRANGE
			//
			const testScopes = await createTestScopes();
			const customRole = await createCustomRoleWithScopes(
				[testScopes.readScope, testScopes.writeScope],
				{
					displayName: 'Custom Test Role',
					description: 'A custom role for testing without usage count',
				},
			);

			//
			// ACT
			//
			const result = await roleService.getRole(customRole.slug, false);

			//
			// ASSERT
			//
			expect(result).toMatchObject({
				slug: customRole.slug,
				displayName: customRole.displayName,
				description: customRole.description,
				systemRole: false,
				roleType: customRole.roleType,
				scopes: expect.arrayContaining([testScopes.readScope.slug, testScopes.writeScope.slug]),
				licensed: expect.any(Boolean),
			});

			// Verify usedByUsers is undefined when withCount=false
			expect(result.usedByUsers).toBeUndefined();
		});

		it('should return role with accurate usage count when withCount=true', async () => {
			//
			// ARRANGE
			//
			const testScopes = await createTestScopes();
			const customRole = await createCustomRoleWithScopes([testScopes.adminScope], {
				displayName: 'Role With Usage Count',
				description: 'A custom role for usage counting testing',
			});

			// Mock roleRepository.countUsersWithRole to return predictable count
			const mockCountUsersWithRole = vi.spyOn(roleRepository, 'countUsersWithRole');
			mockCountUsersWithRole.mockResolvedValue(5);

			//
			// ACT
			//
			const result = await roleService.getRole(customRole.slug, true);

			//
			// ASSERT
			//
			expect(result).toMatchObject({
				slug: customRole.slug,
				displayName: customRole.displayName,
				description: customRole.description,
				systemRole: false,
				roleType: customRole.roleType,
				scopes: expect.arrayContaining([testScopes.adminScope.slug]),
				licensed: expect.any(Boolean),
				usedByUsers: 5,
			});

			// Verify countUsersWithRole was called with the correct role
			expect(mockCountUsersWithRole).toHaveBeenCalledWith(
				expect.objectContaining({ slug: customRole.slug }),
			);

			mockCountUsersWithRole.mockRestore();
		});

		it('should throw NotFoundError regardless of withCount parameter', async () => {
			//
			// ARRANGE
			//
			const nonExistentSlug = 'non-existent-role-for-usage-test';

			//
			// ACT & ASSERT
			//
			await expect(roleService.getRole(nonExistentSlug, false)).rejects.toThrow(NotFoundError);
			await expect(roleService.getRole(nonExistentSlug, false)).rejects.toThrow('Role not found');

			await expect(roleService.getRole(nonExistentSlug, true)).rejects.toThrow(NotFoundError);
			await expect(roleService.getRole(nonExistentSlug, true)).rejects.toThrow('Role not found');
		});

		it('should work with system roles and usage counting', async () => {
			//
			// ARRANGE
			//
			const systemRole = await createSystemRole({
				displayName: 'System Role With Usage',
				description: 'A system role for usage testing',
			});

			// Mock higher usage count for system role
			const mockCountUsersWithRole = vi.spyOn(roleRepository, 'countUsersWithRole');
			mockCountUsersWithRole.mockResolvedValue(12);

			//
			// ACT
			//
			const result = await roleService.getRole(systemRole.slug, true);

			//
			// ASSERT
			//
			expect(result).toMatchObject({
				slug: systemRole.slug,
				displayName: systemRole.displayName,
				description: systemRole.description,
				systemRole: true,
				roleType: systemRole.roleType,
				scopes: expect.any(Array),
				licensed: expect.any(Boolean),
				usedByUsers: 12,
			});

			// Verify system role properties are preserved
			expect(result.systemRole).toBe(true);

			mockCountUsersWithRole.mockRestore();
		});

		it('should return role with zero usage count', async () => {
			//
			// ARRANGE
			//
			const testScopes = await createTestScopes();
			const unusedRole = await createCustomRoleWithScopes([testScopes.readScope], {
				displayName: 'Unused Role',
				description: 'A role with no assigned users',
			});

			// Mock countUsersWithRole to return 0
			const mockCountUsersWithRole = vi.spyOn(roleRepository, 'countUsersWithRole');
			mockCountUsersWithRole.mockResolvedValue(0);

			//
			// ACT
			//
			const result = await roleService.getRole(unusedRole.slug, true);

			//
			// ASSERT
			//
			expect(result).toMatchObject({
				slug: unusedRole.slug,
				displayName: unusedRole.displayName,
				description: unusedRole.description,
				systemRole: false,
				roleType: unusedRole.roleType,
				scopes: expect.arrayContaining([testScopes.readScope.slug]),
				licensed: expect.any(Boolean),
				usedByUsers: 0,
			});

			mockCountUsersWithRole.mockRestore();
		});

		it('should preserve complete role structure with usage count', async () => {
			//
			// ARRANGE
			//
			const testScopes = await createTestScopes();
			const fullRole = await createCustomRoleWithScopes(
				[testScopes.readScope, testScopes.writeScope, testScopes.deleteScope],
				{
					displayName: 'Complete Role Structure',
					description: 'A role with full properties for structure verification',
				},
			);

			// Mock usage count
			const mockCountUsersWithRole = vi.spyOn(roleRepository, 'countUsersWithRole');
			mockCountUsersWithRole.mockResolvedValue(8);

			//
			// ACT
			//
			const result = await roleService.getRole(fullRole.slug, true);

			//
			// ASSERT
			//
			expect(result).toMatchObject({
				slug: fullRole.slug,
				displayName: fullRole.displayName,
				description: fullRole.description,
				systemRole: false,
				roleType: fullRole.roleType,
				scopes: expect.arrayContaining([
					testScopes.readScope.slug,
					testScopes.writeScope.slug,
					testScopes.deleteScope.slug,
				]),
				licensed: expect.any(Boolean),
				usedByUsers: 8,
				createdAt: expect.any(Date),
				updatedAt: expect.any(Date),
			});

			// Verify all scopes are included
			expect(result.scopes).toHaveLength(3);

			mockCountUsersWithRole.mockRestore();
		});

		it('should verify countUsersWithRole is called only when withCount=true', async () => {
			//
			// ARRANGE
			//
			const testScopes = await createTestScopes();
			const testRole = await createCustomRoleWithScopes([testScopes.readScope]);

			const mockCountUsersWithRole = vi.spyOn(roleRepository, 'countUsersWithRole');
			mockCountUsersWithRole.mockResolvedValue(3);

			//
			// ACT
			//
			// Test with withCount=false
			await roleService.getRole(testRole.slug, false);

			// Test with withCount=true
			await roleService.getRole(testRole.slug, true);

			//
			// ASSERT
			//
			// Verify countUsersWithRole was called only once (for withCount=true)
			expect(mockCountUsersWithRole).toHaveBeenCalledTimes(1);
			expect(mockCountUsersWithRole).toHaveBeenCalledWith(
				expect.objectContaining({ slug: testRole.slug }),
			);

			mockCountUsersWithRole.mockRestore();
		});

		it('should verify repository integration with different usage counts', async () => {
			//
			// ARRANGE
			//
			const testScopes = await createTestScopes();
			const role1 = await createCustomRoleWithScopes([testScopes.readScope], {
				displayName: 'Role One',
			});
			const role2 = await createCustomRoleWithScopes([testScopes.writeScope], {
				displayName: 'Role Two',
			});

			// Mock different usage counts for different roles
			const mockCountUsersWithRole = vi.spyOn(roleRepository, 'countUsersWithRole');
			mockCountUsersWithRole.mockImplementation(async (role) => {
				if (role.slug === role1.slug) return 15;
				if (role.slug === role2.slug) return 3;
				return 0;
			});

			//
			// ACT
			//
			const result1 = await roleService.getRole(role1.slug, true);
			const result2 = await roleService.getRole(role2.slug, true);

			//
			// ASSERT
			//
			expect(result1.usedByUsers).toBe(15);
			expect(result2.usedByUsers).toBe(3);

			// Verify each role was queried correctly
			expect(mockCountUsersWithRole).toHaveBeenCalledTimes(2);
			expect(mockCountUsersWithRole).toHaveBeenCalledWith(
				expect.objectContaining({ slug: role1.slug }),
			);
			expect(mockCountUsersWithRole).toHaveBeenCalledWith(
				expect.objectContaining({ slug: role2.slug }),
			);

			mockCountUsersWithRole.mockRestore();
		});
	});

	describe('createCustomRole', () => {
		it('should create custom role with valid data', async () => {
			//
			// ARRANGE
			//
			const createRoleDto: CreateRoleDto = {
				displayName: 'Test Custom Role',
				description: 'A test custom role',
				roleType: 'project',
				scopes: ['workflow:read', 'workflow:create'],
			};

			//
			// ACT
			//
			const result = await roleService.createCustomRole(createRoleDto);

			//
			// ASSERT
			//
			expect(result).toMatchObject({
				displayName: createRoleDto.displayName,
				description: createRoleDto.description,
				systemRole: false,
				roleType: createRoleDto.roleType,
				scopes: expect.arrayContaining(createRoleDto.scopes),
				licensed: expect.any(Boolean),
			});

			// Verify slug was generated correctly
			expect(result.slug).toMatch(/^project:test-custom-role-[a-z0-9]{6}$/);

			// Verify role was saved to database
			const savedRole = await roleRepository.findBySlug(result.slug);
			expect(savedRole).toBeDefined();
			expect(savedRole?.displayName).toBe(createRoleDto.displayName);
		});

		it('should create a global custom role with valid data', async () => {
			//
			// ARRANGE
			//
			const createRoleDto: CreateRoleDto = {
				displayName: 'Test Global Role',
				description: 'A test global custom role',
				roleType: 'global',
				scopes: ['user:read', 'role:read'],
			};

			//
			// ACT
			//
			const result = await roleService.createCustomRole(createRoleDto);

			//
			// ASSERT
			//
			expect(result).toMatchObject({
				displayName: createRoleDto.displayName,
				description: createRoleDto.description,
				systemRole: false,
				roleType: 'global',
				scopes: expect.arrayContaining(createRoleDto.scopes),
				licensed: expect.any(Boolean),
			});

			// Every instance role carries the mandatory options, whatever was sent.
			// `findByList` does not order its rows, so compare sets, not sequences.
			expect([...result.scopes].sort()).toEqual(
				['user:read', 'role:read', ...MANDATORY_INSTANCE_SCOPES].sort(),
			);

			// Verify slug was generated with the global namespace
			expect(result.slug).toMatch(/^global:test-global-role-[a-z0-9]{6}$/);

			// Verify role was saved to database
			const savedRole = await roleRepository.findBySlug(result.slug);
			expect(savedRole).toBeDefined();
			expect(savedRole?.roleType).toBe('global');
			expect(savedRole?.systemRole).toBe(false);
		});

		it('accepts every credential scope the instance-role editor can send', async () => {
			//
			// ARRANGE
			//
			// `resolveScopes` rejects anything outside GLOBAL_CUSTOM_ROLE_SCOPES, so a
			// scope the editor offers but the whitelist omits would fail the save.
			const editorScopes = [
				...new Set(
					Object.values<readonly string[]>(GLOBAL_CUSTOM_ROLE_SCOPE_GROUPS.credential).flat(),
				),
			];
			const createRoleDto: CreateRoleDto = {
				displayName: 'Credential Manager',
				description: 'Holds every credential scope the editor offers',
				roleType: 'global',
				scopes: editorScopes as CreateRoleDto['scopes'],
			};

			//
			// ACT
			//
			const result = await roleService.createCustomRole(createRoleDto);

			//
			// ASSERT
			//
			expect([...result.scopes].sort()).toEqual(
				[...new Set([...editorScopes, ...MANDATORY_INSTANCE_SCOPES])].sort(),
			);
			expect(result.scopes).toContain('credential:use');
		});

		it.each([
			'credential:shareGlobally',
			'credential:manageInstance',
			'credential:createEndUser',
			'credential:connect',
		])('rejects the withheld credential scope %s on a global role', async (scope) => {
			//
			// ARRANGE
			//
			// These stay Owner/Admin-only. They are valid scope slugs, so only the
			// whitelist keeps them out of a custom instance role.
			const createRoleDto: CreateRoleDto = {
				displayName: `Overreaching Role ${scope}`,
				description: 'Asks for a withheld credential scope',
				roleType: 'global',
				scopes: ['credential:read', scope] as CreateRoleDto['scopes'],
			};

			//
			// ACT & ASSERT
			//
			await expect(roleService.createCustomRole(createRoleDto)).rejects.toThrow(
				`The following scopes are not allowed for global roles: ${scope}`,
			);
		});

		it('should create custom role without description', async () => {
			//
			// ARRANGE
			//
			const createRoleDto: CreateRoleDto = {
				displayName: 'No Description Role',
				roleType: 'project',
				scopes: ['workflow:read'],
			};

			//
			// ACT
			//
			const result = await roleService.createCustomRole(createRoleDto);

			//
			// ASSERT
			//
			expect(result).toMatchObject({
				displayName: createRoleDto.displayName,
				description: null,
				systemRole: false,
				roleType: createRoleDto.roleType,
				scopes: createRoleDto.scopes,
			});
		});

		it('should throw BadRequestError when scopes are undefined', async () => {
			//
			// ARRANGE
			//
			const createRoleDto = {
				displayName: 'Invalid Role',
				roleType: 'project' as const,
				scopes: undefined as any,
			};

			//
			// ACT & ASSERT
			//
			await expect(roleService.createCustomRole(createRoleDto)).rejects.toThrow(BadRequestError);
			await expect(roleService.createCustomRole(createRoleDto)).rejects.toThrow(
				'Scopes are required',
			);
		});

		it('should throw error when invalid scopes are provided', async () => {
			//
			// ARRANGE
			//
			const createRoleDto: CreateRoleDto = {
				displayName: 'Invalid Scopes Role',
				roleType: 'project',
				scopes: ['invalid:scope', 'another:invalid:scope'],
			};

			//
			// ACT & ASSERT
			//
			await expect(roleService.createCustomRole(createRoleDto)).rejects.toThrow(
				'The following scopes are invalid: invalid:scope, another:invalid:scope',
			);
		});

		it('should generate slug correctly for complex display names', async () => {
			//
			// ARRANGE
			//
			const createRoleDto: CreateRoleDto = {
				displayName: 'Complex Role Name With Spaces & Special Characters!',
				roleType: 'project',
				scopes: ['workflow:read'],
			};

			//
			// ACT
			//
			const result = await roleService.createCustomRole(createRoleDto);

			//
			// ASSERT
			//
			// The actual implementation uses a specific slug generation pattern
			expect(result.slug).toMatch(/^project:.+/);
			expect(result.slug).toContain('complex');
			expect(result.slug).toContain('role');
			expect(result.slug).toContain('name');
		});

		it('should throw BadRequestError when a role with the same display name already exists', async () => {
			const createRoleDto: CreateRoleDto = {
				displayName: 'Existing Role',
				roleType: 'project',
				scopes: ['workflow:read'],
			};

			await roleService.createCustomRole(createRoleDto);

			const duplicateRoleDto: CreateRoleDto = {
				displayName: 'Existing Role',
				roleType: 'project',
				scopes: ['workflow:create'],
			};

			await expect(roleService.createCustomRole(duplicateRoleDto)).rejects.toThrow(BadRequestError);
		});
	});

	describe('updateCustomRole', () => {
		it('should update custom role with valid data', async () => {
			//
			// ARRANGE
			//
			const testScopes = await createTestScopes();
			const existingRole = await createCustomRoleWithScopes([testScopes.readScope], {
				slug: `project:original-role-${Math.random().toString(36).substring(7)}`,
				displayName: 'Original Role',
				description: 'Original description',
			});

			const updateRoleDto: UpdateRoleDto = {
				displayName: 'Updated Role',
				description: 'Updated description',
				scopes: ['workflow:update', 'workflow:delete'],
			};

			//
			// ACT
			//
			const result = await roleService.updateCustomRole({
				slug: existingRole.slug,
				newRole: updateRoleDto,
				userId: 'test-user-id',
			});

			//
			// ASSERT
			//
			expect(result).toMatchObject({
				slug: existingRole.slug,
				displayName: updateRoleDto.displayName,
				description: updateRoleDto.description,
				scopes: expect.arrayContaining(updateRoleDto.scopes as string[]),
			});

			// Verify database was updated
			const updatedRole = await roleRepository.findBySlug(existingRole.slug);
			expect(updatedRole?.displayName).toBe(updateRoleDto.displayName);
			expect(updatedRole?.description).toBe(updateRoleDto.description);
		});

		it('should update a global custom role with valid data', async () => {
			//
			// ARRANGE
			//
			const testScopes = await createTestScopes();
			const existingRole = await createCustomRoleWithScopes([testScopes.readScope], {
				slug: `global:original-global-role-${Math.random().toString(36).substring(7)}`,
				displayName: 'Original Global Role',
				description: 'Original description',
				roleType: 'global',
			});

			const updateRoleDto: UpdateRoleDto = {
				displayName: 'Updated Global Role',
				description: 'Updated description',
				scopes: ['user:read'],
			};

			//
			// ACT
			//
			const result = await roleService.updateCustomRole({
				slug: existingRole.slug,
				newRole: updateRoleDto,
				userId: 'test-user-id',
			});

			//
			// ASSERT
			//
			expect(result).toMatchObject({
				slug: existingRole.slug,
				displayName: updateRoleDto.displayName,
				description: updateRoleDto.description,
				roleType: 'global',
				scopes: expect.arrayContaining(updateRoleDto.scopes as string[]),
			});

			// The update replaces the stored scopes, but the mandatory options survive.
			expect([...result.scopes].sort()).toEqual(['user:read', ...MANDATORY_INSTANCE_SCOPES].sort());

			const updatedRole = await roleRepository.findBySlug(existingRole.slug);
			expect(updatedRole?.roleType).toBe('global');
			expect(updatedRole?.displayName).toBe(updateRoleDto.displayName);
		});

		it('should throw BadRequestError when trying to update a system role', async () => {
			//
			// ARRANGE
			//
			const systemRole = await createSystemRole({
				displayName: 'System Global Role',
				roleType: 'global',
			});

			const updateRoleDto: UpdateRoleDto = {
				displayName: 'Updated System Role',
			};

			//
			// ACT & ASSERT
			//
			await expect(
				roleService.updateCustomRole({
					slug: systemRole.slug,
					newRole: updateRoleDto,
					userId: 'test-user-id',
				}),
			).rejects.toThrow(BadRequestError);
			await expect(
				roleService.updateCustomRole({
					slug: systemRole.slug,
					newRole: updateRoleDto,
					userId: 'test-user-id',
				}),
			).rejects.toThrow('Cannot update system roles');
		});

		it('should update displayName when provided', async () => {
			//
			// ARRANGE
			//
			const testScopes = await createTestScopes();
			const existingRole = await createCustomRoleWithScopes([testScopes.readScope], {
				displayName: 'Original Role',
				description: 'Original description',
			});

			const updateRoleDto: UpdateRoleDto = {
				displayName: 'Updated Name Only',
			};

			//
			// ACT
			//
			const result = await roleService.updateCustomRole({
				slug: existingRole.slug,
				newRole: updateRoleDto,
				userId: 'test-user-id',
			});

			//
			// ASSERT
			//
			expect(result.displayName).toBe(updateRoleDto.displayName);
		});

		it('should clear the scopes of a project role with an empty scopes array', async () => {
			//
			// ARRANGE
			//
			const testScopes = await createTestScopes();
			// `resolveScopes` reads the role type off the slug, so it has to be namespaced.
			const existingRole = await createCustomRoleWithScopes(
				[testScopes.readScope, testScopes.writeScope],
				{ slug: `project:empty-scopes-${Math.random().toString(36).substring(7)}` },
			);

			const updateRoleDto: UpdateRoleDto = {
				scopes: [],
			};

			//
			// ACT
			//
			const result = await roleService.updateCustomRole({
				slug: existingRole.slug,
				newRole: updateRoleDto,
				userId: 'test-user-id',
			});

			//
			// ASSERT
			//
			expect(result.scopes).toEqual([]);
		});

		it('should keep the mandatory scopes on a global role updated with an empty scopes array', async () => {
			//
			// ARRANGE
			//
			const testScopes = await createTestScopes();
			const existingRole = await createCustomRoleWithScopes(
				[testScopes.readScope, testScopes.writeScope],
				{
					slug: `global:empty-scopes-${Math.random().toString(36).substring(7)}`,
					roleType: 'global',
				},
			);

			const updateRoleDto: UpdateRoleDto = {
				scopes: [],
			};

			//
			// ACT
			//
			const result = await roleService.updateCustomRole({
				slug: existingRole.slug,
				newRole: updateRoleDto,
				userId: 'test-user-id',
			});

			//
			// ASSERT
			//
			expect([...result.scopes].sort()).toEqual([...MANDATORY_INSTANCE_SCOPES].sort());
		});

		it('should throw error when role does not exist', async () => {
			//
			// ARRANGE
			//
			const nonExistentSlug = 'non-existent-role';
			const updateRoleDto: UpdateRoleDto = {
				displayName: 'Updated Name',
			};

			//
			// ACT & ASSERT
			//
			await expect(
				roleService.updateCustomRole({
					slug: nonExistentSlug,
					newRole: updateRoleDto,
					userId: 'test-user-id',
				}),
			).rejects.toThrow('Role not found');
		});

		it('should throw error when invalid scopes are provided', async () => {
			//
			// ARRANGE
			//
			const existingRole = await createRole();
			const updateRoleDto: UpdateRoleDto = {
				scopes: ['invalid:scope'],
			};

			//
			// ACT & ASSERT
			//
			await expect(
				roleService.updateCustomRole({
					slug: existingRole.slug,
					newRole: updateRoleDto,
					userId: 'test-user-id',
				}),
			).rejects.toThrow('The following scopes are invalid: invalid:scope');
		});

		it('should throw error when a role with the same display name already exists', async () => {
			//
			// ARRANGE
			//
			const existingRole = await createRole();
			const otherExistingRole = await createRole();

			const updateRoleDto: UpdateRoleDto = {
				displayName: existingRole.displayName,
			};

			//
			// ACT & ASSERT
			//
			await expect(
				roleService.updateCustomRole({
					slug: otherExistingRole.slug,
					newRole: updateRoleDto,
					userId: 'test-user-id',
				}),
			).rejects.toThrow(`A role with the name "${existingRole.displayName}" already exists`);
		});

		describe('credential permission checks after custom global role scope updates', () => {
			let cacheService: CacheService;
			let permissionChecker: CredentialsPermissionChecker;

			const buildCredentialNode = (credential: { id: string; name: string }): INode => ({
				id: 'http-request-node',
				name: 'HTTP Request',
				type: 'n8n-nodes-base.httpRequest',
				typeVersion: 1,
				parameters: {},
				position: [0, 0],
				credentials: {
					httpHeaderAuth: {
						id: credential.id,
						name: credential.name,
					},
				},
			});

			const waitForProjectOwnerCacheEntry = async (userId: string) => {
				const personalProject = await projectRepository.getPersonalProjectForUserOrFail(userId);
				await vi.waitFor(async () => {
					const cachedOwner = await cacheService.getHashValue<{ id: string }>(
						PROJECT_OWNER_CACHE_KEY,
						personalProject.id,
					);
					expect(cachedOwner?.id).toBe(userId);
				});
			};

			beforeEach(async () => {
				cacheService = Container.get(CacheService);
				await cacheService.init();
				await cacheService.reset();
				permissionChecker = Container.get(CredentialsPermissionChecker);
			});

			afterEach(async () => {
				await cacheService.reset();
				await testDb.truncate([
					'SharedWorkflow',
					'WorkflowEntity',
					'SharedCredentials',
					'CredentialsEntity',
				]);
			});

			it('should continue allowing unshared credential checks when credential:use remains on a custom global role', async () => {
				//
				// ARRANGE
				//
				const createdRole = await roleService.createCustomRole({
					displayName: 'Global Credential User',
					roleType: 'global',
					scopes: ['credential:list', 'credential:read', 'credential:use'],
				});
				const persistedRole = await roleRepository.findBySlug(createdRole.slug);
				expect(persistedRole).not.toBeNull();

				const credentialOwner = await createUser();
				const credentialOwnerProject = await projectRepository.getPersonalProjectForUserOrFail(
					credentialOwner.id,
				);
				const otherProjectCredential = await createCredentials(
					{ name: 'Other Project Credential', type: 'httpHeaderAuth', data: '{}' },
					credentialOwnerProject,
				);

				const assignee = await createUser({ role: persistedRole! });
				const workflow = await createWorkflow(
					{ nodes: [buildCredentialNode(otherProjectCredential)] },
					assignee,
				);

				await expect(
					permissionChecker.check(workflow.id, workflow.nodes, assignee.id),
				).resolves.not.toThrow();
				await waitForProjectOwnerCacheEntry(assignee.id);

				//
				// ACT
				//
				const updatedRole = await roleService.updateCustomRole({
					slug: createdRole.slug,
					newRole: {
						displayName: 'Global Credential User Renamed',
						scopes: ['credential:list', 'credential:read', 'credential:use'],
					},
					userId: credentialOwner.id,
				});

				//
				// ASSERT
				//
				expect(updatedRole.scopes).toContain('credential:use');
				await expect(
					permissionChecker.check(workflow.id, workflow.nodes, assignee.id),
				).resolves.not.toThrow();
			});

			it('should immediately reject unshared credentials for all assignees after removing credential:use from a custom global role', async () => {
				// IAM-1840: ensure cached personal-project owners reflect custom global role scope updates immediately
				//
				// ARRANGE
				//
				const createdRole = await roleService.createCustomRole({
					displayName: 'Shared Global Credential Role',
					roleType: 'global',
					scopes: ['credential:list', 'credential:read', 'credential:use'],
				});
				const persistedRole = await roleRepository.findBySlug(createdRole.slug);
				expect(persistedRole).not.toBeNull();

				const credentialOwner = await createUser();
				const credentialOwnerProject = await projectRepository.getPersonalProjectForUserOrFail(
					credentialOwner.id,
				);
				const otherProjectCredential = await createCredentials(
					{ name: 'Other Project Credential', type: 'httpHeaderAuth', data: '{}' },
					credentialOwnerProject,
				);

				const assigneeOne = await createUser({ role: persistedRole! });
				const assigneeTwo = await createUser({ role: persistedRole! });

				const workflowOne = await createWorkflow(
					{ nodes: [buildCredentialNode(otherProjectCredential)] },
					assigneeOne,
				);
				const workflowTwo = await createWorkflow(
					{ nodes: [buildCredentialNode(otherProjectCredential)] },
					assigneeTwo,
				);

				// Prime the personal-project owner cache for both assignees while credential:use is active.
				await expect(
					permissionChecker.check(workflowOne.id, workflowOne.nodes, assigneeOne.id),
				).resolves.not.toThrow();
				await waitForProjectOwnerCacheEntry(assigneeOne.id);

				await expect(
					permissionChecker.check(workflowTwo.id, workflowTwo.nodes, assigneeTwo.id),
				).resolves.not.toThrow();
				await waitForProjectOwnerCacheEntry(assigneeTwo.id);

				//
				// ACT
				//
				const updatedRole = await roleService.updateCustomRole({
					slug: createdRole.slug,
					newRole: { scopes: ['credential:list', 'credential:read'] },
					userId: credentialOwner.id,
				});

				//
				// ASSERT
				//
				expect(updatedRole.scopes).not.toContain('credential:use');

				await expect(
					permissionChecker.check(workflowOne.id, workflowOne.nodes, assigneeOne.id),
				).rejects.toThrow(UserError);
				await expect(permissionChecker.check(workflowOne.id, workflowOne.nodes)).rejects.toThrow(
					UserError,
				);

				await expect(
					permissionChecker.check(workflowTwo.id, workflowTwo.nodes, assigneeTwo.id),
				).rejects.toThrow(UserError);
				await expect(permissionChecker.check(workflowTwo.id, workflowTwo.nodes)).rejects.toThrow(
					UserError,
				);
			});

			it('should immediately reject unshared credentials for all assignees after removing a custom global role and reassigning them', async () => {
				//
				// ARRANGE
				//
				const createdRole = await roleService.createCustomRole({
					displayName: 'Removable Global Credential Role',
					roleType: 'global',
					scopes: ['credential:list', 'credential:read', 'credential:use'],
				});
				const persistedRole = await roleRepository.findBySlug(createdRole.slug);
				expect(persistedRole).not.toBeNull();

				const credentialOwner = await createUser();
				const credentialOwnerProject = await projectRepository.getPersonalProjectForUserOrFail(
					credentialOwner.id,
				);
				const otherProjectCredential = await createCredentials(
					{ name: 'Other Project Credential', type: 'httpHeaderAuth', data: '{}' },
					credentialOwnerProject,
				);

				const assigneeOne = await createUser({ role: persistedRole! });
				const assigneeTwo = await createUser({ role: persistedRole! });
				const workflowOne = await createWorkflow(
					{ nodes: [buildCredentialNode(otherProjectCredential)] },
					assigneeOne,
				);
				const workflowTwo = await createWorkflow(
					{ nodes: [buildCredentialNode(otherProjectCredential)] },
					assigneeTwo,
				);

				await expect(
					permissionChecker.check(workflowOne.id, workflowOne.nodes, assigneeOne.id),
				).resolves.not.toThrow();
				await waitForProjectOwnerCacheEntry(assigneeOne.id);

				await expect(
					permissionChecker.check(workflowTwo.id, workflowTwo.nodes, assigneeTwo.id),
				).resolves.not.toThrow();
				await waitForProjectOwnerCacheEntry(assigneeTwo.id);

				//
				// ACT
				//
				await roleService.removeCustomRole({
					slug: createdRole.slug,
					reassignRoleSlug: 'global:member',
					userId: credentialOwner.id,
				});

				//
				// ASSERT
				//
				await expect(
					permissionChecker.check(workflowOne.id, workflowOne.nodes, assigneeOne.id),
				).rejects.toThrow(UserError);
				await expect(permissionChecker.check(workflowOne.id, workflowOne.nodes)).rejects.toThrow(
					UserError,
				);

				await expect(
					permissionChecker.check(workflowTwo.id, workflowTwo.nodes, assigneeTwo.id),
				).rejects.toThrow(UserError);
				await expect(permissionChecker.check(workflowTwo.id, workflowTwo.nodes)).rejects.toThrow(
					UserError,
				);
			});
		});
	});

	describe('removeCustomRole', () => {
		it('should remove custom role successfully', async () => {
			//
			// ARRANGE
			//
			const customRole = await createRole({
				displayName: 'Role to Delete',
				systemRole: false,
			});

			//
			// ACT
			//
			const result = await roleService.removeCustomRole({
				slug: customRole.slug,
				userId: 'test-user-id',
			});

			//
			// ASSERT
			//
			expect(result).toMatchObject({
				slug: customRole.slug,
				displayName: customRole.displayName,
				systemRole: false,
			});

			// Verify role was deleted from database
			const deletedRole = await roleRepository.findBySlug(customRole.slug);
			expect(deletedRole).toBeNull();
		});

		it('should remove a global custom role successfully', async () => {
			//
			// ARRANGE
			//
			const customRole = await createRole({
				displayName: 'Global Role to Delete',
				systemRole: false,
				roleType: 'global',
			});

			//
			// ACT
			//
			const result = await roleService.removeCustomRole({
				slug: customRole.slug,
				userId: 'test-user-id',
			});

			//
			// ASSERT
			//
			expect(result).toMatchObject({
				slug: customRole.slug,
				displayName: customRole.displayName,
				roleType: 'global',
				systemRole: false,
			});

			const deletedRole = await roleRepository.findBySlug(customRole.slug);
			expect(deletedRole).toBeNull();
		});

		it('should throw NotFoundError when role does not exist', async () => {
			//
			// ARRANGE
			//
			const nonExistentSlug = 'non-existent-role';

			//
			// ACT & ASSERT
			//
			await expect(
				roleService.removeCustomRole({ slug: nonExistentSlug, userId: 'test-user-id' }),
			).rejects.toThrow(NotFoundError);
			await expect(
				roleService.removeCustomRole({ slug: nonExistentSlug, userId: 'test-user-id' }),
			).rejects.toThrow('Role not found');
		});

		it('should throw BadRequestError when trying to delete system role', async () => {
			//
			// ARRANGE
			//
			const systemRole = await createSystemRole({
				displayName: 'System Role',
			});

			//
			// ACT & ASSERT
			//
			await expect(
				roleService.removeCustomRole({ slug: systemRole.slug, userId: 'test-user-id' }),
			).rejects.toThrow(BadRequestError);
			await expect(
				roleService.removeCustomRole({ slug: systemRole.slug, userId: 'test-user-id' }),
			).rejects.toThrow('Cannot delete system roles');

			// Verify system role still exists
			const stillExistsRole = await roleRepository.findBySlug(systemRole.slug);
			expect(stillExistsRole).toBeDefined();
		});

		it('should throw error when trying to delete role globally assigned to users', async () => {
			//
			// ARRANGE
			//

			const testScopes = await createTestScopes();
			const roleInUse = await createCustomRoleWithScopes([testScopes.readScope], {
				displayName: 'Role In Use',
				roleType: 'global',
			});

			// Create a user and assign the role to them
			const user = await createMember();
			user.role = roleInUse;
			await userRepository.save(user);

			//
			// ACT & ASSERT
			//
			await expect(
				roleService.removeCustomRole({ slug: roleInUse.slug, userId: 'test-user-id' }),
			).rejects.toThrow(BadRequestError);
			await expect(
				roleService.removeCustomRole({ slug: roleInUse.slug, userId: 'test-user-id' }),
			).rejects.toThrow('Cannot delete role assigned to users');
		});

		it('should throw error when trying to delete role assigned to users on project', async () => {
			//
			// ARRANGE
			//

			const testScopes = await createTestScopes();
			const roleInUse = await createCustomRoleWithScopes([testScopes.readScope], {
				displayName: 'Role In Use',
			});

			const project = await projectRepository.save(
				projectRepository.create({
					name: 'Team Project',
					type: 'team',
				}),
			);

			// Create a user and assign the project role to them
			const user = await createMember();
			await userRepository.save(user);
			await projectService.addUser(project.id, { userId: user.id, role: roleInUse.slug });

			//
			// ACT & ASSERT
			//
			await expect(
				roleService.removeCustomRole({ slug: roleInUse.slug, userId: 'test-user-id' }),
			).rejects.toThrow(BadRequestError);
			await expect(
				roleService.removeCustomRole({ slug: roleInUse.slug, userId: 'test-user-id' }),
			).rejects.toThrow('Cannot delete role assigned to users');
		});

		it('should reassign globally assigned users to another role, then delete', async () => {
			//
			// ARRANGE
			//
			const testScopes = await createTestScopes();
			const roleInUse = await createCustomRoleWithScopes([testScopes.readScope], {
				displayName: 'Role In Use',
				roleType: 'global',
			});
			const targetRole = await createRole({
				displayName: 'Target Role',
				roleType: 'global',
				systemRole: false,
			});

			const user = await createMember();
			user.role = roleInUse;
			await userRepository.save(user);

			//
			// ACT
			//
			const result = await roleService.removeCustomRole({
				slug: roleInUse.slug,
				reassignRoleSlug: targetRole.slug,
				userId: 'test-user-id',
			});

			//
			// ASSERT
			//
			expect(result.slug).toBe(roleInUse.slug);
			expect(await roleRepository.findBySlug(roleInUse.slug)).toBeNull();

			const reassignedUser = await userRepository.findOneOrFail({
				where: { id: user.id },
				relations: ['role'],
			});
			expect(reassignedUser.role.slug).toBe(targetRole.slug);
		});

		it('should throw when only a service account holds the global role and no reassignment role is given', async () => {
			//
			// ARRANGE
			//
			const roleInUse = await createRole({
				displayName: 'Service Account Role',
				roleType: 'global',
				systemRole: false,
			});
			await createServiceAccountWithProject(roleInUse);

			//
			// ACT & ASSERT
			//
			await expect(
				roleService.removeCustomRole({ slug: roleInUse.slug, userId: 'test-user-id' }),
			).rejects.toThrow('Cannot delete role assigned to users');
			expect(await roleRepository.findBySlug(roleInUse.slug)).not.toBeNull();
		});

		it('should reassign a service account to another role, then delete', async () => {
			//
			// ARRANGE
			//
			const roleInUse = await createRole({
				displayName: 'Service Account Role',
				roleType: 'global',
				systemRole: false,
			});
			const targetRole = await createRole({
				displayName: 'Target Role',
				roleType: 'global',
				systemRole: false,
			});
			const serviceAccount = await createServiceAccountWithProject(roleInUse);

			//
			// ACT
			//
			await roleService.removeCustomRole({
				slug: roleInUse.slug,
				reassignRoleSlug: targetRole.slug,
				userId: 'test-user-id',
			});

			//
			// ASSERT
			//
			expect(await roleRepository.findBySlug(roleInUse.slug)).toBeNull();

			const reassignedAccount = await userRepository.findOneOrFail({
				where: { id: serviceAccount.id },
				relations: ['role'],
			});
			expect(reassignedAccount.role.slug).toBe(targetRole.slug);
		});

		it('should throw when the reassignment role does not exist', async () => {
			const testScopes = await createTestScopes();
			const roleInUse = await createCustomRoleWithScopes([testScopes.readScope], {
				displayName: 'Role In Use',
				roleType: 'global',
			});
			const user = await createMember();
			user.role = roleInUse;
			await userRepository.save(user);

			await expect(
				roleService.removeCustomRole({
					slug: roleInUse.slug,
					reassignRoleSlug: 'global:does-not-exist',
					userId: 'test-user-id',
				}),
			).rejects.toThrow('Reassignment role "global:does-not-exist" does not exist');

			// Role is preserved when reassignment fails.
			expect(await roleRepository.findBySlug(roleInUse.slug)).not.toBeNull();
		});

		it('should throw when the reassignment role is of a different type', async () => {
			const testScopes = await createTestScopes();
			const roleInUse = await createCustomRoleWithScopes([testScopes.readScope], {
				displayName: 'Global Role In Use',
				roleType: 'global',
			});
			const projectTarget = await createCustomRoleWithScopes([testScopes.readScope], {
				displayName: 'Project Target',
				roleType: 'project',
			});
			const user = await createMember();
			user.role = roleInUse;
			await userRepository.save(user);

			await expect(
				roleService.removeCustomRole({
					slug: roleInUse.slug,
					reassignRoleSlug: projectTarget.slug,
					userId: 'test-user-id',
				}),
			).rejects.toThrow('Reassignment role must be of the same type as the deleted role');
		});

		it('should throw when reassigning users to the role being deleted', async () => {
			const testScopes = await createTestScopes();
			const roleInUse = await createCustomRoleWithScopes([testScopes.readScope], {
				displayName: 'Role In Use',
				roleType: 'global',
			});
			const user = await createMember();
			user.role = roleInUse;
			await userRepository.save(user);

			await expect(
				roleService.removeCustomRole({
					slug: roleInUse.slug,
					reassignRoleSlug: roleInUse.slug,
					userId: 'test-user-id',
				}),
			).rejects.toThrow('Cannot reassign users to the role being deleted');
		});

		it('should ignore the reassignment role when no users are assigned', async () => {
			const targetRole = await createRole({
				displayName: 'Target Role',
				roleType: 'global',
				systemRole: false,
			});
			const unusedRole = await createRole({
				displayName: 'Unused Role',
				roleType: 'global',
				systemRole: false,
			});

			const result = await roleService.removeCustomRole({
				slug: unusedRole.slug,
				reassignRoleSlug: targetRole.slug,
				userId: 'test-user-id',
			});

			expect(result.slug).toBe(unusedRole.slug);
			expect(await roleRepository.findBySlug(unusedRole.slug)).toBeNull();
		});

		describe('when referenced by an SSO role mapping rule', () => {
			let roleMappingRuleRepository: RoleMappingRuleRepository;

			beforeAll(() => {
				roleMappingRuleRepository = Container.get(RoleMappingRuleRepository);
				// Mirror how the provisioning module registers its checker on init,
				// so the core guard can see mapping-rule references.
				Container.get(RoleDeletionCheckProxy).registerProvider(
					Container.get(ProvisioningRoleDeletionChecker),
				);
			});

			afterEach(async () => {
				await roleMappingRuleRepository.delete({});
			});

			it('should block deletion of a role still targeted by a mapping rule', async () => {
				//
				// ARRANGE
				//
				const role = await createRole({
					displayName: 'Mapped Role',
					roleType: 'global',
					systemRole: false,
				});
				await roleMappingRuleRepository.save(
					roleMappingRuleRepository.create({
						expression: "{{ $claims.department === 'audit' }}",
						role,
						type: 'instance',
						order: 0,
					}),
				);

				//
				// ACT & ASSERT
				//
				await expect(
					roleService.removeCustomRole({ slug: role.slug, userId: 'test-user-id' }),
				).rejects.toThrow(BadRequestError);
				await expect(
					roleService.removeCustomRole({ slug: role.slug, userId: 'test-user-id' }),
				).rejects.toThrow('Cannot delete role: referenced by 1 role mapping rule');

				// Role is preserved, not silently orphaned.
				const stillExists = await roleRepository.findBySlug(role.slug);
				expect(stillExists).not.toBeNull();
			});

			it('should allow deletion once no mapping rule references the role', async () => {
				const role = await createRole({
					displayName: 'Unmapped Role',
					roleType: 'global',
					systemRole: false,
				});

				const result = await roleService.removeCustomRole({
					slug: role.slug,
					userId: 'test-user-id',
				});

				expect(result.slug).toEqual(role.slug);
				const deletedRole = await roleRepository.findBySlug(role.slug);
				expect(deletedRole).toBeNull();
			});
		});
	});

	describe('addScopesToRole', () => {
		it('should add new scopes to role when none are already assigned', async () => {
			//
			// ARRANGE
			//
			const testScopes = await createTestScopes();
			const role = await createCustomRoleWithScopes([testScopes.readScope], {
				displayName: 'Role For Add Scopes',
			});

			//
			// ACT
			//
			await roleService.addScopesToRole(role.slug, [
				testScopes.writeScope.slug,
				testScopes.deleteScope.slug,
			]);

			//
			// ASSERT
			//
			const updatedRole = await roleRepository.findBySlug(role.slug);
			expect(updatedRole).toBeDefined();
			const scopeSlugs = updatedRole!.scopes.map((s) => s.slug);
			expect(scopeSlugs).toHaveLength(3);
			expect(scopeSlugs).toContain(testScopes.readScope.slug);
			expect(scopeSlugs).toContain(testScopes.writeScope.slug);
			expect(scopeSlugs).toContain(testScopes.deleteScope.slug);
		});

		it('should not duplicate scopes when all requested scopes are already on the role', async () => {
			//
			// ARRANGE
			//
			const testScopes = await createTestScopes();
			const role = await createCustomRoleWithScopes([testScopes.readScope, testScopes.writeScope], {
				displayName: 'Role With Existing Scopes',
			});

			//
			// ACT
			//
			await roleService.addScopesToRole(role.slug, [
				testScopes.readScope.slug,
				testScopes.writeScope.slug,
			]);

			//
			// ASSERT
			//
			const updatedRole = await roleRepository.findBySlug(role.slug);
			expect(updatedRole).toBeDefined();
			const scopeSlugs = updatedRole!.scopes.map((s) => s.slug);
			expect(scopeSlugs).toHaveLength(2);
			expect(scopeSlugs).toContain(testScopes.readScope.slug);
			expect(scopeSlugs).toContain(testScopes.writeScope.slug);
		});

		it('should add only new scopes when mix of new and already-assigned scopes are requested', async () => {
			//
			// ARRANGE
			//
			const testScopes = await createTestScopes();
			const role = await createCustomRoleWithScopes([testScopes.readScope], {
				displayName: 'Role For Mixed Scopes',
			});

			//
			// ACT
			//
			await roleService.addScopesToRole(role.slug, [
				testScopes.readScope.slug,
				testScopes.writeScope.slug,
			]);

			//
			// ASSERT
			//
			const updatedRole = await roleRepository.findBySlug(role.slug);
			expect(updatedRole).toBeDefined();
			const scopeSlugs = updatedRole!.scopes.map((s) => s.slug);
			expect(scopeSlugs).toHaveLength(2);
			expect(scopeSlugs).toContain(testScopes.readScope.slug);
			expect(scopeSlugs).toContain(testScopes.writeScope.slug);
		});
	});

	describe('isRoleLicensed', () => {
		beforeEach(() => {
			vi.clearAllMocks();
		});

		it.each([
			{ role: 'project:admin', licenseMethod: 'isProjectRoleAdminLicensed' },
			{ role: 'project:editor', licenseMethod: 'isProjectRoleEditorLicensed' },
			{ role: 'project:viewer', licenseMethod: 'isProjectRoleViewerLicensed' },
			{ role: 'global:admin', licenseMethod: 'isAdvancedPermissionsLicensed' },
			{ role: 'global:chatUser', licenseMethod: 'isAdvancedPermissionsLicensed' },
		] as const)(
			'should pass license check for built-in role $role',
			async ({ role, licenseMethod }) => {
				//
				// ARRANGE
				//
				const mockLicenseResult = true;
				vi.spyOn(licenseState, licenseMethod).mockReturnValue(mockLicenseResult);

				//
				// ACT
				//
				const result = roleService.isRoleLicensed(role);

				//
				// ASSERT
				//
				expect(result).toBe(mockLicenseResult);
				expect(licenseState[licenseMethod]).toHaveBeenCalledTimes(1);
			},
		);

		it.each([
			{ role: 'project:admin', licenseMethod: 'isProjectRoleAdminLicensed' },
			{ role: 'project:editor', licenseMethod: 'isProjectRoleEditorLicensed' },
			{ role: 'project:viewer', licenseMethod: 'isProjectRoleViewerLicensed' },
			{ role: 'global:admin', licenseMethod: 'isAdvancedPermissionsLicensed' },
			{ role: 'global:chatUser', licenseMethod: 'isAdvancedPermissionsLicensed' },
		] as const)(
			'should fail license state check for built-in role $role',
			async ({ role, licenseMethod }) => {
				//
				// ARRANGE
				//
				const mockLicenseResult = false;
				vi.spyOn(licenseState, licenseMethod).mockReturnValue(mockLicenseResult);

				//
				// ACT
				//
				const result = roleService.isRoleLicensed(role);

				//
				// ASSERT
				//
				expect(result).toBe(mockLicenseResult);
				expect(licenseState[licenseMethod]).toHaveBeenCalledTimes(1);
			},
		);

		it('should return true for custom roles if licensed', async () => {
			//
			// ARRANGE
			//
			const customRoleSlug = 'custom:test-role';
			const mockLicenseResult = true; // Random boolean
			vi.spyOn(licenseState, 'isCustomRolesLicensed').mockReturnValue(mockLicenseResult);

			//
			// ACT
			//
			const result = roleService.isRoleLicensed(customRoleSlug as any);

			//
			// ASSERT
			//
			expect(result).toBe(mockLicenseResult);
			expect(licenseState.isCustomRolesLicensed).toHaveBeenCalledTimes(1);
		});

		it('should return false for custom roles if not licensed', async () => {
			//
			// ARRANGE
			//
			const customRoleSlug = 'custom:test-role';
			const mockLicenseResult = false; // Random boolean
			vi.spyOn(licenseState, 'isCustomRolesLicensed').mockReturnValue(mockLicenseResult);

			//
			// ACT
			//
			const result = roleService.isRoleLicensed(customRoleSlug as any);

			//
			// ASSERT
			//
			expect(result).toBe(mockLicenseResult);
			expect(licenseState.isCustomRolesLicensed).toHaveBeenCalledTimes(1);
		});
	});

	describe('addScopes', () => {
		it('should add scopes to workflow entity', async () => {
			//
			// ARRANGE
			//
			const user = await createMember();
			const mockWorkflow = {
				id: 'workflow-1',
				name: 'Test Workflow',
				active: true,
				versionId: 'version-1',
				shared: [
					{
						projectId: 'project-1',
						role: 'workflow:owner',
					},
				],
			} as any;
			const userProjectRelations = [] as any[];

			//
			// ACT
			//
			const result = roleService.addScopes(mockWorkflow, user, userProjectRelations);

			//
			// ASSERT
			//
			expect(result).toHaveProperty('scopes');
			expect(Array.isArray(result.scopes)).toBe(true);
		});

		it('should add scopes to credential entity', async () => {
			//
			// ARRANGE
			//
			const user = await createMember();
			const mockCredential = {
				id: 'cred-1',
				name: 'Test Credential',
				type: 'testCredential',
				shared: [
					{
						projectId: 'project-1',
						role: 'credential:owner',
					},
				],
			} as any;
			const userProjectRelations = [] as any[];

			//
			// ACT
			//
			const result = roleService.addScopes(mockCredential, user, userProjectRelations);

			//
			// ASSERT
			//
			expect(result).toHaveProperty('scopes');
			expect(Array.isArray(result.scopes)).toBe(true);
		});

		it('should return empty scopes when shared is undefined', async () => {
			//
			// ARRANGE
			//
			const user = await createMember();
			const mockEntity = {
				id: 'entity-1',
				name: 'Test Entity',
				active: true,
				versionId: 'version-1',
				shared: undefined,
			} as any;
			const userProjectRelations = [] as any[];

			//
			// ACT
			//
			const result = roleService.addScopes(mockEntity, user, userProjectRelations);

			//
			// ASSERT
			//
			expect(result.scopes).toEqual([]);
		});

		it('should throw UnexpectedError when entity type cannot be detected', async () => {
			//
			// ARRANGE
			//
			const user = await createMember();
			const mockEntity = {
				id: 'entity-1',
				name: 'Test Entity',
				// Missing all workflow fields (versionId, activeVersionId, triggerCount) and credential field (type)
				shared: [],
			} as any;
			const userProjectRelations = [] as any[];

			//
			// ACT & ASSERT
			//
			expect(() => {
				roleService.addScopes(mockEntity, user, userProjectRelations);
			}).toThrow('Cannot detect if entity is a workflow or credential.');
		});

		it('should add credential:read scope to global credentials', async () => {
			//
			// ARRANGE
			//
			const user = await createMember();
			const mockGlobalCredential = {
				id: 'global-cred-1',
				name: 'Global Test Credential',
				type: 'testCredential',
				isGlobal: true,
				isResolvable: false,
				shared: [
					{
						projectId: 'project-1',
						role: 'credential:owner',
					},
				],
			} as any;
			const userProjectRelations = [] as any[];

			//
			// ACT
			//
			const result = roleService.addScopes(mockGlobalCredential, user, userProjectRelations);

			//
			// ASSERT
			//
			expect(result).toHaveProperty('scopes');
			expect(result.scopes).toContain('credential:read');
		});

		it('should add credential:read scope to global credentials even when not in initial scopes', async () => {
			//
			// ARRANGE
			//
			const user = await createMember();
			const mockGlobalCredential = {
				id: 'global-cred-2',
				name: 'Global Test Credential 2',
				type: 'testCredential',
				isGlobal: true,
				isResolvable: false,
				shared: [],
			} as any;
			const userProjectRelations = [] as any[];

			//
			// ACT
			//
			const result = roleService.addScopes(mockGlobalCredential, user, userProjectRelations);

			//
			// ASSERT
			//
			expect(result).toHaveProperty('scopes');
			expect(result.scopes).toContain('credential:read');
		});

		it('should not duplicate credential:read scope if already present for global credentials', async () => {
			//
			// ARRANGE
			//
			const user = await createMember();
			const mockGlobalCredential = {
				id: 'global-cred-3',
				name: 'Global Test Credential 3',
				type: 'testCredential',
				isGlobal: true,
				isResolvable: false,
				shared: [
					{
						projectId: 'project-1',
						role: 'credential:owner',
					},
				],
			} as any;
			const userProjectRelations = [] as any[];

			//
			// ACT
			//
			const result = roleService.addScopes(mockGlobalCredential, user, userProjectRelations);

			//
			// ASSERT
			//
			const readScopeCount = result.scopes.filter((s: string) => s === 'credential:read').length;
			expect(readScopeCount).toBe(1);
		});

		it('should not add credential:read scope to non-global credentials', async () => {
			//
			// ARRANGE
			//
			const user = await createMember();
			const mockNonGlobalCredential = {
				id: 'non-global-cred-1',
				name: 'Non-Global Test Credential',
				type: 'testCredential',
				isGlobal: false,
				shared: [
					{
						projectId: 'project-1',
						role: 'credential:user',
					},
				],
			} as any;
			const userProjectRelations = [] as any[];

			//
			// ACT
			//
			const result = roleService.addScopes(mockNonGlobalCredential, user, userProjectRelations);

			//
			// ASSERT
			//
			expect(result).toHaveProperty('scopes');
			// Should not contain credential:read because the user only has credential:user role
			// and isGlobal is false
			expect(result.scopes).not.toContain('credential:read');
		});

		it('should not add credential:read scope to credentials without isGlobal property', async () => {
			//
			// ARRANGE
			//
			const user = await createMember();
			const mockCredentialWithoutIsGlobal = {
				id: 'cred-no-flag',
				name: 'Credential Without isGlobal',
				type: 'testCredential',
				// isGlobal not specified
				shared: [
					{
						projectId: 'project-1',
						role: 'credential:user',
					},
				],
			} as any;
			const userProjectRelations = [] as any[];

			//
			// ACT
			//
			const result = roleService.addScopes(
				mockCredentialWithoutIsGlobal,
				user,
				userProjectRelations,
			);

			//
			// ASSERT
			//
			expect(result).toHaveProperty('scopes');
			// Should not contain credential:read because the user only has credential:user role
			// and isGlobal is not specified
			expect(result.scopes).not.toContain('credential:read');
		});

		it('should not add credential:read scope to workflow entities even with isGlobal property', async () => {
			//
			// ARRANGE
			//
			// Note: While workflows typically don't have isGlobal, the implementation
			// only adds credential:read scope for credential entities, not workflows
			const user = await createMember();
			const mockWorkflowWithIsGlobal = {
				id: 'workflow-1',
				name: 'Test Workflow',
				active: true,
				versionId: 'version-1',
				isGlobal: true,
				shared: [
					{
						projectId: 'project-1',
						role: 'workflow:editor',
					},
				],
			} as any;
			const userProjectRelations = [] as any[];

			//
			// ACT
			//
			const result = roleService.addScopes(mockWorkflowWithIsGlobal, user, userProjectRelations);

			//
			// ASSERT
			//
			expect(result).toHaveProperty('scopes');
			// The implementation only adds credential:read for credential entities (entityType === 'credential')
			// Workflows should not get credential:read scope even if they have isGlobal: true
			expect(result.scopes).not.toContain('credential:read');
		});
	});

	describe('rolesWithScope', () => {
		it('should return built-in project roles with given scope', async () => {
			//
			// ACT
			//
			const roles = await roleService.rolesWithScope('project', ['project:read']);

			//
			// ASSERT
			//
			expect(roles).toBeInstanceOf(Array);
			expect(roles.length).toBeGreaterThan(0);
			// Should include built-in project roles that have project:read
			expect(roles).toContain('project:admin');
			expect(roles).toContain('project:editor');
		});

		it('should return built-in credential roles with given scope', async () => {
			//
			// ACT
			//
			const roles = await roleService.rolesWithScope('credential', ['credential:read']);

			//
			// ASSERT
			//
			expect(roles).toBeInstanceOf(Array);
			expect(roles.length).toBeGreaterThan(0);
			// Should include built-in credential roles that have credential:read
			expect(roles).toContain('credential:owner');
			expect(roles).toContain('credential:user');
		});

		it('should handle multiple scopes', async () => {
			//
			// ACT
			//
			const roles = await roleService.rolesWithScope('project', ['project:read', 'project:update']);

			//
			// ASSERT
			//
			expect(roles).toBeInstanceOf(Array);
			expect(roles.length).toBeGreaterThan(0);
			// Project admin should have both scopes
			expect(roles).toContain('project:admin');
		});

		it('should handle single scope as string', async () => {
			//
			// ACT
			//
			const roles = await roleService.rolesWithScope('workflow', 'workflow:read');

			//
			// ASSERT
			//
			expect(roles).toBeInstanceOf(Array);
			expect(roles.length).toBeGreaterThan(0);
		});

		it('should return empty array when no roles match the scopes', async () => {
			//
			// ACT
			//
			const roles = await roleService.rolesWithScope('project', ['nonexistent:scope' as any]);

			//
			// ASSERT
			//
			expect(roles).toEqual([]);
		});

		it('should cache results for repeated calls', async () => {
			//
			// ACT
			//
			const roles1 = await roleService.rolesWithScope('project', ['project:read']);
			const roles2 = await roleService.rolesWithScope('project', ['project:read']);

			//
			// ASSERT
			//
			expect(roles1).toEqual(roles2);
		});
	});
});
