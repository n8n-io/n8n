import type { MigrationContext, ReversibleMigration } from '../migration-types';

/**
 * `user:changeLocale` is now part of the "Manage users" permission of custom instance roles.
 * A custom role that has this permission has `user:changeRole`, so this grants the new scope to
 * each custom instance role with `user:changeRole`.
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
export class AddChangeLocaleScopeToCustomRoles1796905405604 implements ReversibleMigration {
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
			 SELECT DISTINCT role.${roleSlug}, 'user:changeLocale'
			 FROM ${roleTable} role
			 INNER JOIN ${roleScopeTable} role_scope
			   ON role.${roleSlug} = role_scope.${mappedRoleSlug}
			 WHERE role.${roleType} = 'global'
			   AND role.${systemRole} = :isSystemRole
			   AND role_scope.${mappedScopeSlug} = 'user:changeRole'
			 ON CONFLICT (${mappedRoleSlug}, ${mappedScopeSlug}) DO NOTHING`,
			{ isSystemRole: false },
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
