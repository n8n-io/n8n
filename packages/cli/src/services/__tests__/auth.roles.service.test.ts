import { Logger } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import { CANVAS_ONLY_PERSONAL_SPACE_DENIABLE_SCOPES, type GlobalConfig } from '@n8n/config';
import { AuthRolesService, Role, Scope } from '@n8n/db';
import type { DbLock, DbLockService } from '@n8n/db';
import {
	ALL_SCOPES,
	ALL_ROLES,
	scopeInformation,
	PROJECT_OWNER_ROLE_SLUG,
	PROJECT_ADMIN_ROLE_SLUG,
	PROJECT_EDITOR_ROLE_SLUG,
	PERSONAL_SPACE_PUBLISHING_SETTING,
	PERSONAL_SPACE_SHARING_SETTING,
	PROMOTION_PROJECT_ACCESS_SETTING_KEYS,
	GLOBAL_OWNER_ROLE_SLUG,
	GLOBAL_ADMIN_ROLE_SLUG,
	GLOBAL_MEMBER_ROLE_SLUG,
} from '@n8n/permissions';
import type { EntityManager, FindManyOptions, Repository } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

const SHARING_SCOPES = PERSONAL_SPACE_SHARING_SETTING.scopes;

describe('AuthRolesService', () => {
	const logger = mockInstance(Logger);

	// Mock repositories returned by EntityManager.getRepository()
	const scopeRepository = mock<Repository<Scope>>();
	const roleRepository = mock<Repository<Role>>();

	// Mock EntityManager provided by DbLockService.withLock()
	const mockEntityManager = mock<EntityManager>();
	mockEntityManager.getRepository.mockImplementation((entity) => {
		if (entity === Scope) return scopeRepository as never;
		if (entity === Role) return roleRepository as never;
		throw new Error(`Unexpected entity: ${String(entity)}`);
	});
	// Default: no settings rows (backward compat: undefined values => grant scopes)
	mockEntityManager.findBy.mockResolvedValue([]);
	mockEntityManager.findOneBy.mockResolvedValue(null);

	// Mock DbLockService that executes the callback with our mock EntityManager
	const dbLockService = mock<DbLockService>();
	dbLockService.withLock.mockImplementation(
		async (_lockId: DbLock, fn: (tx: EntityManager) => Promise<unknown>) =>
			await fn(mockEntityManager),
	);

	const globalConfig = mock<GlobalConfig>({
		canvasOnly: { enabled: false, personalSpaceScopeDenyList: [] },
	});

	const authRolesService = new AuthRolesService(logger, dbLockService, globalConfig);

	// Helper functions for creating test data
	function createScope(
		slug: string,
		options?: Partial<Pick<Scope, 'displayName' | 'description'>>,
	): Scope {
		const scope = new Scope();
		scope.slug = slug as Scope['slug'];
		if (options?.displayName !== undefined) {
			scope.displayName = options.displayName;
		} else {
			scope.displayName = scopeInformation[slug as Scope['slug']]?.displayName ?? slug;
		}
		if (options?.description !== undefined) {
			scope.description = options.description;
		} else {
			scope.description = scopeInformation[slug as Scope['slug']]?.description ?? null;
		}
		return scope;
	}

	function createMinimalScope(slug: string): Scope {
		const scope = new Scope();
		scope.slug = slug as Scope['slug'];
		return scope;
	}

	function createAllScopes(): Scope[] {
		return ALL_SCOPES.map((slug) => createScope(slug));
	}

	function createObsoleteScope(slug: string): Scope {
		const scope = new Scope();
		// @ts-expect-error - intentionally creating obsolete scope for testing deletion
		scope.slug = slug;
		scope.displayName = slug;
		return scope;
	}

	function createRole(
		slug: string,
		options?: Partial<
			Pick<Role, 'displayName' | 'description' | 'roleType' | 'systemRole' | 'scopes'>
		>,
	): Role {
		const role = new Role();
		role.slug = slug;
		role.displayName = options?.displayName ?? slug;
		role.description = options?.description ?? null;
		role.roleType = options?.roleType ?? 'global';
		role.systemRole = options?.systemRole ?? true;
		role.scopes = options?.scopes ?? [];
		return role;
	}

	function setupDefaultMocks(allScopes: Scope[]): void {
		scopeRepository.find.mockResolvedValue(allScopes);
		roleRepository.find.mockResolvedValue([]);
		roleRepository.create.mockImplementation((data) => data as Role);
		roleRepository.save.mockImplementation(async (entities) => entities as never);
	}

	beforeEach(() => {
		vi.restoreAllMocks();
		vi.clearAllMocks();
		// Re-setup the EntityManager mocks after restoreAllMocks
		mockEntityManager.getRepository.mockImplementation((entity) => {
			if (entity === Scope) return scopeRepository as never;
			if (entity === Role) return roleRepository as never;
			throw new Error(`Unexpected entity: ${String(entity)}`);
		});
		// Default: no settings rows (backward compat: undefined values => grant scopes)
		mockEntityManager.findBy.mockResolvedValue([]);
		mockEntityManager.findOneBy.mockResolvedValue(null);
		globalConfig.canvasOnly.enabled = false;
		globalConfig.canvasOnly.personalSpaceScopeDenyList = [];
		dbLockService.withLock.mockImplementation(
			async (_lockId: DbLock, fn: (tx: EntityManager) => Promise<unknown>) =>
				await fn(mockEntityManager),
		);
	});

	describe('init - syncScopes', () => {
		test('should create new scopes that do not exist in database', async () => {
			scopeRepository.find.mockResolvedValue([]);
			scopeRepository.save.mockImplementation(async (entities) => entities as never);
			roleRepository.find.mockResolvedValue([]);

			await authRolesService.init();

			expect(scopeRepository.save).toHaveBeenCalled();
			const savedScopes = scopeRepository.save.mock.calls[0][0] as Scope[];
			expect(savedScopes).toHaveLength(ALL_SCOPES.length);

			const savedScopeSlugs = savedScopes.map((s) => s.slug);
			ALL_SCOPES.forEach((scopeSlug) => {
				expect(savedScopeSlugs).toContain(scopeSlug);
			});
		});

		test('should update existing scopes when displayName or description changes', async () => {
			const testScopeSlug = ALL_SCOPES[0];
			const outdatedScope = createScope(testScopeSlug, {
				displayName: 'Outdated Display Name',
				description: 'Outdated Description',
			});

			scopeRepository.find.mockResolvedValueOnce([outdatedScope]);
			scopeRepository.save.mockImplementation(async (entities) => entities as never);
			scopeRepository.find.mockResolvedValueOnce([outdatedScope]);
			roleRepository.find.mockResolvedValue([]);

			await authRolesService.init();

			expect(scopeRepository.save).toHaveBeenCalled();
			const savedScopes = scopeRepository.save.mock.calls[0][0] as Scope[];
			const updatedScope = savedScopes.find((s) => s.slug === testScopeSlug);

			expect(updatedScope).toBeDefined();
			expect(updatedScope?.displayName).toBe(
				scopeInformation[testScopeSlug]?.displayName ?? testScopeSlug,
			);
			expect(updatedScope?.description).toBe(scopeInformation[testScopeSlug]?.description ?? null);
		});

		test('should not update scopes when displayName and description are already correct', async () => {
			const allCorrectScopes = createAllScopes();

			scopeRepository.find.mockResolvedValueOnce(allCorrectScopes);
			scopeRepository.find.mockResolvedValueOnce(allCorrectScopes);
			roleRepository.find.mockResolvedValue([]);

			await authRolesService.init();

			const scopeSaveCalls = scopeRepository.save.mock.calls.filter((call) => {
				const arg = call[0];
				return Array.isArray(arg) && arg.length > 0 && arg[0] instanceof Scope;
			});
			expect(scopeSaveCalls).toHaveLength(0);
		});

		test('should delete obsolete scopes that are no longer in ALL_SCOPES', async () => {
			const obsoleteScope = createObsoleteScope('obsolete:scope');
			obsoleteScope.description = 'This scope should be deleted';

			scopeRepository.find.mockResolvedValueOnce([obsoleteScope]);
			scopeRepository.remove.mockImplementation(async (entities) => entities as never);
			roleRepository.find.mockResolvedValueOnce([]);
			scopeRepository.find.mockResolvedValueOnce([]);
			roleRepository.find.mockResolvedValueOnce([]);

			await authRolesService.init();

			expect(scopeRepository.remove).toHaveBeenCalledWith([obsoleteScope]);
			const removedScopes = scopeRepository.remove.mock.calls[0][0];
			expect(removedScopes).toHaveLength(1);
			expect((removedScopes as unknown as Scope[])[0].slug).toBe('obsolete:scope');
			expect(ALL_SCOPES).not.toContain('obsolete:scope');
		});

		test('should remove obsolete scopes from roles before deleting them', async () => {
			const obsoleteScope = createObsoleteScope('obsolete:scope');
			const validScope = createScope(ALL_SCOPES[0]);

			const roleWithObsoleteScope = createRole('test:role', {
				scopes: [obsoleteScope, validScope],
			});

			scopeRepository.find.mockResolvedValueOnce([obsoleteScope, validScope]);
			roleRepository.find.mockResolvedValueOnce([roleWithObsoleteScope]); // find affected role slugs
			roleRepository.find.mockResolvedValueOnce([roleWithObsoleteScope]); // reload roles with full scopes
			roleRepository.save.mockImplementation(async (entities) => entities as never);
			scopeRepository.remove.mockImplementation(async (entities) => entities as never);
			scopeRepository.find.mockResolvedValueOnce([validScope]);
			roleRepository.find.mockResolvedValueOnce([]);

			await authRolesService.init();

			expect(roleRepository.save).toHaveBeenCalled();
			const savedRoles = roleRepository.save.mock.calls[0][0] as Role[];
			const updatedRole = savedRoles.find((r) => r.slug === roleWithObsoleteScope.slug);

			expect(updatedRole?.scopes).toHaveLength(1);
			expect(updatedRole?.scopes[0].slug).toBe(validScope.slug);
			expect(updatedRole?.scopes.map((s) => s.slug)).not.toContain('obsolete:scope');
			expect(scopeRepository.remove).toHaveBeenCalledWith([obsoleteScope]);
		});

		test('should handle multiple obsolete scopes across multiple roles', async () => {
			const obsoleteScope1 = createObsoleteScope('obsolete:scope1');
			const obsoleteScope2 = createObsoleteScope('obsolete:scope2');
			const validScope = createScope(ALL_SCOPES[0]);

			const role1 = createRole('test:role1', { scopes: [obsoleteScope1, validScope] });
			const role2 = createRole('test:role2', { scopes: [obsoleteScope2, validScope] });
			const role3 = createRole('test:role3', {
				scopes: [obsoleteScope1, obsoleteScope2, validScope],
			});

			scopeRepository.find.mockResolvedValueOnce([obsoleteScope1, obsoleteScope2, validScope]);
			roleRepository.find.mockResolvedValueOnce([role1, role2, role3]); // find affected role slugs
			roleRepository.find.mockResolvedValueOnce([role1, role2, role3]); // reload roles with full scopes
			roleRepository.save.mockImplementation(async (entities) => entities as never);
			scopeRepository.remove.mockImplementation(async (entities) => entities as never);
			scopeRepository.find.mockResolvedValueOnce([validScope]);
			roleRepository.find.mockResolvedValueOnce([]);

			await authRolesService.init();

			expect(roleRepository.save).toHaveBeenCalled();
			const savedRoles = roleRepository.save.mock.calls[0][0] as Role[];
			expect(savedRoles).toHaveLength(3);

			savedRoles.forEach((role) => {
				expect(role.scopes).toHaveLength(1);
				expect(role.scopes[0].slug).toBe(validScope.slug);
				expect(role.scopes.map((s) => s.slug)).not.toContain('obsolete:scope1');
				expect(role.scopes.map((s) => s.slug)).not.toContain('obsolete:scope2');
			});

			expect(scopeRepository.remove).toHaveBeenCalledWith([obsoleteScope1, obsoleteScope2]);
			const removedScopes = scopeRepository.remove.mock.calls[0][0];
			expect(removedScopes).toHaveLength(2);
			expect((removedScopes as unknown as Scope[]).map((s) => s.slug)).toContain('obsolete:scope1');
			expect((removedScopes as unknown as Scope[]).map((s) => s.slug)).toContain('obsolete:scope2');
		});

		test('should not delete valid scopes that are in ALL_SCOPES', async () => {
			const validScopes = ALL_SCOPES.slice(0, 5).map((slug) => createScope(slug));

			scopeRepository.find.mockResolvedValue(validScopes);
			roleRepository.find.mockResolvedValue([]);

			await authRolesService.init();

			expect(scopeRepository.remove).not.toHaveBeenCalled();
			validScopes.forEach((scope) => {
				expect(ALL_SCOPES).toContain(scope.slug);
			});
		});

		test('should only delete obsolete scopes and keep valid ones', async () => {
			const validScope1 = createScope(ALL_SCOPES[0]);
			const validScope2 = createScope(ALL_SCOPES[1]);
			const obsoleteScope1 = createObsoleteScope('obsolete:one');
			const obsoleteScope2 = createObsoleteScope('obsolete:two');

			const mixedScopes = [validScope1, obsoleteScope1, validScope2, obsoleteScope2];

			scopeRepository.find.mockResolvedValueOnce(mixedScopes);
			scopeRepository.remove.mockImplementation(async (entities) => entities as never);
			roleRepository.find.mockResolvedValueOnce([]);
			scopeRepository.find.mockResolvedValueOnce([validScope1, validScope2]);
			roleRepository.find.mockResolvedValueOnce([]);

			await authRolesService.init();

			expect(scopeRepository.remove).toHaveBeenCalled();
			const removedScopes = scopeRepository.remove.mock.calls[0][0];

			expect(removedScopes).toHaveLength(2);
			const removedSlugs = (removedScopes as unknown as Scope[]).map((s) => s.slug);
			expect(removedSlugs).toContain('obsolete:one');
			expect(removedSlugs).toContain('obsolete:two');
			expect(removedSlugs).not.toContain(validScope1.slug);
			expect(removedSlugs).not.toContain(validScope2.slug);
		});
	});

	describe('init - syncRoles', () => {
		test('should create new system roles that do not exist in database', async () => {
			const allScopes = createAllScopes();
			setupDefaultMocks(allScopes);
			// syncScopes and syncRoles each call roleRepository.find() once
			roleRepository.find.mockResolvedValue([]);

			await authRolesService.init();

			const expectedRoleCount = Object.values(ALL_ROLES).flat().length;
			expect(roleRepository.create).toHaveBeenCalledTimes(expectedRoleCount);
			expect(roleRepository.save).toHaveBeenCalled();
		});

		test('should update existing roles when displayName or description changes', async () => {
			const firstRoleDefinition = ALL_ROLES.global[0];
			const outdatedRole = createRole(firstRoleDefinition.slug, {
				displayName: 'Outdated Display Name',
				description: 'Outdated Description',
				roleType: 'global',
			});

			const allScopes = createAllScopes();
			scopeRepository.find.mockResolvedValue(allScopes);
			// syncScopes and syncRoles each call roleRepository.find() once
			roleRepository.find.mockResolvedValue([outdatedRole]);
			roleRepository.save.mockImplementation(async (entities) => entities as never);

			await authRolesService.init();

			expect(roleRepository.save).toHaveBeenCalled();
			const savedRoles = roleRepository.save.mock.calls[0][0] as Role[];
			const updatedRole = savedRoles.find((r) => r.slug === firstRoleDefinition.slug);

			expect(updatedRole?.displayName).toBe(firstRoleDefinition.displayName);
			expect(updatedRole?.description).toBe(firstRoleDefinition.description ?? null);
		});

		test('should update role scopes when they differ from definition', async () => {
			const roleDefinition = ALL_ROLES.global[0];
			const existingRole = createRole(roleDefinition.slug, {
				displayName: roleDefinition.displayName,
				description: roleDefinition.description ?? null,
				roleType: 'global',
				scopes: [],
			});

			const allScopes = createAllScopes();
			scopeRepository.find.mockResolvedValue(allScopes);
			// syncScopes and syncRoles each call roleRepository.find() once
			roleRepository.find.mockResolvedValue([existingRole]);
			roleRepository.save.mockImplementation(async (entities) => entities as never);

			await authRolesService.init();

			expect(roleRepository.save).toHaveBeenCalled();
			const savedRoles = roleRepository.save.mock.calls[0][0] as Role[];
			const updatedRole = savedRoles.find((r) => r.slug === roleDefinition.slug);

			expect(updatedRole?.scopes.length).toBeGreaterThan(0);
			const scopeSlugs = updatedRole?.scopes.map((s) => s.slug) ?? [];
			roleDefinition.scopes.forEach((expectedScope) => {
				expect(scopeSlugs).toContain(expectedScope);
			});
		});

		test('should remove scopes from roles when they should not have them', async () => {
			const roleDefinition = ALL_ROLES.global[0];
			const extraScope = createObsoleteScope('extra:scope:not:in:definition');

			const existingRole = createRole(roleDefinition.slug, {
				displayName: roleDefinition.displayName,
				roleType: 'global',
				scopes: [extraScope],
			});

			const allScopes = createAllScopes();
			allScopes.push(extraScope);

			scopeRepository.find.mockResolvedValue(allScopes);
			roleRepository.find.mockResolvedValue([existingRole]);
			roleRepository.save.mockImplementation(async (entities) => entities as never);

			await authRolesService.init();

			expect(roleRepository.save).toHaveBeenCalled();
			const savedRoles = roleRepository.save.mock.calls[0][0] as Role[];
			const updatedRole = savedRoles.find((r) => r.slug === roleDefinition.slug);

			const scopeSlugs = updatedRole?.scopes.map((s) => s.slug) ?? [];
			expect(scopeSlugs).not.toContain(extraScope.slug);
		});

		test('should handle roles across different role types', async () => {
			const allScopes = createAllScopes();
			setupDefaultMocks(allScopes);
			// syncScopes and syncRoles each call roleRepository.find() once
			roleRepository.find.mockResolvedValue([]);

			await authRolesService.init();

			const roleNamespaces = Object.keys(ALL_ROLES);
			expect(roleRepository.save).toHaveBeenCalledTimes(roleNamespaces.length);

			roleRepository.create.mock.calls.forEach((call) => {
				const roleData = call[0] as Role;
				expect(roleData.roleType).toBeDefined();
				expect(roleNamespaces).toContain(roleData.roleType);
			});
		});

		test('should not update roles when they are already correct', async () => {
			// When personal space publishing/sharing are enabled (null = default = enabled),
			// project:personalOwner needs workflow:publish, workflow:unpublish (in base PERSONAL_PROJECT_OWNER_SCOPES),
			// and workflow:share, credential:share, credential:move
			const correctRoles = Object.entries(ALL_ROLES).flatMap(([namespace, roles]) =>
				roles.map((roleDef) => {
					const scopes = roleDef.scopes.map((scopeSlug) => createMinimalScope(scopeSlug));
					if (roleDef.slug === PROJECT_OWNER_ROLE_SLUG) {
						scopes.push(createMinimalScope('workflow:publish'));
						scopes.push(createMinimalScope('agent:publish'));
						scopes.push(createMinimalScope('mcpServer:publish'));
						scopes.push(createMinimalScope('workflow:share'));
						scopes.push(createMinimalScope('credential:share'));
						scopes.push(createMinimalScope('credential:move'));
					}
					return createRole(roleDef.slug, {
						displayName: roleDef.displayName,
						description: roleDef.description ?? null,
						roleType: namespace as Role['roleType'],
						scopes,
					});
				}),
			);

			const allScopes = createAllScopes();
			scopeRepository.find.mockResolvedValue(allScopes);
			// syncScopes calls roleRepository.find({ relations: ['scopes'], ... }); syncRoles calls it with select/where.
			// Return [] for the obsolete-scopes lookup so syncScopes does not save; return correctRoles for syncRoles.
			roleRepository.find.mockImplementation(async (opts?: FindManyOptions<Role>) =>
				(opts?.relations as string[] | undefined)?.includes('scopes') ? [] : correctRoles,
			);
			roleRepository.save.mockImplementation(async (entities) => entities as never);

			await authRolesService.init();

			expect(roleRepository.save).not.toHaveBeenCalled();
		});

		test('should log when updating roles', async () => {
			const allScopes = createAllScopes();
			setupDefaultMocks(allScopes);
			// syncScopes and syncRoles each call roleRepository.find() once
			roleRepository.find.mockResolvedValue([]);

			await authRolesService.init();

			Object.keys(ALL_ROLES).forEach((roleNamespace) => {
				expect(logger.debug).toHaveBeenCalledWith(
					expect.stringContaining(`${roleNamespace} roles`),
				);
			});
		});

		describe('canvas-only user languages', () => {
			/** The scope slugs the sync gives a global role on a fresh instance. */
			async function syncedGlobalRoleScopes(slug: string): Promise<string[]> {
				setupDefaultMocks(createAllScopes());
				await authRolesService.init();

				const call = roleRepository.create.mock.calls.find((c) => (c[0] as Role).slug === slug);
				expect(call).toBeDefined();
				return (call?.[0] as Role).scopes.map((s: Scope) => s.slug);
			}

			test.each([GLOBAL_OWNER_ROLE_SLUG, GLOBAL_ADMIN_ROLE_SLUG])(
				'should give %s the user:changeLocale scope when canvas-only mode is on',
				async (slug) => {
					globalConfig.canvasOnly.enabled = true;

					expect(await syncedGlobalRoleScopes(slug)).toContain('user:changeLocale');
				},
			);

			test.each([GLOBAL_OWNER_ROLE_SLUG, GLOBAL_ADMIN_ROLE_SLUG])(
				'should not give %s the user:changeLocale scope when canvas-only mode is off',
				async (slug) => {
					expect(await syncedGlobalRoleScopes(slug)).not.toContain('user:changeLocale');
				},
			);

			test('should not give the member role the user:changeLocale scope', async () => {
				globalConfig.canvasOnly.enabled = true;

				expect(await syncedGlobalRoleScopes(GLOBAL_MEMBER_ROLE_SLUG)).not.toContain(
					'user:changeLocale',
				);
			});
		});

		describe('personal space settings', () => {
			beforeEach(() => {
				roleRepository.create.mockClear();
				roleRepository.save.mockClear();
			});

			function mockPersonalSpaceSettings(
				publishing: boolean | null,
				sharing: boolean | null,
			): void {
				const rows: Array<{ key: string; value: string; loadOnStartup: boolean }> = [];
				if (publishing !== null) {
					rows.push({
						key: PERSONAL_SPACE_PUBLISHING_SETTING.key,
						value: publishing ? 'true' : 'false',
						loadOnStartup: true,
					});
				}
				if (sharing !== null) {
					rows.push({
						key: PERSONAL_SPACE_SHARING_SETTING.key,
						value: sharing ? 'true' : 'false',
						loadOnStartup: true,
					});
				}
				mockEntityManager.findBy.mockResolvedValue(rows);
			}

			describe('personal space publishing', () => {
				test('should add workflow:publish to personalOwner role when setting is null (backward compatibility)', async () => {
					const allScopes = createAllScopes();
					setupDefaultMocks(allScopes);
					// findBy default [] in beforeEach => both values undefined => backward compat => grant scopes
					await authRolesService.init();

					const personalOwnerCall = roleRepository.create.mock.calls.find(
						(call) => (call[0] as Role).slug === PROJECT_OWNER_ROLE_SLUG,
					);

					expect(personalOwnerCall).toBeDefined();
					const personalOwnerRole = personalOwnerCall?.[0] as Role;
					const scopeSlugs = personalOwnerRole.scopes.map((s: Scope) => s.slug);
					expect(scopeSlugs).toContain('workflow:publish');
				});

				test('should add workflow:publish to personalOwner role when setting is true', async () => {
					const allScopes = createAllScopes();
					setupDefaultMocks(allScopes);
					mockPersonalSpaceSettings(true, null);

					await authRolesService.init();

					const personalOwnerCall = roleRepository.create.mock.calls.find(
						(call) => (call[0] as Role).slug === PROJECT_OWNER_ROLE_SLUG,
					);

					expect(personalOwnerCall).toBeDefined();
					const personalOwnerRole = personalOwnerCall?.[0] as Role;
					const scopeSlugs = personalOwnerRole.scopes.map((s: Scope) => s.slug);
					expect(scopeSlugs).toContain('workflow:publish');
				});

				test('should NOT add workflow:publish to personalOwner role when setting is false', async () => {
					const allScopes = createAllScopes();
					setupDefaultMocks(allScopes);
					mockPersonalSpaceSettings(false, null);

					await authRolesService.init();

					const personalOwnerCall = roleRepository.create.mock.calls.find(
						(call) => (call[0] as Role).slug === PROJECT_OWNER_ROLE_SLUG,
					);

					expect(personalOwnerCall).toBeDefined();
					const personalOwnerRole = personalOwnerCall?.[0] as Role;
					const scopeSlugs = personalOwnerRole.scopes.map((s: Scope) => s.slug);
					expect(scopeSlugs).not.toContain('workflow:publish');
				});

				test('should update existing personalOwner role to add workflow:publish when setting is true', async () => {
					const allScopes = createAllScopes();
					const personalOwnerRoleDef = ALL_ROLES.project.find(
						(r) => r.slug === PROJECT_OWNER_ROLE_SLUG,
					)!;
					const existingRole = createRole(PROJECT_OWNER_ROLE_SLUG, {
						displayName: personalOwnerRoleDef.displayName,
						description: personalOwnerRoleDef.description ?? null,
						roleType: 'project',
						scopes: [],
					});

					scopeRepository.find.mockResolvedValue(allScopes);
					roleRepository.find.mockResolvedValue([existingRole]);
					roleRepository.save.mockImplementation(async (entities) => entities as never);
					mockPersonalSpaceSettings(true, null);

					await authRolesService.init();

					expect(roleRepository.save).toHaveBeenCalled();
					const projectRoleSaveCall = roleRepository.save.mock.calls.find((call) => {
						const roles = call[0] as Role[];
						return Array.isArray(roles) && roles.some((r) => r?.roleType === 'project');
					});

					expect(projectRoleSaveCall).toBeDefined();
					const savedRoles = projectRoleSaveCall?.[0] as Role[];
					const updatedRole = savedRoles.find((r) => r?.slug === PROJECT_OWNER_ROLE_SLUG);

					expect(updatedRole).toBeDefined();
					const scopeSlugs = updatedRole?.scopes.map((s) => s.slug) ?? [];
					expect(scopeSlugs).toContain('workflow:publish');
				});

				test('should update existing personalOwner role to remove workflow:publish when setting is false', async () => {
					const allScopes = createAllScopes();
					const personalOwnerRoleDef = ALL_ROLES.project.find(
						(r) => r.slug === PROJECT_OWNER_ROLE_SLUG,
					)!;
					const publishScope = allScopes.find((s) => s.slug === 'workflow:publish')!;
					const existingRole = createRole(PROJECT_OWNER_ROLE_SLUG, {
						displayName: personalOwnerRoleDef.displayName,
						description: personalOwnerRoleDef.description ?? null,
						roleType: 'project',
						scopes: [publishScope],
					});

					scopeRepository.find.mockResolvedValue(allScopes);
					roleRepository.find.mockResolvedValue([existingRole]);
					roleRepository.save.mockImplementation(async (entities) => entities as never);
					mockPersonalSpaceSettings(false, null);

					await authRolesService.init();

					expect(roleRepository.save).toHaveBeenCalled();
					const projectRoleSaveCall = roleRepository.save.mock.calls.find((call) => {
						const roles = call[0] as Role[];
						return Array.isArray(roles) && roles.some((r) => r?.roleType === 'project');
					});

					expect(projectRoleSaveCall).toBeDefined();
					const savedRoles = projectRoleSaveCall?.[0] as Role[];
					const updatedRole = savedRoles.find((r) => r?.slug === PROJECT_OWNER_ROLE_SLUG);

					expect(updatedRole).toBeDefined();
					const scopeSlugs = updatedRole?.scopes.map((s) => s.slug) ?? [];
					expect(scopeSlugs).not.toContain('workflow:publish');
				});
			});

			describe('canvas-only personal space role', () => {
				const DENIABLE_SCOPES = [...CANVAS_ONLY_PERSONAL_SPACE_DENIABLE_SCOPES];

				/** The scope slugs the sync gives the personal owner role on a fresh instance. */
				async function syncedPersonalOwnerScopes(): Promise<string[]> {
					setupDefaultMocks(createAllScopes());
					await authRolesService.init();

					const personalOwnerCall = roleRepository.create.mock.calls.find(
						(call) => (call[0] as Role).slug === PROJECT_OWNER_ROLE_SLUG,
					);
					expect(personalOwnerCall).toBeDefined();
					return (personalOwnerCall?.[0] as Role).scopes.map((s: Scope) => s.slug);
				}

				test('should give the personalOwner role every deniable scope when the deny list is empty', async () => {
					globalConfig.canvasOnly.enabled = true;
					globalConfig.canvasOnly.personalSpaceScopeDenyList = [];

					const scopeSlugs = await syncedPersonalOwnerScopes();

					expect(scopeSlugs).toEqual(expect.arrayContaining(DENIABLE_SCOPES));
				});

				test('should remove the denied scopes when canvas-only mode is on', async () => {
					globalConfig.canvasOnly.enabled = true;
					globalConfig.canvasOnly.personalSpaceScopeDenyList = ['credential:create'];

					const scopeSlugs = await syncedPersonalOwnerScopes();

					expect(scopeSlugs).not.toContain('credential:create');
					expect(scopeSlugs).toContain('dataTable:create');
					expect(scopeSlugs).toContain('agent:create');
					expect(scopeSlugs).toContain('workflow:create');
				});

				test('should remove every deniable scope when all are denied', async () => {
					globalConfig.canvasOnly.enabled = true;
					globalConfig.canvasOnly.personalSpaceScopeDenyList = DENIABLE_SCOPES;

					const scopeSlugs = await syncedPersonalOwnerScopes();

					for (const scope of DENIABLE_SCOPES) {
						expect(scopeSlugs).not.toContain(scope);
					}
					expect(scopeSlugs).toContain('workflow:create');
				});

				test('should ignore the deny list when canvas-only mode is off', async () => {
					globalConfig.canvasOnly.enabled = false;
					globalConfig.canvasOnly.personalSpaceScopeDenyList = ['credential:create'];

					const scopeSlugs = await syncedPersonalOwnerScopes();

					expect(scopeSlugs).toContain('credential:create');
				});

				test('should update an existing personalOwner role to remove the denied scopes', async () => {
					globalConfig.canvasOnly.enabled = true;
					globalConfig.canvasOnly.personalSpaceScopeDenyList = ['credential:create'];
					const allScopes = createAllScopes();
					const personalOwnerRoleDef = ALL_ROLES.project.find(
						(r) => r.slug === PROJECT_OWNER_ROLE_SLUG,
					)!;
					const existingRole = createRole(PROJECT_OWNER_ROLE_SLUG, {
						displayName: personalOwnerRoleDef.displayName,
						description: personalOwnerRoleDef.description ?? null,
						roleType: 'project',
						scopes: allScopes.filter((s) => personalOwnerRoleDef.scopes.includes(s.slug)),
					});
					scopeRepository.find.mockResolvedValue(allScopes);
					roleRepository.find.mockResolvedValue([existingRole]);
					roleRepository.save.mockImplementation(async (entities) => entities as never);

					await authRolesService.init();

					const projectRoleSaveCall = roleRepository.save.mock.calls.find((call) => {
						const roles = call[0] as Role[];
						return Array.isArray(roles) && roles.some((r) => r?.roleType === 'project');
					});
					expect(projectRoleSaveCall).toBeDefined();
					const savedRoles = projectRoleSaveCall?.[0] as Role[];
					const updatedRole = savedRoles.find((r) => r?.slug === PROJECT_OWNER_ROLE_SLUG);
					const scopeSlugs = updatedRole?.scopes.map((s) => s.slug) ?? [];
					expect(scopeSlugs).not.toContain('credential:create');
					expect(scopeSlugs).toContain('dataTable:create');
				});
			});

			describe('personal space sharing', () => {
				test('should add sharing scopes to personalOwner role when setting is null (backward compatibility)', async () => {
					const allScopes = createAllScopes();
					setupDefaultMocks(allScopes);
					// findBy default [] in beforeEach => both values undefined => backward compat => grant scopes
					await authRolesService.init();

					const personalOwnerCall = roleRepository.create.mock.calls.find(
						(call) => (call[0] as Role).slug === PROJECT_OWNER_ROLE_SLUG,
					);
					expect(personalOwnerCall).toBeDefined();
					const scopeSlugs = (personalOwnerCall?.[0] as Role).scopes.map((s: Scope) => s.slug);
					for (const scope of SHARING_SCOPES) {
						expect(scopeSlugs).toContain(scope);
					}
				});

				test('should add sharing scopes to personalOwner role when setting is true', async () => {
					const allScopes = createAllScopes();
					setupDefaultMocks(allScopes);
					mockPersonalSpaceSettings(false, true);

					await authRolesService.init();

					const personalOwnerCall = roleRepository.create.mock.calls.find(
						(call) => (call[0] as Role).slug === PROJECT_OWNER_ROLE_SLUG,
					);
					expect(personalOwnerCall).toBeDefined();
					const scopeSlugs = (personalOwnerCall?.[0] as Role).scopes.map((s: Scope) => s.slug);
					for (const scope of SHARING_SCOPES) {
						expect(scopeSlugs).toContain(scope);
					}
					expect(scopeSlugs).not.toContain('workflow:publish');
				});

				test('should NOT add sharing scopes to personalOwner role when setting is false', async () => {
					const allScopes = createAllScopes();
					setupDefaultMocks(allScopes);
					mockPersonalSpaceSettings(false, false);

					await authRolesService.init();

					const personalOwnerCall = roleRepository.create.mock.calls.find(
						(call) => (call[0] as Role).slug === PROJECT_OWNER_ROLE_SLUG,
					);
					expect(personalOwnerCall).toBeDefined();
					const scopeSlugs = (personalOwnerCall?.[0] as Role).scopes.map((s: Scope) => s.slug);
					for (const scope of SHARING_SCOPES) {
						expect(scopeSlugs).not.toContain(scope);
					}
				});

				test('should update existing personalOwner role to add sharing scopes when setting is true', async () => {
					const allScopes = createAllScopes();
					const personalOwnerRoleDef = ALL_ROLES.project.find(
						(r) => r.slug === PROJECT_OWNER_ROLE_SLUG,
					)!;
					const existingRole = createRole(PROJECT_OWNER_ROLE_SLUG, {
						displayName: personalOwnerRoleDef.displayName,
						description: personalOwnerRoleDef.description ?? null,
						roleType: 'project',
						scopes: [],
					});

					scopeRepository.find.mockResolvedValue(allScopes);
					roleRepository.find.mockResolvedValue([existingRole]);
					roleRepository.save.mockImplementation(async (entities) => entities as never);
					mockPersonalSpaceSettings(false, true);

					await authRolesService.init();

					expect(roleRepository.save).toHaveBeenCalled();
					const projectRoleSaveCall = roleRepository.save.mock.calls.find((call) => {
						const roles = call[0] as Role[];
						return Array.isArray(roles) && roles.some((r) => r?.roleType === 'project');
					});
					const savedRoles = projectRoleSaveCall?.[0] as Role[];
					const updatedRole = savedRoles.find((r) => r?.slug === PROJECT_OWNER_ROLE_SLUG);
					expect(updatedRole).toBeDefined();
					const scopeSlugs = updatedRole?.scopes.map((s) => s.slug) ?? [];
					for (const scope of SHARING_SCOPES) {
						expect(scopeSlugs).toContain(scope);
					}
				});

				test('should update existing personalOwner role to remove sharing scopes when setting is false', async () => {
					const allScopes = createAllScopes();
					const personalOwnerRoleDef = ALL_ROLES.project.find(
						(r) => r.slug === PROJECT_OWNER_ROLE_SLUG,
					)!;
					const sharingScopeEntities = SHARING_SCOPES.map(
						(slug) => allScopes.find((s) => s.slug === slug)!,
					).filter(Boolean);
					const existingRole = createRole(PROJECT_OWNER_ROLE_SLUG, {
						displayName: personalOwnerRoleDef.displayName,
						description: personalOwnerRoleDef.description ?? null,
						roleType: 'project',
						scopes: sharingScopeEntities,
					});

					scopeRepository.find.mockResolvedValue(allScopes);
					roleRepository.find.mockResolvedValue([existingRole]);
					roleRepository.save.mockImplementation(async (entities) => entities as never);
					mockPersonalSpaceSettings(false, false);

					await authRolesService.init();

					expect(roleRepository.save).toHaveBeenCalled();
					const projectRoleSaveCall = roleRepository.save.mock.calls.find((call) => {
						const roles = call[0] as Role[];
						return Array.isArray(roles) && roles.some((r) => r?.roleType === 'project');
					});
					const savedRoles = projectRoleSaveCall?.[0] as Role[];
					const updatedRole = savedRoles.find((r) => r?.slug === PROJECT_OWNER_ROLE_SLUG);
					expect(updatedRole).toBeDefined();
					const scopeSlugs = updatedRole?.scopes.map((s) => s.slug) ?? [];
					for (const scope of SHARING_SCOPES) {
						expect(scopeSlugs).not.toContain(scope);
					}
				});
			});

			describe('external secrets system roles', () => {
				const ADMIN_EXTERNAL_SECRETS_SCOPES = [
					'externalSecretsProvider:create',
					'externalSecretsProvider:read',
					'externalSecretsProvider:update',
					'externalSecretsProvider:delete',
					'externalSecretsProvider:list',
					'externalSecretsProvider:sync',
					'externalSecret:list',
				];
				const EDITOR_EXTERNAL_SECRETS_SCOPES = [
					'externalSecretsProvider:read',
					'externalSecretsProvider:list',
					'externalSecret:list',
				];

				test('should always add external secrets scopes to admin role', async () => {
					const allScopes = createAllScopes();
					setupDefaultMocks(allScopes);
					mockPersonalSpaceSettings(false, false);

					await authRolesService.init();

					const adminCall = roleRepository.create.mock.calls.find(
						(call) => (call[0] as Role).slug === PROJECT_ADMIN_ROLE_SLUG,
					);
					expect(adminCall).toBeDefined();
					const scopeSlugs = (adminCall?.[0] as Role).scopes.map((s: Scope) => s.slug);
					for (const scope of ADMIN_EXTERNAL_SECRETS_SCOPES) {
						expect(scopeSlugs).toContain(scope);
					}
				});

				test('should always add external secrets scopes to editor role', async () => {
					const allScopes = createAllScopes();
					setupDefaultMocks(allScopes);
					mockPersonalSpaceSettings(false, false);

					await authRolesService.init();

					const editorCall = roleRepository.create.mock.calls.find(
						(call) => (call[0] as Role).slug === PROJECT_EDITOR_ROLE_SLUG,
					);
					expect(editorCall).toBeDefined();
					const scopeSlugs = (editorCall?.[0] as Role).scopes.map((s: Scope) => s.slug);
					for (const scope of EDITOR_EXTERNAL_SECRETS_SCOPES) {
						expect(scopeSlugs).toContain(scope);
					}
				});

				test('should not add external secrets scopes to the personal owner role', async () => {
					const allScopes = createAllScopes();
					setupDefaultMocks(allScopes);
					mockPersonalSpaceSettings(false, false);

					await authRolesService.init();

					const personalOwnerCall = roleRepository.create.mock.calls.find(
						(call) => (call[0] as Role).slug === PROJECT_OWNER_ROLE_SLUG,
					);
					expect(personalOwnerCall).toBeDefined();
					const scopeSlugs = (personalOwnerCall?.[0] as Role).scopes.map((s: Scope) => s.slug);
					const externalSecretsScopes = [
						...new Set([...ADMIN_EXTERNAL_SECRETS_SCOPES, ...EDITOR_EXTERNAL_SECRETS_SCOPES]),
					];
					for (const scope of externalSecretsScopes) {
						expect(scopeSlugs).not.toContain(scope);
					}
				});
			});

			describe('promotion project access', () => {
				const promotionScopesOf = (slug: string) => {
					const call = roleRepository.create.mock.calls.find((c) => (c[0] as Role).slug === slug);
					expect(call, `no role was created for ${slug}`).toBeDefined();
					return (call?.[0] as Role).scopes
						.map((s: Scope) => s.slug)
						.filter((scope) => scope.startsWith('promotions:'))
						.sort();
				};

				test('should give admin and editor roles promote, apply and readReviews without any setting', async () => {
					setupDefaultMocks(createAllScopes());

					await authRolesService.init();

					for (const slug of [PROJECT_ADMIN_ROLE_SLUG, PROJECT_EDITOR_ROLE_SLUG]) {
						expect(promotionScopesOf(slug)).toEqual([
							'promotions:apply',
							'promotions:promote',
							'promotions:readReviews',
						]);
					}
				});

				test('should add the default promotion scopes to existing admin and editor roles', async () => {
					const allScopes = createAllScopes();
					setupDefaultMocks(allScopes);
					// The stored roles hold their old scopes: the definition without the promotion scopes.
					const existingRoles = [PROJECT_ADMIN_ROLE_SLUG, PROJECT_EDITOR_ROLE_SLUG].map((slug) => {
						const definition = ALL_ROLES.project.find((r) => r.slug === slug)!;
						return createRole(slug, {
							displayName: definition.displayName,
							description: definition.description ?? null,
							roleType: 'project',
							scopes: allScopes.filter(
								(s) => definition.scopes.includes(s.slug) && !s.slug.startsWith('promotions:'),
							),
						});
					});
					roleRepository.find.mockResolvedValue(existingRoles);

					await authRolesService.init();

					const savedRoles = roleRepository.save.mock.calls.flatMap((call) => call[0] as Role[]);
					for (const slug of [PROJECT_ADMIN_ROLE_SLUG, PROJECT_EDITOR_ROLE_SLUG]) {
						const saved = savedRoles.find((r) => r?.slug === slug);
						expect(saved, `role ${slug} was not saved`).toBeDefined();
						expect(
							saved?.scopes.map((s: Scope) => s.slug).filter((s) => s.startsWith('promotions:')),
						).toEqual(
							expect.arrayContaining([
								'promotions:apply',
								'promotions:promote',
								'promotions:readReviews',
							]),
						);
					}
				});

				test('should ignore the rows of the removed promote and apply settings', async () => {
					setupDefaultMocks(createAllScopes());
					mockEntityManager.findBy.mockResolvedValue([
						{
							key: 'promotions.whoCanPromote',
							value: 'projectAdminsAndEditors',
							loadOnStartup: true,
						},
						{
							key: 'promotions.whoCanApply',
							value: 'projectAdminsAndEditors',
							loadOnStartup: true,
						},
					]);

					await authRolesService.init();

					for (const slug of [PROJECT_ADMIN_ROLE_SLUG, PROJECT_EDITOR_ROLE_SLUG]) {
						expect(promotionScopesOf(slug)).toEqual([
							'promotions:apply',
							'promotions:promote',
							'promotions:readReviews',
						]);
					}
				});

				test('should add approveReviews to the roles that the approve setting names', async () => {
					setupDefaultMocks(createAllScopes());
					mockEntityManager.findBy.mockResolvedValue([
						{
							key: PROMOTION_PROJECT_ACCESS_SETTING_KEYS.whoCanApprove,
							value: 'projectAdmins',
							loadOnStartup: true,
						},
					]);

					await authRolesService.init();

					expect(promotionScopesOf(PROJECT_ADMIN_ROLE_SLUG)).toContain('promotions:approveReviews');
					expect(promotionScopesOf(PROJECT_EDITOR_ROLE_SLUG)).not.toContain(
						'promotions:approveReviews',
					);
				});
			});

			describe('personal space publishing and sharing combinations', () => {
				test('publishing disabled, sharing enabled: personalOwner has sharing scopes but NOT workflow:publish', async () => {
					const allScopes = createAllScopes();
					setupDefaultMocks(allScopes);
					mockPersonalSpaceSettings(false, true);

					await authRolesService.init();

					const personalOwnerCall = roleRepository.create.mock.calls.find(
						(call) => (call[0] as Role).slug === PROJECT_OWNER_ROLE_SLUG,
					);
					expect(personalOwnerCall).toBeDefined();
					const scopeSlugs = (personalOwnerCall?.[0] as Role).scopes.map((s: Scope) => s.slug);
					expect(scopeSlugs).not.toContain('workflow:publish');
					for (const scope of SHARING_SCOPES) {
						expect(scopeSlugs).toContain(scope);
					}
				});

				test('publishing enabled, sharing disabled: personalOwner has workflow:publish but NOT sharing scopes', async () => {
					const allScopes = createAllScopes();
					setupDefaultMocks(allScopes);
					mockPersonalSpaceSettings(true, false);

					await authRolesService.init();

					const personalOwnerCall = roleRepository.create.mock.calls.find(
						(call) => (call[0] as Role).slug === PROJECT_OWNER_ROLE_SLUG,
					);
					expect(personalOwnerCall).toBeDefined();
					const scopeSlugs = (personalOwnerCall?.[0] as Role).scopes.map((s: Scope) => s.slug);
					expect(scopeSlugs).toContain('workflow:publish');
					for (const scope of SHARING_SCOPES) {
						expect(scopeSlugs).not.toContain(scope);
					}
				});
			});
		});
	});
});
