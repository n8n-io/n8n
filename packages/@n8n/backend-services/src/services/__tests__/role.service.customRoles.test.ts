import type { CreateRoleDto, UpdateRoleDto } from '@n8n/api-types';
import type { LicenseState } from '@n8n/backend-common';
import { Logger } from '@n8n/backend-common';
import { EventService } from '../../events/event.service';
import { RoleCacheService } from '../role-cache.service';
import { RoleDeletionCheckProxy } from '../role-deletion-check-proxy.service';
import { RoleService } from '../role.service';
import type { Role, Scope as DBScope } from '@n8n/db';
import { RoleRepository, ScopeRepository } from '@n8n/db';
import { MANDATORY_INSTANCE_SCOPES } from '@n8n/permissions';
import { mock } from 'vitest-mock-extended';

import { BadRequestError } from '@n8n/errors';

describe('RoleService custom role scope whitelist', () => {
	const licenseState = mock<LicenseState>();
	const roleRepository = mock<RoleRepository>();
	const scopeRepository = mock<ScopeRepository>();
	const roleCacheService = mock<RoleCacheService>();
	const logger = mock<Logger>();
	const roleDeletionCheckProxy = mock<RoleDeletionCheckProxy>();
	const eventService = mock<EventService>();

	const roleService = new RoleService(
		licenseState,
		roleRepository,
		scopeRepository,
		roleCacheService,
		logger,
		roleDeletionCheckProxy,
		eventService,
	);

	beforeEach(() => {
		vi.clearAllMocks();
		// Resolve every requested scope as a valid DB scope so that, absent the
		// whitelist check, the create/update path succeeds - isolating the test to
		// the roleType restriction. Deduped like the real repository, which returns
		// distinct rows.
		scopeRepository.findByList.mockImplementation(
			async (slugs: string[]) =>
				[...new Set(slugs)].map((slug) => ({ slug })) as unknown as DBScope[],
		);
		roleRepository.save.mockResolvedValue({
			slug: 'project:custom-abc123',
			scopes: [],
		} as unknown as Role);
		roleRepository.updateRole.mockResolvedValue({
			slug: 'project:custom-abc123',
			scopes: [],
		} as unknown as Role);
	});

	/** Scope slugs the service handed to `roleRepository.save`. */
	const savedScopeSlugs = () =>
		(roleRepository.save.mock.calls[0][0] as Role).scopes.map((scope) => scope.slug);

	/** Scope slugs the service handed to `roleRepository.updateRole`. */
	const updatedScopeSlugs = () =>
		(roleRepository.updateRole.mock.calls[0][1].scopes as DBScope[]).map((scope) => scope.slug);

	describe('mandatory instance scopes', () => {
		it('adds them to a global role created with an empty scope list', async () => {
			const dto = {
				displayName: 'Bare Global Role',
				roleType: 'global',
				scopes: [],
			} as unknown as CreateRoleDto;

			await expect(roleService.createCustomRole(dto)).resolves.toBeDefined();
			expect(savedScopeSlugs()).toEqual([...MANDATORY_INSTANCE_SCOPES]);
		});

		it('adds them to a global role created without them', async () => {
			const dto = {
				displayName: 'Auditor',
				roleType: 'global',
				scopes: ['insights:read'],
			} as CreateRoleDto;

			await expect(roleService.createCustomRole(dto)).resolves.toBeDefined();
			expect(savedScopeSlugs()).toEqual(['insights:read', ...MANDATORY_INSTANCE_SCOPES]);
		});

		it('restores them when a global role update strips them', async () => {
			const dto = { scopes: ['insights:read'] } as UpdateRoleDto;

			await expect(
				roleService.updateCustomRole({
					slug: 'global:custom-abc123',
					newRole: dto,
					userId: 'user-id',
				}),
			).resolves.toBeDefined();
			expect(updatedScopeSlugs()).toEqual(['insights:read', ...MANDATORY_INSTANCE_SCOPES]);
		});

		it('does not duplicate them when the caller already sent them', async () => {
			const dto = {
				displayName: 'Explicit Global Role',
				roleType: 'global',
				scopes: ['user:list', 'tag:read'],
			} as CreateRoleDto;

			await expect(roleService.createCustomRole(dto)).resolves.toBeDefined();
			expect(savedScopeSlugs()).toEqual([...MANDATORY_INSTANCE_SCOPES]);
		});

		it('leaves a created project role untouched', async () => {
			const dto = {
				displayName: 'Project Role',
				roleType: 'project',
				scopes: ['workflow:create'],
			} as CreateRoleDto;

			await expect(roleService.createCustomRole(dto)).resolves.toBeDefined();
			// `user:list` is not on the project whitelist, so adding it would make
			// every project-role write fail.
			expect(savedScopeSlugs()).toEqual(['workflow:create']);
		});

		it('leaves an updated project role untouched', async () => {
			const dto = { scopes: ['workflow:create'] } as UpdateRoleDto;

			await expect(
				roleService.updateCustomRole({
					slug: 'project:custom-abc123',
					newRole: dto,
					userId: 'user-id',
				}),
			).resolves.toBeDefined();
			expect(updatedScopeSlugs()).toEqual(['workflow:create']);
		});

		it('leaves a project role created with an empty scope list empty', async () => {
			const dto = {
				displayName: 'Empty Project Role',
				roleType: 'project',
				scopes: [],
			} as unknown as CreateRoleDto;

			await expect(roleService.createCustomRole(dto)).resolves.toBeDefined();
			expect(savedScopeSlugs()).toEqual([]);
		});

		it('does not report a repeated input slug as invalid', async () => {
			const dto = {
				displayName: 'Duplicated Scopes Role',
				roleType: 'project',
				scopes: ['workflow:create', 'workflow:create'],
			} as CreateRoleDto;

			await expect(roleService.createCustomRole(dto)).resolves.toBeDefined();
			expect(savedScopeSlugs()).toEqual(['workflow:create']);
		});

		it('still rejects an unknown scope', async () => {
			const dto = {
				displayName: 'Unknown Scope Role',
				roleType: 'global',
				scopes: ['not:a-scope'],
			} as CreateRoleDto;
			// Resolve only the mandatory scopes, so the requested one comes back invalid.
			scopeRepository.findByList.mockResolvedValueOnce(
				MANDATORY_INSTANCE_SCOPES.map((slug) => ({ slug })) as unknown as DBScope[],
			);

			await expect(roleService.createCustomRole(dto)).rejects.toThrow(
				'The following scopes are invalid: not:a-scope',
			);
			expect(roleRepository.save).not.toHaveBeenCalled();
		});
	});

	describe('createCustomRole', () => {
		it('rejects a project role carrying a global-only scope', async () => {
			const dto = {
				displayName: 'Bad Project Role',
				roleType: 'project',
				scopes: ['user:create'],
			} as CreateRoleDto;

			await expect(roleService.createCustomRole(dto)).rejects.toThrow(BadRequestError);
			expect(roleRepository.save).not.toHaveBeenCalled();
		});

		it('rejects a global role carrying a project-only scope', async () => {
			const dto = {
				displayName: 'Bad Global Role',
				roleType: 'global',
				scopes: ['workflow:create'],
			} as CreateRoleDto;

			await expect(roleService.createCustomRole(dto)).rejects.toThrow(BadRequestError);
			expect(roleRepository.save).not.toHaveBeenCalled();
		});

		it('accepts a project role limited to project-scoped scopes', async () => {
			const dto = {
				displayName: 'Good Project Role',
				roleType: 'project',
				scopes: ['workflow:create', 'project:read'],
			} as CreateRoleDto;

			await expect(roleService.createCustomRole(dto)).resolves.toBeDefined();
			expect(roleRepository.save).toHaveBeenCalled();
		});

		it('accepts a global role limited to global-scoped scopes', async () => {
			const dto = {
				displayName: 'Good Global Role',
				roleType: 'global',
				scopes: ['user:create'],
			} as CreateRoleDto;

			await expect(roleService.createCustomRole(dto)).resolves.toBeDefined();
			expect(roleRepository.save).toHaveBeenCalled();
		});
	});

	describe('updateCustomRole', () => {
		it('rejects updating a project role with a global-only scope', async () => {
			const dto = { scopes: ['user:create'] } as UpdateRoleDto;

			await expect(
				roleService.updateCustomRole({
					slug: 'project:custom-abc123',
					newRole: dto,
					userId: 'user-id',
				}),
			).rejects.toThrow(BadRequestError);
			expect(roleRepository.updateRole).not.toHaveBeenCalled();
		});

		it('accepts updating a project role with project-scoped scopes and emits custom-role-updated', async () => {
			const dto = { scopes: ['workflow:create'] } as UpdateRoleDto;

			await expect(
				roleService.updateCustomRole({
					slug: 'project:custom-abc123',
					newRole: dto,
					userId: 'user-id',
				}),
			).resolves.toBeDefined();
			expect(roleRepository.updateRole).toHaveBeenCalled();
			expect(eventService.emit).toHaveBeenCalledWith('custom-role-updated', {
				userId: 'user-id',
				roleSlug: 'project:custom-abc123',
				scopes: [],
			});
		});

		it('invalidates the project-owner cache after updating scopes on a global role', async () => {
			roleRepository.updateRole.mockResolvedValueOnce({
				slug: 'global:custom-abc123',
				roleType: 'global',
				scopes: [{ slug: 'credential:read' }],
			} as unknown as Role);

			await roleService.updateCustomRole({
				slug: 'global:custom-abc123',
				newRole: { scopes: ['credential:read'] },
				userId: 'admin-id',
			});

			expect(roleCacheService.invalidateProjectOwnerCache).toHaveBeenCalledOnce();
			expect(roleRepository.updateRole.mock.invocationCallOrder[0]).toBeLessThan(
				roleCacheService.invalidateProjectOwnerCache.mock.invocationCallOrder[0],
			);
		});

		it('does not invalidate the project-owner cache when updating only metadata on a global role', async () => {
			roleRepository.updateRole.mockResolvedValueOnce({
				slug: 'global:custom-abc123',
				roleType: 'global',
				scopes: [{ slug: 'credential:read' }],
			} as unknown as Role);

			await roleService.updateCustomRole({
				slug: 'global:custom-abc123',
				newRole: { displayName: 'Renamed Global Role', description: 'Updated description' },
				userId: 'admin-id',
			});

			expect(roleCacheService.invalidateProjectOwnerCache).not.toHaveBeenCalled();
		});

		it('does not invalidate the project-owner cache after updating scopes on a project role', async () => {
			await roleService.updateCustomRole({
				slug: 'project:custom-abc123',
				newRole: { scopes: ['workflow:read'] },
				userId: 'admin-id',
			});

			expect(roleCacheService.invalidateProjectOwnerCache).not.toHaveBeenCalled();
		});
	});

	describe('removeCustomRole', () => {
		it('invalidates the project-owner cache when removing a global role with reassigned users', async () => {
			const customRole = {
				slug: 'global:custom-abc123',
				roleType: 'global',
				systemRole: false,
				scopes: [],
			} as unknown as Role;
			const targetRole = {
				slug: 'global:member',
				roleType: 'global',
				systemRole: true,
				scopes: [],
			} as unknown as Role;

			roleRepository.findBySlug.mockResolvedValueOnce(customRole).mockResolvedValueOnce(targetRole);
			roleRepository.countUsersWithRole.mockResolvedValueOnce(2);
			roleDeletionCheckProxy.findRoleDeletionBlockers.mockResolvedValueOnce([]);

			await roleService.removeCustomRole({
				slug: 'global:custom-abc123',
				reassignRoleSlug: 'global:member',
				userId: 'admin-id',
			});

			expect(roleCacheService.invalidateProjectOwnerCache).toHaveBeenCalledOnce();
			expect(roleRepository.reassignUsersAndRemove.mock.invocationCallOrder[0]).toBeLessThan(
				roleCacheService.invalidateProjectOwnerCache.mock.invocationCallOrder[0],
			);
		});

		it('does not invalidate the project-owner cache when removing a project role', async () => {
			const customRole = {
				slug: 'project:custom-abc123',
				roleType: 'project',
				systemRole: false,
				scopes: [],
			} as unknown as Role;
			const targetRole = {
				slug: 'project:viewer',
				roleType: 'project',
				systemRole: true,
				scopes: [],
			} as unknown as Role;

			roleRepository.findBySlug.mockResolvedValueOnce(customRole).mockResolvedValueOnce(targetRole);
			roleRepository.countUsersWithRole.mockResolvedValueOnce(1);
			roleDeletionCheckProxy.findRoleDeletionBlockers.mockResolvedValueOnce([]);

			await roleService.removeCustomRole({
				slug: 'project:custom-abc123',
				reassignRoleSlug: 'project:viewer',
				userId: 'admin-id',
			});

			expect(roleCacheService.invalidateProjectOwnerCache).not.toHaveBeenCalled();
		});
	});

	describe('addScopesToRole and removeScopesFromRole', () => {
		it('invalidates the project-owner cache when adding scopes to a global role', async () => {
			const globalRole = {
				slug: 'global:custom-abc123',
				roleType: 'global',
				scopes: [],
			} as unknown as Role;
			roleRepository.findBySlug.mockResolvedValueOnce(globalRole);
			scopeRepository.findByListOrFail.mockResolvedValueOnce([
				{ slug: 'credential:use' },
			] as unknown as DBScope[]);

			await roleService.addScopesToRole('global:custom-abc123', ['credential:use']);

			expect(roleCacheService.invalidateProjectOwnerCache).toHaveBeenCalledOnce();
		});

		it('invalidates the project-owner cache when removing scopes from a global role', async () => {
			const globalRole = {
				slug: 'global:custom-abc123',
				roleType: 'global',
				scopes: [{ slug: 'credential:use' }],
			} as unknown as Role;
			roleRepository.findBySlug.mockResolvedValueOnce(globalRole);

			await roleService.removeScopesFromRole('global:custom-abc123', ['credential:use']);

			expect(roleCacheService.invalidateProjectOwnerCache).toHaveBeenCalledOnce();
		});

		it('does not invalidate the project-owner cache when modifying scopes on a project role', async () => {
			const projectRole = {
				slug: 'project:admin',
				roleType: 'project',
				scopes: [{ slug: 'workflow:read' }],
			} as unknown as Role;
			roleRepository.findBySlug.mockResolvedValueOnce(projectRole);

			await roleService.removeScopesFromRole('project:admin', ['workflow:read']);

			expect(roleCacheService.invalidateProjectOwnerCache).not.toHaveBeenCalled();
		});
	});
});
