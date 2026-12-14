import type { MigrationContext, ReversibleMigration } from '../migration-types';

const MANAGE_USERS_SCOPES = [
	'user:changeRole',
	'user:create',
	'user:delete',
	'user:enforceMfa',
	'user:generateInviteLink',
	'user:list',
	'user:read',
	'user:resetPassword',
	'user:update',
];

/**
 * `user:changeLocale` is now part of the "Manage users" permission of custom instance roles.
 * This grants the new scope to each custom instance role that has all the other scopes of
 * "Manage users". A role with only a part of them does not have the permission.
 *
 * System roles are excluded: their scopes are reconciled from code on every startup
 * (AuthRolesService), so touching them here would only be undone.
 *
 * The scope row is inserted first because `role_scope.scopeSlug` references it, and the startup
 * sync that would normally create it runs after migrations.
 *
 * The scope did not exist before this migration, so `down()` removes it and each grant of it,
 * also the grants that were added later.
 *
 * Compatible with SQLite and PostgreSQL.
 */
export class AddChangeLocaleScopeToCustomRoles1797244889104 implements ReversibleMigration {
	async up({ escape, runQuery }: MigrationContext) {
		const scopeTable = escape.tableName('scope');
		const scopeSlug = escape.columnName('slug');
		const displayName = escape.columnName('displayName');
		const description = escape.columnName('description');

		await runQuery(
			`INSERT INTO ${scopeTable} (${scopeSlug}, ${displayName}, ${description})
			 VALUES ('user:changeLocale', 'user:changeLocale', NULL)
			 ON CONFLICT (${scopeSlug}) DO NOTHING`,
		);

		const roleTable = escape.tableName('role');
		const roleScopeTable = escape.tableName('role_scope');
		const roleSlug = escape.columnName('slug');
		const roleType = escape.columnName('roleType');
		const systemRole = escape.columnName('systemRole');
		const mappedRoleSlug = escape.columnName('roleSlug');
		const mappedScopeSlug = escape.columnName('scopeSlug');

		// systemRole is bound as a parameter so the driver renders the boolean the
		// way each engine expects (Postgres `false` vs SQLite `0`).
		await runQuery(
			`INSERT INTO ${roleScopeTable} (${mappedRoleSlug}, ${mappedScopeSlug})
			 SELECT role.${roleSlug}, 'user:changeLocale'
			 FROM ${roleTable} role
			 INNER JOIN ${roleScopeTable} role_scope
			   ON role.${roleSlug} = role_scope.${mappedRoleSlug}
			 WHERE role.${roleType} = 'global'
			   AND role.${systemRole} = :isSystemRole
			   AND role_scope.${mappedScopeSlug} IN (:...manageUsersScopes)
			 GROUP BY role.${roleSlug}
			 HAVING COUNT(DISTINCT role_scope.${mappedScopeSlug}) = :manageUsersScopeCount
			 ON CONFLICT (${mappedRoleSlug}, ${mappedScopeSlug}) DO NOTHING`,
			{
				isSystemRole: false,
				manageUsersScopes: MANAGE_USERS_SCOPES,
				manageUsersScopeCount: MANAGE_USERS_SCOPES.length,
			},
		);
	}

	async down({ escape, runQuery }: MigrationContext) {
		const roleScopeTable = escape.tableName('role_scope');
		const mappedScopeSlug = escape.columnName('scopeSlug');
		const scopeTable = escape.tableName('scope');
		const scopeSlug = escape.columnName('slug');

		await runQuery(`DELETE FROM ${roleScopeTable} WHERE ${mappedScopeSlug} = 'user:changeLocale'`);
		await runQuery(`DELETE FROM ${scopeTable} WHERE ${scopeSlug} = 'user:changeLocale'`);
	}
}
