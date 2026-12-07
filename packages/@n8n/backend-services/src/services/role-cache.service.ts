import { Logger } from '@n8n/backend-common';
import { Time } from '@n8n/constants';
import { ProjectRelationRepository, RoleRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import { staticRolesWithScope, type Scope } from '@n8n/permissions';

import { CacheService } from './cache/cache.service';

type RoleInfo = {
	scopes: string[]; // array of scope slugs
};

interface RoleScopeMap {
	global?: {
		[roleSlug: string]: RoleInfo;
	};
	project?: {
		[roleSlug: string]: RoleInfo;
	};
	credential?: {
		[roleSlug: string]: RoleInfo;
	};
	workflow?: {
		[roleSlug: string]: RoleInfo;
	};
	secretsProviderConnection?: {
		[roleSlug: string]: RoleInfo;
	};
}

export type RoleLoader = () => ReturnType<RoleRepository['findAll']>;

@Service()
export class RoleCacheService {
	private static readonly CACHE_KEY = 'roles:scope-map';
	private static readonly PROJECT_OWNER_CACHE_KEY = 'project-owner';
	private static readonly CACHE_TTL = 5 * Time.minutes.toMilliseconds; // 5 minutes TTL

	constructor(
		private readonly cacheService: CacheService,
		private readonly logger: Logger,
		private readonly roleRepository: RoleRepository,
		private readonly projectRelationRepository: ProjectRelationRepository,
	) {}

	/**
	 * Get all roles from database and build scope map
	 */
	private async buildRoleScopeMap(loadRoles?: RoleLoader): Promise<RoleScopeMap> {
		try {
			const roles = await (loadRoles?.() ?? this.roleRepository.findAll());

			const roleScopeMap: RoleScopeMap = {};
			for (const role of roles) {
				roleScopeMap[role.roleType] ??= {};
				roleScopeMap[role.roleType]![role.slug] = {
					scopes: role.scopes.map((s) => s.slug),
				};
			}

			return roleScopeMap;
		} catch (error) {
			this.logger.error('Failed to build role scope from database', { error });
			throw error;
		}
	}

	/**
	 * Get roles with all specified scopes (with caching)
	 */
	async getRolesWithAllScopes(
		namespace: 'global' | 'project' | 'credential' | 'workflow' | 'secretsProviderConnection',
		requiredScopes: Scope[],
		loadRoles?: RoleLoader,
		anyOf?: Scope[],
	): Promise<string[]> {
		if (requiredScopes.length === 0) return [];

		// Get cached role map with refresh function
		const roleScopeMap = await this.cacheService.get<RoleScopeMap>(RoleCacheService.CACHE_KEY, {
			refreshFn: async () => await this.buildRoleScopeMap(loadRoles),
			fallbackValue: undefined,
		});

		if (roleScopeMap === undefined) {
			// TODO: actively report this case to sentry or similar system
			this.logger.error('Role scope map is undefined, falling back to static roles');
			// Fallback to static roles if dynamic data is not available
			return anyOf
				? staticRolesWithScope(namespace, requiredScopes, anyOf)
				: staticRolesWithScope(namespace, requiredScopes);
		}

		// Filter roles by namespace and scopes
		const matchingRoles: string[] = [];

		for (const [roleSlug, roleInfo] of Object.entries(roleScopeMap[namespace] ?? {})) {
			// Check if role has ALL required scopes
			const hasAllScopes = requiredScopes.every((scope) => roleInfo.scopes.includes(scope));
			const hasAnyExtra =
				anyOf === undefined || anyOf.some((scope) => roleInfo.scopes.includes(scope));
			if (hasAllScopes && hasAnyExtra) {
				matchingRoles.push(roleSlug);
			}
		}

		return matchingRoles;
	}

	/**
	 * Invalidate the role cache (call after role changes)
	 */
	async invalidateCache(): Promise<void> {
		await this.cacheService.delete(RoleCacheService.CACHE_KEY);
	}

	/**
	 * Invalidate cached personal-project owner entries for the given users so
	 * subsequent lookups load their updated global role and scopes.
	 */
	async invalidateProjectOwnerCacheForUsers(userIds: string[]): Promise<void> {
		if (userIds.length === 0) return;

		const personalProjectIds =
			await this.projectRelationRepository.getPersonalProjectsForUsers(userIds);

		await Promise.all(
			personalProjectIds.map(
				async (projectId) =>
					await this.cacheService.deleteFromHash(
						RoleCacheService.PROJECT_OWNER_CACHE_KEY,
						projectId,
					),
			),
		);
	}

	/**
	 * Force refresh the cache
	 */
	async refreshCache(): Promise<void> {
		const roleScopeMap = await this.buildRoleScopeMap();
		await this.cacheService.set(
			RoleCacheService.CACHE_KEY,
			roleScopeMap,
			RoleCacheService.CACHE_TTL,
		);
	}
}
