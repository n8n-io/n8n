import type {
	RoleAssignmentsResponse,
	RoleMembersResponse,
	RoleProjectMembersResponse,
} from '@n8n/api-types';
import { CreateRoleDto } from '@n8n/api-types';
import { LicenseState, Logger } from '@n8n/backend-common';
import {
	CredentialsEntity,
	SharedCredentials,
	SharedWorkflow,
	User,
	ListQueryDb,
	ScopesField,
	ProjectRelation,
	RoleRepository,
	Role,
	Scope as DBScope,
	ScopeRepository,
	TransactionRunner,
	GLOBAL_ADMIN_ROLE,
	GLOBAL_CHAT_USER_ROLE,
	isUniqueConstraintError,
} from '@n8n/db';
import { Service } from '@n8n/di';
import type { Scope, Role as RoleDTO, RoleNamespace } from '@n8n/permissions';
import {
	combineScopes,
	CUSTOM_ROLE_SCOPE_WHITELIST,
	getAuthPrincipalScopes,
	getRoleScopes,
	isBuiltInRole,
	PROJECT_ADMIN_ROLE_SLUG,
	PROJECT_EDITOR_ROLE_SLUG,
	PROJECT_VIEWER_ROLE_SLUG,
	withMandatoryInstanceScopes,
} from '@n8n/permissions';

import { BadRequestError, NotFoundError, UnexpectedError, UserError } from '@n8n/errors';
import { CredentialConnectionCleanupProxy } from '../credentials/credential-connection-cleanup-proxy.service';
import { RoleCacheService, type RoleLoader } from './role-cache.service';
import { RoleDeletionCheckProxy } from './role-deletion-check-proxy.service';
import { EventService } from '../events/event.service';

declare module '../events/event.service' {
	interface EventMap {
		'custom-role-deleted': { userId: string; roleSlug: string };
		'custom-role-updated': { userId: string; roleSlug: string; scopes: string[] };
	}
}

@Service()
export class RoleService {
	constructor(
		private readonly license: LicenseState,
		private readonly roleRepository: RoleRepository,
		private readonly scopeRepository: ScopeRepository,
		private readonly roleCacheService: RoleCacheService,
		private readonly logger: Logger,
		private readonly roleDeletionCheckProxy: RoleDeletionCheckProxy,
		private readonly eventService: EventService,
		private readonly transactionRunner: TransactionRunner,
		private readonly credentialConnectionCleanupProxy: CredentialConnectionCleanupProxy,
	) {}

	private dbRoleToRoleDTO(role: Role, usedByUsers?: number, usedByProjects?: number): RoleDTO {
		return {
			...role,
			scopes: role.scopes.map((s) => s.slug),
			licensed: this.isRoleLicensed(role.slug),
			usedByUsers,
			usedByProjects,
		};
	}

	async getRoleMembers(slug: string): Promise<RoleMembersResponse> {
		const role = await this.roleRepository.findBySlug(slug);
		if (!role) throw new NotFoundError('Role not found'); // 404
		if (role.roleType !== 'global') throw new BadRequestError('Role is not a global role'); // 400
		const members = await this.roleRepository.findUsersWithGlobalRole(role.slug);
		return { members, total: members.length };
	}

	async getAllRoles(withCount: boolean = false): Promise<RoleDTO[]> {
		const roles = await this.roleRepository.findAll();

		if (!withCount) {
			return roles.map((r) => this.dbRoleToRoleDTO(r));
		}

		const [roleCounts, projectCounts] = await Promise.all([
			this.roleRepository.findAllRoleCounts(),
			this.roleRepository.findAllProjectCounts(),
		]);

		return roles.map((role) => {
			const usedByUsers = roleCounts[role.slug] ?? 0;
			const usedByProjects = projectCounts[role.slug] ?? 0;
			return this.dbRoleToRoleDTO(role, usedByUsers, usedByProjects);
		});
	}

	async getRole(slug: string, withCount: boolean = false): Promise<RoleDTO> {
		const role = await this.roleRepository.findBySlug(slug);
		if (role) {
			let usedByUsers: number | undefined;
			let usedByProjects: number | undefined;
			if (withCount) {
				const [userCount, projectCounts] = await Promise.all([
					this.roleRepository.countUsersWithRole(role),
					this.roleRepository.findAllProjectCounts(),
				]);
				usedByUsers = userCount;
				usedByProjects = projectCounts[role.slug] ?? 0;
			}
			return this.dbRoleToRoleDTO(role, usedByUsers, usedByProjects);
		}
		throw new NotFoundError('Role not found');
	}

	async getRoleAssignments(slug: string): Promise<RoleAssignmentsResponse> {
		const role = await this.roleRepository.findBySlug(slug);
		if (!role) {
			throw new NotFoundError('Role not found');
		}

		const projects = await this.roleRepository.findProjectAssignments(role.slug);
		return {
			projects,
			totalProjects: projects.length,
		};
	}

	async getRoleProjectMembers(
		slug: string,
		projectId: string,
	): Promise<RoleProjectMembersResponse> {
		const role = await this.roleRepository.findBySlug(slug);
		if (!role) {
			throw new NotFoundError('Role not found');
		}

		const members = await this.roleRepository.findAllProjectMembers(projectId, role.slug);
		return { members };
	}

	async removeCustomRole({
		slug,
		reassignRoleSlug,
		userId,
	}: {
		slug: string;
		reassignRoleSlug?: string;
		userId: string;
	}) {
		const role = await this.roleRepository.findBySlug(slug);
		if (!role) {
			throw new NotFoundError('Role not found');
		}
		if (role.systemRole) {
			throw new BadRequestError('Cannot delete system roles');
		}

		// Check if any users is globally or project assigned to the role
		const usersWithRole = await this.roleRepository.countUsersWithRole(role);
		if (usersWithRole > 0 && !reassignRoleSlug) {
			throw new BadRequestError('Cannot delete role assigned to users');
		}

		// Let optional modules (e.g. SSO provisioning) veto deletion of a role
		// they still reference, so it isn't silently orphaned.
		const blockers = await this.roleDeletionCheckProxy.findRoleDeletionBlockers(slug);
		if (blockers.length > 0) {
			throw new BadRequestError(`Cannot delete role: ${blockers.join('; ')}`);
		}

		if (usersWithRole > 0 && reassignRoleSlug) {
			await this.reassignUsersAndRemoveRole(role, reassignRoleSlug);
		} else {
			await this.roleRepository.removeBySlug(slug);
			// Invalidate the role cache after role deletion.
			await this.roleCacheService.invalidateCache();
		}

		const result = this.dbRoleToRoleDTO(role);

		this.eventService.emit('custom-role-deleted', {
			userId,
			roleSlug: result.slug,
		});

		return result;
	}

	private async reassignUsersAndRemoveRole(role: Role, reassignRoleSlug: string) {
		if (reassignRoleSlug === role.slug) {
			throw new BadRequestError('Cannot reassign users to the role being deleted');
		}

		const reassignRole = await this.roleRepository.findBySlug(reassignRoleSlug);
		if (!reassignRole) {
			throw new BadRequestError(`Reassignment role "${reassignRoleSlug}" does not exist`);
		}
		if (reassignRole.roleType !== role.roleType) {
			throw new BadRequestError('Reassignment role must be of the same type as the deleted role');
		}

		let affectedUserIds: string[];
		try {
			affectedUserIds = await this.transactionRunner.run({}, async (ctx) => {
				// Capture affected users before reassignment updates their role slug.
				const userIds = await this.roleRepository.findUserIdsWithRole(role, ctx);
				await this.roleRepository.reassignUsersAndRemove(role, reassignRoleSlug, ctx);

				if (userIds.length > 0) {
					await this.credentialConnectionCleanupProxy.cleanupOrphanedEntriesForUsers(userIds, ctx);
				}

				return userIds;
			});
		} finally {
			// Invalidate the role cache after the transaction finishes.
			// Cleanup inside the transaction can refill the cache with uncommitted changes.
			await this.roleCacheService.invalidateCache();
		}

		if (role.roleType === 'global') {
			await this.roleCacheService.invalidateProjectOwnerCacheForUsers(affectedUserIds);
		}
	}

	private async invalidateProjectOwnerCacheForRole(
		role: Pick<Role, 'slug' | 'roleType'>,
	): Promise<void> {
		if (role.roleType !== 'global') return;

		const affectedUserIds = await this.roleRepository.findUserIdsWithRole(role);
		await this.roleCacheService.invalidateProjectOwnerCacheForUsers(affectedUserIds);
	}

	private async resolveScopes(
		scopeSlugs: string[] | undefined,
		roleType: 'project' | 'global',
	): Promise<DBScope[] | undefined> {
		if (!scopeSlugs) {
			return undefined;
		}

		// Mandatory options are baseline behaviour for every instance role, so the write
		// path adds them even when the caller leaves them out. The editor does the same
		// on the form, so a role saved through either surface holds the same scopes.
		// Both branches dedup, because `findByList` returns distinct rows and a repeated
		// input slug would otherwise be reported as invalid.
		const requested =
			roleType === 'global' ? withMandatoryInstanceScopes(scopeSlugs) : [...new Set(scopeSlugs)];

		if (requested.length === 0) {
			return [];
		}

		const scopes = await this.scopeRepository.findByList(requested, {});
		if (scopes.length !== requested.length) {
			const invalidScopes = requested.filter((slug) => !scopes.some((s) => s.slug === slug));
			throw new Error(`The following scopes are invalid: ${invalidScopes.join(', ')}`);
		}

		const resolvedScopes = scopes.map((s) => s.slug);

		if (resolvedScopes.some((slug) => !CUSTOM_ROLE_SCOPE_WHITELIST[roleType].has(slug))) {
			const invalidScopes = resolvedScopes.filter(
				(slug) => !CUSTOM_ROLE_SCOPE_WHITELIST[roleType].has(slug),
			);
			throw new BadRequestError(
				`The following scopes are not allowed for ${roleType} roles: ${invalidScopes.join(', ')}`,
			);
		}

		return scopes;
	}

	async updateCustomRole({
		slug,
		newRole,
		userId,
	}: {
		slug: string;
		// Optional fields keep this compatible with both the internal PATCH and public PUT endpoints.
		newRole: { displayName?: string; description?: string | null; scopes?: string[] };
		userId: string;
	}) {
		const { displayName, description, scopes: scopeSlugs } = newRole;

		const roleType = slug.startsWith('project:') ? 'project' : 'global';

		try {
			const resolvedScopes = await this.resolveScopes(scopeSlugs, roleType);

			let updatedRole: Role;
			try {
				updatedRole = await this.transactionRunner.run({}, async (ctx) => {
					const previousScopes =
						resolvedScopes !== undefined
							? ((await this.roleRepository.findBySlug(slug, ctx))?.scopes.map((s) => s.slug) ?? [])
							: [];

					const role = await this.roleRepository.updateRole(
						slug,
						{
							displayName,
							description,
							scopes: resolvedScopes,
						},
						ctx,
					);

					const connectScopeRemoved =
						resolvedScopes !== undefined &&
						previousScopes.includes('credential:connect') &&
						!resolvedScopes.some((s) => s.slug === 'credential:connect');

					if (connectScopeRemoved) {
						const affectedUserIds = await this.roleRepository.findUserIdsWithRole(role, ctx);
						if (affectedUserIds.length > 0) {
							await this.credentialConnectionCleanupProxy.cleanupOrphanedEntriesForUsers(
								affectedUserIds,
								ctx,
							);
						}
					}

					return role;
				});
			} finally {
				// Invalidate the role cache after the transaction finishes.
				// Cleanup inside the transaction can refill the cache with uncommitted scopes.
				await this.roleCacheService.invalidateCache();
			}

			if (resolvedScopes !== undefined) {
				await this.invalidateProjectOwnerCacheForRole(updatedRole);
			}

			const result = this.dbRoleToRoleDTO(updatedRole);

			this.eventService.emit('custom-role-updated', {
				userId,
				roleSlug: result.slug,
				scopes: result.scopes,
			});

			return result;
		} catch (error) {
			if (error instanceof UserError && error.message === 'Role not found') {
				throw new NotFoundError('Role not found');
			}

			if (error instanceof UserError && error.message === 'Cannot update system roles') {
				throw new BadRequestError('Cannot update system roles');
			}

			if (error instanceof Error && isUniqueConstraintError(error)) {
				throw new BadRequestError(`A role with the name "${displayName}" already exists`);
			}

			throw error;
		}
	}

	async createCustomRole(newRole: CreateRoleDto) {
		const role = new Role();
		role.displayName = newRole.displayName;
		if (newRole.description) {
			role.description = newRole.description;
		}
		const scopes = await this.resolveScopes(newRole.scopes, newRole.roleType);
		if (scopes === undefined) throw new BadRequestError('Scopes are required');
		role.scopes = scopes;
		role.systemRole = false;
		role.roleType = newRole.roleType;
		role.slug = `${newRole.roleType}:${newRole.displayName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Math.random().toString(36).substring(2, 8)}`;

		try {
			const createdRole = await this.roleRepository.save(role);

			// Invalidate cache after role creation
			await this.roleCacheService.invalidateCache();

			return this.dbRoleToRoleDTO(createdRole);
		} catch (error) {
			if (error instanceof Error && isUniqueConstraintError(error)) {
				throw new BadRequestError(`A role with the name "${newRole.displayName}" already exists`);
			}
			throw error;
		}
	}

	/** True if the slug is an existing global-scoped role (built-in or custom). */
	async isGlobalRole(slug: string): Promise<boolean> {
		const role = await this.roleRepository.findBySlug(slug);
		return role?.roleType === 'global';
	}

	async checkRolesExist(
		roleSlugs: string[],
		roleType: 'global' | 'project' | 'workflow' | 'credential',
	) {
		const uniqueRoleSlugs = new Set(roleSlugs);
		const roles = await this.roleRepository.findBySlugs(Array.from(uniqueRoleSlugs), roleType);

		if (roles.length < uniqueRoleSlugs.size) {
			const nonExistentRoles = Array.from(uniqueRoleSlugs).filter(
				(slug) => !roles.find((role) => role.slug === slug),
			);
			throw new BadRequestError(
				nonExistentRoles.length === 1
					? `Role ${nonExistentRoles[0]} does not exist`
					: `Roles ${nonExistentRoles.join(', ')} do not exist`,
			);
		}
	}

	addScopes(
		rawWorkflow: ListQueryDb.Workflow.WithSharing | ListQueryDb.Workflow.WithOwnedByAndSharedWith,
		user: User,
		userProjectRelations: ProjectRelation[],
	): ListQueryDb.Workflow.WithScopes;
	addScopes(
		rawCredential: CredentialsEntity,
		user: User,
		userProjectRelations: ProjectRelation[],
	): CredentialsEntity & ScopesField;
	addScopes(
		rawCredential:
			| ListQueryDb.Credentials.WithSharing
			| ListQueryDb.Credentials.WithOwnedByAndSharedWith,
		user: User,
		userProjectRelations: ProjectRelation[],
	): ListQueryDb.Credentials.WithScopes;
	addScopes(
		rawEntity:
			| CredentialsEntity
			| ListQueryDb.Workflow.WithSharing
			| ListQueryDb.Credentials.WithOwnedByAndSharedWith
			| ListQueryDb.Credentials.WithSharing
			| ListQueryDb.Workflow.WithOwnedByAndSharedWith,
		user: User,
		userProjectRelations: ProjectRelation[],
	):
		| (CredentialsEntity & ScopesField)
		| ListQueryDb.Workflow.WithScopes
		| ListQueryDb.Credentials.WithScopes {
		const shared = rawEntity.shared;
		const entity = rawEntity as
			| (CredentialsEntity & ScopesField)
			| ListQueryDb.Workflow.WithScopes
			| ListQueryDb.Credentials.WithScopes;

		entity.scopes = [];

		if (shared === undefined) {
			return entity;
		}

		const isWorkflow =
			'versionId' in entity || 'activeVersionId' in entity || 'triggerCount' in entity;
		const isCredential = 'type' in entity;

		if (!isWorkflow && !isCredential) {
			throw new UnexpectedError('Cannot detect if entity is a workflow or credential.');
		}

		const entityType = isWorkflow ? 'workflow' : 'credential';
		entity.scopes = this.combineResourceScopes(entityType, user, shared, userProjectRelations);

		if (entityType === 'credential' && 'isGlobal' in entity && entity.isGlobal) {
			if (!entity.scopes.includes('credential:read')) {
				entity.scopes.push('credential:read');
			}

			// End-user credentials require the recipient to connect their own
			// account, so a global share must also grant `credential:connect`.
			// Static credentials stay read-only.
			if (!('isResolvable' in entity)) {
				throw new UnexpectedError('isResolvable must be selected whenever isGlobal is');
			}

			if (entity.isResolvable && !entity.scopes.includes('credential:connect')) {
				entity.scopes.push('credential:connect');
			}
		}

		return entity;
	}

	combineResourceScopes(
		type: 'workflow' | 'credential',
		user: User,
		shared: SharedCredentials[] | SharedWorkflow[],
		userProjectRelations: ProjectRelation[],
	): Scope[] {
		const globalScopes = getAuthPrincipalScopes(user, [type]);
		const scopesSet: Set<Scope> = new Set(globalScopes);
		for (const sharedEntity of shared) {
			const pr = userProjectRelations.find(
				(p) => p.projectId === (sharedEntity.projectId ?? sharedEntity.project.id),
			);
			let projectScopes: Scope[] = [];
			if (pr) {
				projectScopes = pr.role.scopes.map((s) => s.slug);
			}
			const resourceMask = getRoleScopes(sharedEntity.role);
			const mergedScopes = combineScopes(
				{
					global: globalScopes,
					project: projectScopes,
				},
				{ sharing: resourceMask },
			);
			mergedScopes.forEach((s) => scopesSet.add(s));
		}
		return [...scopesSet].sort();
	}

	/**
	 * Enhanced rolesWithScope function that combines static roles with database roles
	 * This replaces the original rolesWithScope function from @n8n/permissions
	 */
	async rolesWithScope(
		namespace: RoleNamespace,
		scopes: Scope | Scope[],
		loadRoles?: RoleLoader,
		anyOf?: Scope[],
	): Promise<string[]> {
		if (!Array.isArray(scopes)) {
			scopes = [scopes];
		}
		if (anyOf) {
			return await this.roleCacheService.getRolesWithAllScopes(namespace, scopes, loadRoles, anyOf);
		}
		// Get database roles from cache
		return loadRoles
			? await this.roleCacheService.getRolesWithAllScopes(namespace, scopes, loadRoles)
			: await this.roleCacheService.getRolesWithAllScopes(namespace, scopes);
	}

	isRoleLicensed(role: string) {
		// TODO: move this info into FrontendSettings

		if (!isBuiltInRole(role)) {
			// This is a custom role, therefore we need to check if
			// custom roles are licensed
			return this.license.isCustomRolesLicensed();
		}

		switch (role) {
			case PROJECT_ADMIN_ROLE_SLUG:
				return this.license.isProjectRoleAdminLicensed();
			case PROJECT_EDITOR_ROLE_SLUG:
				return this.license.isProjectRoleEditorLicensed();
			case PROJECT_VIEWER_ROLE_SLUG:
				return this.license.isProjectRoleViewerLicensed();
			case GLOBAL_ADMIN_ROLE.slug:
			case GLOBAL_CHAT_USER_ROLE.slug:
				return this.license.isAdvancedPermissionsLicensed();
			default:
				// TODO: handle custom roles licensing
				return true;
		}
	}

	async addScopesToRole(roleSlug: Role['slug'], scopeSlugs: string[]): Promise<void> {
		const role = await this.roleRepository.findBySlug(roleSlug);
		if (!role) {
			this.logger.error(
				`Role ${roleSlug} not found - unable to add scopes ${scopeSlugs.join(', ')}`,
			);
			throw new NotFoundError(`Role ${roleSlug} not found`);
		}

		const scopes = await this.scopeRepository.findByListOrFail(scopeSlugs, {});

		const alreadyAssignedSlugs = new Set(role.scopes.map((s) => s.slug));
		const scopesToAdd = scopes.filter((s) => !alreadyAssignedSlugs.has(s.slug));

		if (scopesToAdd.length === 0) {
			this.logger.debug(
				`All requested scopes ${scopeSlugs.join(', ')} are already assigned on role ${roleSlug}`,
			);
			return;
		}

		if (scopesToAdd.length < scopes.length) {
			const alreadyAssigned = scopes.filter((s) => alreadyAssignedSlugs.has(s.slug));
			this.logger.debug(
				`Scopes ${alreadyAssigned.map((s) => s.slug).join(', ')} are already assigned on role ${roleSlug}`,
			);
		}

		this.logger.debug(
			`Adding scopes ${scopesToAdd.map((s) => s.slug).join(', ')} to role ${roleSlug}`,
		);
		role.scopes.push(...scopesToAdd);
		await this.roleRepository.save(role);
		await this.roleCacheService.refreshCache();
		await this.invalidateProjectOwnerCacheForRole(role);
		this.logger.debug(
			`Added scopes ${scopesToAdd.map((s) => s.slug).join(', ')} to role ${roleSlug}`,
		);
	}

	async removeScopesFromRole(roleSlug: string, scopeSlugs: string[]): Promise<void> {
		const role = await this.roleRepository.findBySlug(roleSlug);
		if (!role) {
			this.logger.error(
				`Role ${roleSlug} not found - unable to remove scopes ${scopeSlugs.join(', ')}`,
			);
			throw new NotFoundError(`Role ${roleSlug} not found`);
		}

		this.logger.debug(`Removing scopes ${scopeSlugs.join(', ')} from role ${roleSlug}`);
		role.scopes = role.scopes.filter((s) => !scopeSlugs.includes(s.slug));
		await this.roleRepository.save(role);
		await this.roleCacheService.refreshCache();
		await this.invalidateProjectOwnerCacheForRole(role);
		this.logger.debug(`Removed scopes ${scopeSlugs.join(', ')} from role ${roleSlug}`);
	}
}
