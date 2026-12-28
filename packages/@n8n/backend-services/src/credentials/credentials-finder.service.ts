import {
	type CredentialAccessRoles,
	CredentialAccessRepository,
	CredentialsEntity,
	DeletedCredentialAccessRepository,
	type OperationContext,
	type Project,
	type User,
} from '@n8n/db';
import { Service } from '@n8n/di';
import {
	hasGlobalScope,
	IMPLICIT_TEAM_PROJECT_MEMBER_ROLE_SLUGS,
	RESOURCES,
} from '@n8n/permissions';
import type { CredentialSharingRole, ProjectRole, Scope } from '@n8n/permissions';
import { RoleService } from '../services/role.service';

const TEAM_OWNER_CREDENTIAL_ROLES: CredentialSharingRole[] = ['credential:owner'];

/**
 * The credential scopes an instance role can hold without being allowed to use a
 * credential — the "View" rung of the instance-role editor's Credentials group.
 */
const VISIBILITY_SCOPES: ReadonlySet<Scope> = new Set(['credential:read', 'credential:list']);

/**
 * The scopes that answer "may this user use this credential".
 */
export const CREDENTIAL_USABILITY_SCOPES: Scope[] = ['credential:read'];

// Every credential scope that is more than seeing. A project or sharing role that
// holds none of these is see-only and cannot drive a credential's secret.
const CREDENTIAL_USE_SCOPES: Scope[] = RESOURCES.credential
	.map((op) => `credential:${op}` as const)
	.filter((scope) => !VISIBILITY_SCOPES.has(scope));

/** A credential a user may not use, with enough to name it in an error. */
export type UnusableCredential = {
	id: string;
	/** The stored name, or the id when the credential no longer exists. */
	name: string;
	/** False when no credential row has this id any more. */
	exists: boolean;
	/** The project that owns it, or `null` when it is gone or has no owner. */
	ownerProject: Project | null;
};

export type CredentialUsabilityOptions = {
	ignoreGlobalUseScope?: boolean;
	excludeSeeOnlyRoles?: boolean;
};

/**
 * The lookups that {@link CredentialsFinderService} needs to tell who can use a
 * credential. Live credentials read them from `shared_credentials`. Deleted credentials
 * read them from the access that n8n recorded at deletion. Both use the same rule, so
 * the two cannot diverge.
 */
type CredentialUsabilitySource = {
	/** The ids that an instance-wide `credential:use` makes usable. */
	findAllIds(credentialIds: string[]): Promise<Iterable<string>>;
	/** The ids that `access` reaches through a project that the user is a member of. */
	findIdsSharedWithUser(
		credentialIds: string[],
		access: CredentialAccessRoles,
	): Promise<Iterable<string>>;
	/** The ids shared with a team project with one of `credentialRoles`. */
	findIdsSharedWithTeamProject(
		credentialIds: string[],
		credentialRoles: string[],
	): Promise<Iterable<string>>;
	/** The ids of global credentials, which every user can use. */
	findGlobalIds(credentialIds: string[]): Promise<Iterable<string>>;
};

@Service()
export class CredentialsFinderService {
	/** The access of existing credentials, from `shared_credentials`. */
	private readonly liveCredentials: CredentialUsabilitySource;

	/** The access of deleted credentials, as n8n recorded it at deletion. */
	private readonly deletedCredentials: CredentialUsabilitySource;

	constructor(
		private readonly credentialAccessRepository: CredentialAccessRepository,
		private readonly roleService: RoleService,
		private readonly deletedCredentialAccessRepository: DeletedCredentialAccessRepository,
	) {
		this.liveCredentials = {
			findAllIds: async (ids) => await credentialAccessRepository.findExistingCredentialIds(ids),
			findIdsSharedWithUser: async (ids, access) =>
				await credentialAccessRepository.findProjectCredentialIdsForUser(ids, access),
			findIdsSharedWithTeamProject: async (ids, roles) =>
				await credentialAccessRepository.findTeamProjectCredentialIds(ids, roles),
			findGlobalIds: async (ids) =>
				await credentialAccessRepository.findGlobalProjectCredentialIds(ids, false),
		};
		this.deletedCredentials = {
			findAllIds: async (ids) => ids,
			findIdsSharedWithUser: async (ids, access) =>
				await deletedCredentialAccessRepository.findIdsSharedWithUser(ids, access),
			findIdsSharedWithTeamProject: async (ids, roles) =>
				await deletedCredentialAccessRepository.findIdsSharedWithTeamProject(ids, roles),
			findGlobalIds: async (ids) => await deletedCredentialAccessRepository.findGlobalIds(ids),
		};
	}

	/**
	 * Fetches global credentials from the database.
	 */
	private async fetchGlobalCredentials(ctx: OperationContext = {}): Promise<CredentialsEntity[]> {
		return await this.credentialAccessRepository.findGlobalProjectCredentials(ctx);
	}

	private async resolveAccessRoles(
		userId: string,
		scopes: Scope[],
		ctx: OperationContext = {},
		excludeSeeOnlyRoles = false,
	): Promise<CredentialAccessRoles> {
		const loadRoles = async () =>
			await this.credentialAccessRepository.findRolesForAccessCheck(ctx);
		const rolesWithScope = async (namespace: 'project' | 'credential') =>
			excludeSeeOnlyRoles
				? await this.roleService.rolesWithScope(namespace, scopes, loadRoles, CREDENTIAL_USE_SCOPES)
				: await this.roleService.rolesWithScope(namespace, scopes, loadRoles);
		const [projectRoles, credentialRoles] = await Promise.all([
			rolesWithScope('project'),
			rolesWithScope('credential'),
		]);
		return { userId, projectRoles, credentialRoles };
	}

	private isExactScope(scopes: Scope[], scope: Scope): boolean {
		return scopes.length === 1 && scopes[0] === scope;
	}

	/**
	 * A global credential scope bypasses project sharing entirely. That override now
	 * splits in two: seeing a credential you are not a member of, and using its
	 * secret. Using also requires `credential:use`, so an instance role can grant
	 * "see but do not use".
	 *
	 * The split only applies to a request made on see-rights alone. That is where the
	 * ambiguity lives: `credential:read` gates the NDV picker, load-options, test and
	 * probe — all of which hand out the live secret — as well as plain metadata reads.
	 * A caller that asks for more than see-rights names its own gate (`:update`,
	 * `:delete`, `:move`, `:share`, `:connect`), which a see-only role does not hold,
	 * so requiring `credential:use` on top would only break unrelated roles.
	 *
	 * Among the see-rights callers, the genuine metadata reads opt in with
	 * `visibilityOnly`; the rest are treated as a use and fail closed.
	 *
	 * Owner and Admin hold `credential:use` from GLOBAL_OWNER_SCOPES, so for them the
	 * added conjunct is always true and behaviour is unchanged.
	 */
	private hasGlobalOverride(user: User, scopes: Scope[], visibilityOnly = false): boolean {
		if (!hasGlobalScope(user, scopes, { mode: 'allOf' })) return false;
		if (scopes.some((scope) => !VISIBILITY_SCOPES.has(scope))) return true;
		return visibilityOnly || hasGlobalScope(user, 'credential:use');
	}

	/**
	 * Checks if the scopes allow read-only access to global credentials.
	 * Global credentials can be accessed with credential:read scope only.
	 */
	hasGlobalReadOnlyAccess(scopes: Scope[]): boolean {
		return this.isExactScope(scopes, 'credential:read');
	}

	/**
	 * Checks if the scopes allow connect access to global credentials. Only
	 * end-user (resolvable) global credentials grant this — the caller is
	 * still responsible for checking `isResolvable` on the credential itself.
	 */
	hasGlobalConnectAccess(scopes: Scope[]): boolean {
		return this.isExactScope(scopes, 'credential:connect');
	}

	/**
	 * Finds a global credential by ID if it exists.
	 */
	async findGlobalCredentialById(
		credentialId: string,
		relations?: { shared: { project: boolean } },
	): Promise<CredentialsEntity | null> {
		return await this.credentialAccessRepository.findGlobalProjectCredentialById(
			credentialId,
			relations?.shared.project ?? false,
		);
	}

	async findById(
		credentialId: string,
		options: {
			includeInstanceCredentials?: boolean;
			includeSharedProject?: boolean;
		} = {},
	): Promise<CredentialsEntity | null> {
		return await this.credentialAccessRepository.findCredentialById(credentialId, {
			includeInstanceCredentials: options.includeInstanceCredentials ?? false,
			includeSharedProject: options.includeSharedProject ?? false,
		});
	}

	async findProjectCredentialsByIds(
		credentialIds: string[],
		options: { includeSharedProject?: boolean } = {},
	): Promise<CredentialsEntity[]> {
		return await this.credentialAccessRepository.findProjectCredentialsByIds(
			credentialIds,
			options.includeSharedProject ?? false,
		);
	}

	/**
	 * Merges global credentials with the provided credentials list,
	 * deduplicating based on credential ID.
	 */
	private mergeAndDeduplicateCredentials<T extends { id: string }>(
		credentials: T[],
		globalCredentials: CredentialsEntity[],
		mapGlobalCredential: (cred: CredentialsEntity) => T | null,
	): T[] {
		const credentialIds = new Set(credentials.map((c) => c.id));
		const newGlobalCreds = globalCredentials
			.filter((gc) => !credentialIds.has(gc.id))
			.map(mapGlobalCredential)
			.filter((mapped): mapped is T => mapped !== null);

		return [...credentials, ...newGlobalCreds];
	}

	/**
	 * Find all credentials that the user has access to taking the scopes into
	 * account.
	 *
	 * This also returns `credentials.shared` which is useful for constructing
	 * all scopes the user has for the credential using `RoleService.addScopes`.
	 **/
	async findCredentialsForUser(
		user: User,
		scopes: Scope[],
		options: { visibilityOnly?: boolean } = {},
	) {
		const access = this.hasGlobalOverride(user, scopes, options.visibilityOnly)
			? null
			: await this.resolveAccessRoles(user.id, scopes);
		const credentials = await this.credentialAccessRepository.findProjectCredentialsForUser(access);

		// Include global credentials only if the user has read-only access
		if (this.hasGlobalReadOnlyAccess(scopes)) {
			const globalCredentials = await this.fetchGlobalCredentials();
			return [...credentials, ...globalCredentials];
		}

		return credentials;
	}

	/** Get a credential if it has been shared with a user */
	async findCredentialForUser(
		credentialsId: string,
		user: User,
		scopes: Scope[],
		options: {
			includeInstanceCredentials?: boolean;
			visibilityOnly?: boolean;
			excludeSeeOnlyRoles?: boolean;
		} = {},
	): Promise<CredentialsEntity | null> {
		if (options.includeInstanceCredentials && hasGlobalScope(user, 'credential:manageInstance')) {
			const instanceCredential =
				await this.credentialAccessRepository.findInstanceCredentialById(credentialsId);
			if (instanceCredential) return instanceCredential;
		}

		const access = this.hasGlobalOverride(user, scopes, options.visibilityOnly)
			? null
			: await this.resolveAccessRoles(user.id, scopes, {}, options.excludeSeeOnlyRoles);
		const credential = await this.credentialAccessRepository.findProjectCredentialForUser(
			credentialsId,
			access,
		);
		if (credential) return credential;

		// Check for global credentials with read-only access
		if (this.hasGlobalReadOnlyAccess(scopes)) {
			return await this.findGlobalCredentialById(credentialsId, {
				shared: { project: true },
			});
		}

		// End-user credentials shared globally still let the recipient connect
		// their own account; static global credentials do not.
		if (this.hasGlobalConnectAccess(scopes)) {
			const globalCredential = await this.findGlobalCredentialById(credentialsId, {
				shared: { project: true },
			});
			return globalCredential?.isResolvable ? globalCredential : null;
		}

		return null;
	}

	/** Get all credentials shared to a user */
	async findAllCredentialsForUser(
		user: User,
		scopes: Scope[],
		ctx: OperationContext = {},
		options?: { includeGlobalCredentials?: boolean; visibilityOnly?: boolean },
	) {
		const access = this.hasGlobalOverride(user, scopes, options?.visibilityOnly)
			? null
			: await this.resolveAccessRoles(user.id, scopes, ctx);
		let sharedCredentialsList =
			await this.credentialAccessRepository.findAllProjectCredentialsForUser(access, ctx);

		// Include global credentials if flag is set
		if (options?.includeGlobalCredentials) {
			const globalCredentials = await this.fetchGlobalCredentials(ctx);
			sharedCredentialsList = this.mergeAndDeduplicateCredentials(
				sharedCredentialsList,
				globalCredentials,
				(globalCred) => {
					// For global credentials, use the owner's project ID
					const ownerSharing = globalCred.shared?.find((s) => s.role === 'credential:owner');
					const projectId = ownerSharing?.projectId;
					if (projectId) {
						return { ...globalCred, projectId };
					}
					// Skip credentials without a valid project ID
					return null;
				},
			);
		}

		return sharedCredentialsList;
	}

	/**
	 * Given a list of credential IDs, return only those the user can access with the given scopes.
	 */
	/**
	 * Which of `credentialIds` this user may not use.
	 *
	 * The single question the execution checks and the publish gate both ask, so
	 * they cannot drift apart. Answered with {@link CREDENTIAL_USABILITY_SCOPES},
	 * and returning names and owning projects so the caller can say which
	 * credential and who to ask.
	 *
	 * A credential that no longer exists counts as unusable — for the instance
	 * owner too, since nobody can use a row that is gone.
	 *
	 * A `null` user cannot use anything — every id comes back, described as it is.
	 */
	async findUnusableCredentialsForUser(
		user: User | null,
		credentialIds: string[],
		options: CredentialUsabilityOptions = {},
	): Promise<UnusableCredential[]> {
		if (credentialIds.length === 0) return [];

		// A user we cannot resolve can use nothing, but the credentials are still
		// described as they are: `exists` drives the publish gate's "no longer
		// exists, update the node" wording, and a failed user lookup is no reason
		// to send someone editing a node whose credential is fine.
		if (!user) return await this.describeCredentials(credentialIds);

		const usableIds = await this.findUsableIds(this.liveCredentials, user, credentialIds, options);

		return await this.describeCredentials(credentialIds.filter((id) => !usableIds.has(id)));
	}

	/**
	 * For credentials that no longer exist: which ones n8n recorded when they were
	 * deleted, and which of those `user` could use at the time. The rule and the options
	 * are the same as for {@link findUnusableCredentialsForUser}, with the user's current
	 * project memberships. Only execution redaction asks: a deleted credential stays
	 * unusable for a run.
	 */
	async findDeletedCredentialAccessForUser(
		user: User,
		credentialIds: string[],
		options: CredentialUsabilityOptions = {},
	): Promise<{ recorded: Set<string>; usable: Set<string> }> {
		if (credentialIds.length === 0) return { recorded: new Set(), usable: new Set() };

		const recorded = await this.deletedCredentialAccessRepository.findRecordedIds(credentialIds);
		if (recorded.size === 0) return { recorded, usable: new Set() };

		const usable = await this.findUsableIds(this.deletedCredentials, user, [...recorded], options);
		return { recorded, usable };
	}

	/**
	 * Which of `credentialIds` `user` can use, by the access that `source` holds. The one
	 * rule for live and for deleted credentials:
	 * - An instance-wide `credential:use` makes every credential usable, unless
	 *   `ignoreGlobalUseScope` is set. Then only the user's own access counts, as a
	 *   colleague with no elevated scopes would get.
	 * - The user can use a credential that is shared with a project they are a member of.
	 *   A see-only role counts only when `excludeSeeOnlyRoles` is false.
	 * - The instance owner and admins are members of every team project through their
	 *   instance role, with no project relation. Their own access therefore covers every
	 *   credential shared with a team project, but not one that only a personal project
	 *   holds.
	 * - Every user can use a global credential.
	 */
	private async findUsableIds(
		source: CredentialUsabilitySource,
		user: User,
		credentialIds: string[],
		{ ignoreGlobalUseScope = false, excludeSeeOnlyRoles = true }: CredentialUsabilityOptions,
	): Promise<Set<string>> {
		if (!ignoreGlobalUseScope && hasGlobalScope(user, 'credential:use')) {
			return new Set(await source.findAllIds(credentialIds));
		}

		const access = await this.resolveAccessRoles(
			user.id,
			CREDENTIAL_USABILITY_SCOPES,
			{},
			excludeSeeOnlyRoles,
		);
		const usable = new Set(await source.findIdsSharedWithUser(credentialIds, access));

		if (ignoreGlobalUseScope && IMPLICIT_TEAM_PROJECT_MEMBER_ROLE_SLUGS.includes(user.role.slug)) {
			const remainingIds = credentialIds.filter((id) => !usable.has(id));
			if (remainingIds.length > 0) {
				const teamIds = await source.findIdsSharedWithTeamProject(
					remainingIds,
					access.credentialRoles,
				);
				for (const id of teamIds) usable.add(id);
			}
		}

		for (const id of await source.findGlobalIds(credentialIds)) usable.add(id);
		return usable;
	}

	/**
	 * The ids among `credentialIds` that a team project owns. A share does not count. For
	 * a deleted credential, the owner that n8n recorded at deletion counts. An import can
	 * create a deleted credential again with the same id. Then only its current owner
	 * counts, not the record.
	 */
	async findTeamOwnedCredentialIds(credentialIds: string[]): Promise<Set<string>> {
		if (credentialIds.length === 0) return new Set();
		const owned = new Set(
			await this.liveCredentials.findIdsSharedWithTeamProject(
				credentialIds,
				TEAM_OWNER_CREDENTIAL_ROLES,
			),
		);
		const remainingIds = credentialIds.filter((id) => !owned.has(id));
		if (remainingIds.length === 0) return owned;

		const existingIds = new Set(await this.liveCredentials.findAllIds(remainingIds));
		const deletedIds = remainingIds.filter((id) => !existingIds.has(id));
		if (deletedIds.length === 0) return owned;

		const deletedOwned = await this.deletedCredentials.findIdsSharedWithTeamProject(
			deletedIds,
			TEAM_OWNER_CREDENTIAL_ROLES,
		);
		for (const id of deletedOwned) owned.add(id);
		return owned;
	}

	/**
	 * Names and owning projects for the given ids, for an error message. Public
	 * for callers that already know the credentials are unusable and only need
	 * them named — the stored name, because a node's remembered one goes stale
	 * the moment the credential is renamed.
	 */
	async describeCredentials(credentialIds: string[]): Promise<UnusableCredential[]> {
		if (credentialIds.length === 0) return [];

		const [names, ownerProjects] = await Promise.all([
			this.credentialAccessRepository.findCredentialNames(credentialIds),
			this.credentialAccessRepository.findOwnerProjectsByCredentialIds(credentialIds),
		]);
		const nameById = new Map(names.map((c) => [c.id, c.name]));

		return credentialIds.map((id) => {
			const name = nameById.get(id);
			return {
				id,
				name: name ?? id,
				exists: name !== undefined,
				ownerProject: ownerProjects.get(id) ?? null,
			};
		});
	}

	async findCredentialIdsWithScopeForUser(
		credentialIds: string[],
		user: User,
		scopes: Scope[],
		options: {
			visibilityOnly?: boolean;
			ignoreGlobalOverride?: boolean;
			excludeSeeOnlyRoles?: boolean;
		} = {},
	): Promise<Set<string>> {
		if (credentialIds.length === 0) return new Set();

		const access =
			options.ignoreGlobalOverride || !this.hasGlobalOverride(user, scopes, options.visibilityOnly)
				? await this.resolveAccessRoles(user.id, scopes, {}, options.excludeSeeOnlyRoles)
				: null;

		const result = await this.credentialAccessRepository.findProjectCredentialIdsForUser(
			credentialIds,
			access,
		);

		// The instance owner and admins are members of every team project through
		// their instance role, with no project relation. Their own access therefore
		// covers every credential shared with a team project, but not one that only
		// a personal project holds.
		if (
			access &&
			options.ignoreGlobalOverride &&
			IMPLICIT_TEAM_PROJECT_MEMBER_ROLE_SLUGS.includes(user.role.slug)
		) {
			const remainingIds = credentialIds.filter((id) => !result.has(id));
			if (remainingIds.length > 0) {
				const teamIds = await this.credentialAccessRepository.findTeamProjectCredentialIds(
					remainingIds,
					access.credentialRoles,
				);
				for (const id of teamIds) result.add(id);
			}
		}

		// Also include global credentials if scopes allow read-only access. Every user
		// may use a global credential, so this applies even when the instance-wide
		// override is ignored.
		if (this.hasGlobalReadOnlyAccess(scopes)) {
			const globalIds = await this.credentialAccessRepository.findGlobalProjectCredentialIds(
				credentialIds,
				false,
			);
			for (const id of globalIds) result.add(id);
		} else if (this.hasGlobalConnectAccess(scopes)) {
			// Only end-user (resolvable) global credentials grant connect access.
			const globalIds = await this.credentialAccessRepository.findGlobalProjectCredentialIds(
				credentialIds,
				true,
			);
			for (const id of globalIds) result.add(id);
		}

		return result;
	}

	async getCredentialIdsByUserAndRole(
		userIds: string[],
		options:
			| { scopes: Scope[] }
			| { projectRoles: ProjectRole[]; credentialRoles: CredentialSharingRole[] },
		ctx: OperationContext = {},
	) {
		const projectRoles =
			'scopes' in options
				? await this.roleService.rolesWithScope(
						'project',
						options.scopes,
						async () => await this.credentialAccessRepository.findRolesForAccessCheck(ctx),
					)
				: options.projectRoles;
		const credentialRoles =
			'scopes' in options
				? await this.roleService.rolesWithScope(
						'credential',
						options.scopes,
						async () => await this.credentialAccessRepository.findRolesForAccessCheck(ctx),
					)
				: options.credentialRoles;

		return await this.credentialAccessRepository.findCredentialIdsByUserAndRoles(
			userIds,
			projectRoles,
			credentialRoles,
			ctx,
		);
	}
}
