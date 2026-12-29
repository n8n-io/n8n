import type { LicenseState } from '@n8n/backend-common';
import { Logger } from '@n8n/backend-common';
import { CredentialConnectionCleanupProxy } from '../../credentials/credential-connection-cleanup-proxy.service';
import { EventService } from '../../events/event.service';
import { RoleCacheService } from '../role-cache.service';
import { RoleDeletionCheckProxy } from '../role-deletion-check-proxy.service';
import { RoleService } from '../role.service';
import { RoleRepository, ScopeRepository, TransactionRunner } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

describe('RoleService.rolesWithScope', () => {
	const licenseState = mock<LicenseState>();
	const roleRepository = mock<RoleRepository>();
	const scopeRepository = mock<ScopeRepository>();
	const roleCacheService = mock<RoleCacheService>();
	const logger = mock<Logger>();
	const roleDeletionCheckProxy = mock<RoleDeletionCheckProxy>();
	const eventService = mock<EventService>();
	const transactionRunner = mock<TransactionRunner>();
	const credentialConnectionCleanupProxy = mock<CredentialConnectionCleanupProxy>();

	const roleService = new RoleService(
		licenseState,
		roleRepository,
		scopeRepository,
		roleCacheService,
		logger,
		roleDeletionCheckProxy,
		eventService,
		transactionRunner,
		credentialConnectionCleanupProxy,
	);

	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('core functionality', () => {
		it('should convert single scope to array and call cache service', async () => {
			const mockRoles = ['project:admin', 'project:editor'];
			roleCacheService.getRolesWithAllScopes.mockResolvedValue(mockRoles);

			const result = await roleService.rolesWithScope('project', 'project:read');

			expect(roleCacheService.getRolesWithAllScopes).toHaveBeenCalledWith('project', [
				'project:read',
			]);
			expect(result).toEqual(mockRoles);
		});

		it('should pass array scopes through correctly', async () => {
			const mockRoles = ['project:admin'];
			const inputScopes = ['project:read' as const, 'project:update' as const];
			roleCacheService.getRolesWithAllScopes.mockResolvedValue(mockRoles);

			const result = await roleService.rolesWithScope('project', inputScopes);

			expect(roleCacheService.getRolesWithAllScopes).toHaveBeenCalledWith('project', inputScopes);
			expect(result).toEqual(mockRoles);
		});

		it('should pass any-of scopes through to the cache service', async () => {
			const mockRoles = ['project:admin'];
			const anyOf = ['credential:connect' as const, 'credential:share' as const];
			roleCacheService.getRolesWithAllScopes.mockResolvedValue(mockRoles);

			const result = await roleService.rolesWithScope(
				'project',
				'credential:read',
				undefined,
				anyOf,
			);

			expect(roleCacheService.getRolesWithAllScopes).toHaveBeenCalledWith(
				'project',
				['credential:read'],
				undefined,
				anyOf,
			);
			expect(result).toEqual(mockRoles);
		});

		it('should handle empty array input', async () => {
			const mockRoles: string[] = [];
			roleCacheService.getRolesWithAllScopes.mockResolvedValue(mockRoles);

			const result = await roleService.rolesWithScope('project', []);

			expect(roleCacheService.getRolesWithAllScopes).toHaveBeenCalledWith('project', []);
			expect(result).toEqual([]);
		});
	});

	describe('cache service integration', () => {
		it('should work with different namespaces', async () => {
			const credentialRoles = ['credential:owner'];
			const workflowRoles = ['workflow:owner'];

			roleCacheService.getRolesWithAllScopes.mockImplementation(async (namespace) => {
				if (namespace === 'credential') return credentialRoles;
				if (namespace === 'workflow') return workflowRoles;
				return [];
			});

			const credentialResult = await roleService.rolesWithScope('credential', ['credential:read']);
			const workflowResult = await roleService.rolesWithScope('workflow', ['workflow:read']);

			expect(credentialResult).toEqual(credentialRoles);
			expect(workflowResult).toEqual(workflowRoles);
			expect(roleCacheService.getRolesWithAllScopes).toHaveBeenCalledTimes(2);
		});

		it('should propagate cache service errors', async () => {
			const cacheError = new Error('Cache service failed');
			roleCacheService.getRolesWithAllScopes.mockRejectedValue(cacheError);

			await expect(roleService.rolesWithScope('project', ['project:read'])).rejects.toThrow(
				cacheError,
			);
		});

		it('should handle successful cache responses', async () => {
			const mockRoles = ['project:admin', 'project:editor', 'project:viewer'];
			roleCacheService.getRolesWithAllScopes.mockResolvedValue(mockRoles);

			const result = await roleService.rolesWithScope('project', [
				'project:read',
				'project:update',
			]);

			expect(roleCacheService.getRolesWithAllScopes).toHaveBeenCalledWith('project', [
				'project:read',
				'project:update',
			]);
			expect(result).toEqual(mockRoles);
		});
	});

	describe('input validation', () => {
		it('should handle various valid scope formats', async () => {
			const mockRoles = ['credential:owner'];
			roleCacheService.getRolesWithAllScopes.mockResolvedValue(mockRoles);

			// Test different scope formats
			await roleService.rolesWithScope('credential', 'credential:read');
			await roleService.rolesWithScope('workflow', 'workflow:execute');
			await roleService.rolesWithScope('project', 'project:delete');

			expect(roleCacheService.getRolesWithAllScopes).toHaveBeenCalledTimes(3);
			expect(roleCacheService.getRolesWithAllScopes).toHaveBeenNthCalledWith(1, 'credential', [
				'credential:read',
			]);
			expect(roleCacheService.getRolesWithAllScopes).toHaveBeenNthCalledWith(2, 'workflow', [
				'workflow:execute',
			]);
			expect(roleCacheService.getRolesWithAllScopes).toHaveBeenNthCalledWith(3, 'project', [
				'project:delete',
			]);
		});

		it('should handle mixed scope arrays', async () => {
			const mockRoles = ['project:admin'];
			const mixedScopes = [
				'project:read' as const,
				'project:update' as const,
				'project:delete' as const,
			];
			roleCacheService.getRolesWithAllScopes.mockResolvedValue(mockRoles);

			const result = await roleService.rolesWithScope('project', mixedScopes);

			expect(roleCacheService.getRolesWithAllScopes).toHaveBeenCalledWith('project', mixedScopes);
			expect(result).toEqual(mockRoles);
		});
	});

	describe('edge cases', () => {
		it('should handle empty results from cache service', async () => {
			roleCacheService.getRolesWithAllScopes.mockResolvedValue([]);

			const result = await roleService.rolesWithScope('global', ['user:read' as const]);

			expect(result).toEqual([]);
		});

		it('should handle single role result', async () => {
			const mockRoles = ['project:viewer'];
			roleCacheService.getRolesWithAllScopes.mockResolvedValue(mockRoles);

			const result = await roleService.rolesWithScope('project', 'project:read');

			expect(result).toEqual(mockRoles);
		});
	});
});
