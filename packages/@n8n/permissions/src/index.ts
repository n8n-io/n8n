export * from './types.ee';
export * from './constants.ee';
export type * from './principal.ee';

export * from './roles/scopes/global-scopes.ee';
export * from './scope-information';
export * from './roles/role-maps.ee';
export * from './roles/all-roles';

export {
	systemProjectRoleSchema,
	assignableProjectRoleSchema,
	assignableGlobalRoleSchema,
	projectRoleSchema,
	teamRoleSchema,
	roleSchema,
	type Role,
	scopeSchema,
	principalTypeSchema,
} from './schemas.ee';

export { hasScope } from './utilities/has-scope.ee';
export { hasGlobalScope } from './utilities/has-global-scope.ee';
export { combineScopes } from './utilities/combine-scopes.ee';
export * from './roles/custom-role-scopes.ee';
export * from './roles/promotion-project-access.ee';
export { staticRolesWithScope } from './utilities/static-roles-with-scope.ee';
export { getGlobalScopes } from './utilities/get-global-scopes.ee';
export { isReservedGlobalRole } from './utilities/is-reserved-global-role.ee';
export { getRoleScopes, getAuthPrincipalScopes } from './utilities/get-role-scopes.ee';
export { getResourcePermissions } from './utilities/get-resource-permissions.ee';
export type { PermissionsRecord } from './utilities/get-resource-permissions.ee';
export { checkServiceAccountRole } from './utilities/service-account-role.ee';
export * from './public-api-permissions.ee';
