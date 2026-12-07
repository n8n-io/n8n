import { Logger } from '@n8n/backend-common';
import { ProjectRelationRepository, RoleRepository } from '@n8n/db';
import { staticRolesWithScope } from '@n8n/permissions';
import type { MockedFunction } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { type CacheService } from '../cache/cache.service';
import { RoleCacheService } from '../role-cache.service';

// Mock static function
vi.mock('@n8n/permissions', async () => ({
	...(await vi.importActual<typeof import('@n8n/permissions')>('@n8n/permissions')),
	staticRolesWithScope: vi.fn(),
}));

describe('RoleCacheService', () => {
	const cacheService = mock<CacheService>();
	const logger = mock<Logger>();
	const roleRepository = mock<RoleRepository>();
	const projectRelationRepository = mock<ProjectRelationRepository>();
	const staticRolesMock = staticRolesWithScope as MockedFunction<typeof staticRolesWithScope>;

	const roleCacheService = new RoleCacheService(
		cacheService,
		logger,
		roleRepository,
		projectRelationRepository,
	);

	const mockRoleScopeMap = {
		project: {
			'project:admin': {
				scopes: ['project:read', 'project:update', 'project:delete', 'credential:read'],
			},
			'project:editor': {
				scopes: ['project:read', 'project:update'],
			},
			'project:viewer': {
				scopes: ['project:read'],
			},
		},
		credential: {
			'credential:owner': {
				scopes: ['credential:read', 'credential:update'],
			},
		},
		workflow: {
			'workflow:owner': {
				scopes: ['workflow:read', 'workflow:update', 'credential:read'],
			},
		},
	};

	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('getRolesWithAllScopes', () => {
		it('should return empty array when no scopes provided', async () => {
			const result = await roleCacheService.getRolesWithAllScopes('project', []);

			expect(result).toEqual([]);
			expect(cacheService.get).not.toHaveBeenCalled();
		});

		it('should return roles matching namespace and all required scopes', async () => {
			cacheService.get.mockResolvedValue(mockRoleScopeMap);

			const result = await roleCacheService.getRolesWithAllScopes('project', [
				'project:read',
				'project:update',
			]);

			expect(result).toContain('project:admin');
			expect(result).toContain('project:editor');
			expect(result).not.toContain('project:viewer'); // Missing 'project:update'
			expect(result).not.toContain('credential:owner'); // Wrong namespace
		});

		it('should exclude roles from different namespaces', async () => {
			cacheService.get.mockResolvedValue(mockRoleScopeMap);

			const result = await roleCacheService.getRolesWithAllScopes('credential', [
				'credential:read',
			]);

			expect(result).toContain('credential:owner');
			expect(result).not.toContain('project:admin');
			expect(result).not.toContain('workflow:owner');
		});

		it('should exclude roles missing any required scope', async () => {
			cacheService.get.mockResolvedValue(mockRoleScopeMap);

			const result = await roleCacheService.getRolesWithAllScopes('project', [
				'project:read',
				'project:update',
				'project:delete',
			]);

			expect(result).toContain('project:admin'); // Has all three scopes
			expect(result).not.toContain('project:editor'); // Missing 'project:delete'
			expect(result).not.toContain('project:viewer'); // Missing 'project:update' and 'project:delete'
		});

		it('should keep only roles that also hold one of the extra scopes', async () => {
			cacheService.get.mockResolvedValue(mockRoleScopeMap);

			const result = await roleCacheService.getRolesWithAllScopes(
				'project',
				['project:read'],
				undefined,
				['project:update', 'project:delete'],
			);

			expect(result).toContain('project:admin');
			expect(result).toContain('project:editor');
			expect(result).not.toContain('project:viewer'); // Holds nothing beyond 'project:read'
		});
	});

	describe('cache behavior', () => {
		it('should use cached data when available', async () => {
			cacheService.get.mockResolvedValue(mockRoleScopeMap);

			const result = await roleCacheService.getRolesWithAllScopes('project', ['project:read']);

			expect(cacheService.get).toHaveBeenCalledWith('roles:scope-map', {
				refreshFn: expect.any(Function),
				fallbackValue: undefined,
			});
			expect(result).toContain('project:admin');
			expect(result).toContain('project:editor');
			expect(result).toContain('project:viewer');
		});

		it('should fallback to static roles when cache returns undefined', async () => {
			cacheService.get.mockResolvedValue(undefined);
			staticRolesMock.mockReturnValue(['static:role']);

			const result = await roleCacheService.getRolesWithAllScopes('project', ['project:read']);

			expect(staticRolesMock).toHaveBeenCalledWith('project', ['project:read']);
			expect(result).toEqual(['static:role']);
			expect(logger.error).toHaveBeenCalledWith(
				'Role scope map is undefined, falling back to static roles',
			);
		});

		it('should pass the extra scopes to the static fallback', async () => {
			cacheService.get.mockResolvedValue(undefined);
			staticRolesMock.mockReturnValue([]);

			await roleCacheService.getRolesWithAllScopes('project', ['project:read'], undefined, [
				'project:update',
			]);

			expect(staticRolesMock).toHaveBeenCalledWith('project', ['project:read'], ['project:update']);
		});
	});

	describe('buildRoleScopeMap', () => {
		it('should refresh cache with new data from database', async () => {
			const mockRoles = [
				{
					slug: 'project:admin',
					displayName: 'Project Admin',
					description: 'Admin role for projects',
					systemRole: true,
					roleType: 'project' as const,
					projectRelations: [],
					roleMappingRules: [],
					createdAt: new Date(),
					updatedAt: new Date(),
					setUpdateDate: () => {},
					scopes: [
						{
							slug: 'project:read' as const,
							displayName: 'Read Projects',
							description: 'Can read project data',
						},
						{
							slug: 'project:update' as const,
							displayName: 'Update Projects',
							description: 'Can update project data',
						},
					],
				},
				{
					slug: 'credential:owner',
					displayName: 'Credential Owner',
					description: 'Owner of credentials',
					systemRole: true,
					createdAt: new Date(),
					setUpdateDate: () => {},
					updatedAt: new Date(),
					roleType: 'credential' as const,
					projectRelations: [],
					roleMappingRules: [],
					scopes: [
						{
							slug: 'credential:read' as const,
							displayName: 'Read Credentials',
							description: 'Can read credential data',
						},
						{
							slug: 'credential:update' as const,
							displayName: 'Update Credentials',
							description: 'Can update credential data',
						},
					],
				},
			];
			roleRepository.findAll.mockResolvedValue(mockRoles);

			await roleCacheService.refreshCache();

			expect(roleRepository.findAll).toHaveBeenCalledTimes(1);
			expect(cacheService.set).toHaveBeenCalledWith(
				'roles:scope-map',
				{
					project: {
						'project:admin': {
							scopes: ['project:read', 'project:update'],
						},
					},
					credential: {
						'credential:owner': {
							scopes: ['credential:read', 'credential:update'],
						},
					},
				},
				300000, // 5 minutes TTL
			);
		});

		it('should handle database errors and rethrow with logging', async () => {
			const dbError = new Error('Database connection failed');
			roleRepository.findAll.mockRejectedValue(dbError);

			await expect(roleCacheService.refreshCache()).rejects.toThrow(dbError);

			expect(logger.error).toHaveBeenCalledWith('Failed to build role scope from database', {
				error: dbError,
			});
		});
	});

	describe('cache management', () => {
		it('should invalidate cache correctly', async () => {
			await roleCacheService.invalidateCache();

			expect(cacheService.delete).toHaveBeenCalledWith('roles:scope-map');
		});

		it('should invalidate project-owner cache entries for each user personal project', async () => {
			projectRelationRepository.getPersonalProjectsForUsers.mockResolvedValueOnce([
				'project-1',
				'project-2',
			]);

			await roleCacheService.invalidateProjectOwnerCacheForUsers(['user-1', 'user-2']);

			expect(projectRelationRepository.getPersonalProjectsForUsers).toHaveBeenCalledWith([
				'user-1',
				'user-2',
			]);
			expect(cacheService.deleteFromHash).toHaveBeenCalledTimes(2);
			expect(cacheService.deleteFromHash).toHaveBeenCalledWith('project-owner', 'project-1');
			expect(cacheService.deleteFromHash).toHaveBeenCalledWith('project-owner', 'project-2');
		});

		it('should skip lookup and cache deletion when no user ids are provided', async () => {
			await roleCacheService.invalidateProjectOwnerCacheForUsers([]);

			expect(projectRelationRepository.getPersonalProjectsForUsers).not.toHaveBeenCalled();
			expect(cacheService.deleteFromHash).not.toHaveBeenCalled();
		});

		it('should not delete from cache when users have no personal projects', async () => {
			projectRelationRepository.getPersonalProjectsForUsers.mockResolvedValueOnce([]);

			await roleCacheService.invalidateProjectOwnerCacheForUsers(['user-1']);

			expect(projectRelationRepository.getPersonalProjectsForUsers).toHaveBeenCalledWith([
				'user-1',
			]);
			expect(cacheService.deleteFromHash).not.toHaveBeenCalled();
		});

		it('should refresh cache with new data from database', async () => {
			const mockRoles = [
				{
					slug: 'workflow:custom',
					displayName: 'Custom Workflow Role',
					description: 'Custom workflow access',
					systemRole: false,
					roleType: 'workflow' as const,
					projectRelations: [],
					roleMappingRules: [],
					createdAt: new Date(),
					updatedAt: new Date(),
					setUpdateDate: () => {},
					scopes: [
						{
							slug: 'workflow:read' as const,
							displayName: 'Read Workflows',
							description: 'Can read workflow data',
						},
					],
				},
			];
			roleRepository.findAll.mockResolvedValue(mockRoles);

			await roleCacheService.refreshCache();

			expect(roleRepository.findAll).toHaveBeenCalledTimes(1);
			expect(cacheService.set).toHaveBeenCalledWith(
				'roles:scope-map',
				{
					workflow: {
						'workflow:custom': {
							scopes: ['workflow:read'],
						},
					},
				},
				300000, // 5 minutes TTL
			);
		});
	});

	describe('error scenarios', () => {
		it('should fail if cache service fails to provide data', async () => {
			const cacheError = new Error('Cache service unavailable');
			cacheService.get.mockRejectedValue(cacheError);
			staticRolesMock.mockReturnValue(['fallback:role']);

			// This should not throw, but rather handle the error gracefully
			await expect(
				roleCacheService.getRolesWithAllScopes('project', ['project:read']),
			).rejects.toThrow(cacheError);
		});

		it('should log errors and rethrow when database fails during refresh', async () => {
			const dbError = new Error('Database query timeout');
			roleRepository.findAll.mockRejectedValue(dbError);

			// Trigger database call through cache refresh
			cacheService.get.mockImplementation(async (key, options) => {
				if (options?.refreshFn) {
					await options.refreshFn(key);
				}
				return undefined;
			});

			await expect(
				roleCacheService.getRolesWithAllScopes('project', ['project:read']),
			).rejects.toThrow(dbError);

			expect(logger.error).toHaveBeenCalledWith('Failed to build role scope from database', {
				error: dbError,
			});
		});
	});
});
