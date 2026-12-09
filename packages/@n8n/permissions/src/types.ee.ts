import type { z } from 'zod';

import type { RESOURCES, API_KEY_RESOURCES } from './constants.ee';
import { PERSONAL_PROJECT_OWNER_ROLE_SLUGS } from './constants.ee';
import type {
	assignableGlobalRoleSchema,
	credentialSharingRoleSchema,
	globalRoleSchema,
	Role,
	systemProjectRoleSchema,
	roleNamespaceSchema,
	teamRoleSchema,
	workflowSharingRoleSchema,
	secretsProviderConnectionSharingRoleSchema,
	assignableProjectRoleSchema,
} from './schemas.ee';
import { ALL_API_KEY_SCOPES } from './scope-information';

export type ScopeInformation = {
	displayName: string;
	description?: string | null;
};

/** Represents a resource that can have permissions applied to it */
export type Resource = keyof typeof RESOURCES;

/** A permission scope for a specific resource + operation combination */
type ResourceScope<
	R extends Resource,
	Operation extends (typeof RESOURCES)[R][number] = (typeof RESOURCES)[R][number],
> = `${R}:${Operation}`;

// This is purely an intermediary type.
// If we tried to do use `ResourceScope<Resource>` directly we'd end
// up with all resources having all scopes (e.g. `ldap:uninstall`).
type AllScopesObject = {
	[R in Resource]: ResourceScope<R>;
};

/** A permission scope in the system, either a specific resource:operation or a wildcard */
export type Scope = AllScopesObject[Resource];

export type ScopeLevels = {
	global: Scope[];
	project?: Scope[];
	resource?: Scope[];
};

export type MaskLevels = {
	sharing: Scope[];
};

export type ScopeOptions = { mode: 'oneOf' | 'allOf' };

export type RoleNamespace = z.infer<typeof roleNamespaceSchema>;
export type GlobalRole = z.infer<typeof globalRoleSchema>;
export type AssignableGlobalRole = z.infer<typeof assignableGlobalRoleSchema>;
export type CredentialSharingRole = z.infer<typeof credentialSharingRoleSchema>;
export type WorkflowSharingRole = z.infer<typeof workflowSharingRoleSchema>;
export type SecretsProviderConnectionSharingRole = z.infer<
	typeof secretsProviderConnectionSharingRoleSchema
>;
export type TeamProjectRole = z.infer<typeof teamRoleSchema>;
export type ProjectRole = z.infer<typeof systemProjectRoleSchema>;
export type AssignableProjectRole = z.infer<typeof assignableProjectRoleSchema>;

/**
 * Type guard for assignable project role slugs.
 *
 * Custom project roles are supported. We consider any slug that:
 * - starts with the `project:` prefix, and
 * - is not a personal owner role
 * to be an assignable project role.
 */
export function isAssignableProjectRoleSlug(slug: string): slug is AssignableProjectRole {
	return slug.startsWith('project:') && !isPersonalProjectOwnerRole(slug);
}

/**
 * True for a role that makes a user the owner of a personal project.
 * Use it to find or protect the owner, never to grant write access.
 */
export function isPersonalProjectOwnerRole(slug: string): boolean {
	return PERSONAL_PROJECT_OWNER_ROLE_SLUGS.some((ownerRole) => ownerRole === slug);
}

/** Union of all possible role types in the system */
export type AllRoleTypes =
	| GlobalRole
	| ProjectRole
	| WorkflowSharingRole
	| CredentialSharingRole
	| SecretsProviderConnectionSharingRole;

export type AllRolesMap = {
	global: Role[];
	project: Role[];
	credential: Role[];
	workflow: Role[];
	secretsProviderConnection: Role[];
};

export type DbScope = {
	slug: Scope;
};

export type DbRole = {
	slug: string;
	scopes: DbScope[];
};

/**
 * Represents an authenticated entity in the system that can have specific permissions via a role.
 * @property role - The global role this principal has
 */
export type AuthPrincipal = {
	role: DbRole;
};

// #region Public API
type PublicApiKeyResources = keyof typeof API_KEY_RESOURCES;

type ApiKeyResourceScope<
	R extends PublicApiKeyResources,
	Operation extends (typeof API_KEY_RESOURCES)[R][number] = (typeof API_KEY_RESOURCES)[R][number],
> = `${R}:${Operation}`;

// This is purely an intermediary type.
// If we tried to do use `ResourceScope<Resource>` directly we'd end
// up with all resources having all scopes.
type AllApiKeyScopesObject = {
	[R in PublicApiKeyResources]: ApiKeyResourceScope<R>;
};

export type ApiKeyScope = AllApiKeyScopesObject[PublicApiKeyResources];

export function isApiKeyScope(scope: Scope | ApiKeyScope): scope is ApiKeyScope {
	// We are casting with as for runtime type checking
	return ALL_API_KEY_SCOPES.has(scope as ApiKeyScope);
}

// #endregion
