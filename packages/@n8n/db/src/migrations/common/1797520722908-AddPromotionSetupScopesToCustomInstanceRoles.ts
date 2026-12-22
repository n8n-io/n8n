import type { IrreversibleMigration, MigrationContext } from '../migration-types';

const PROMOTION_SETUP_SCOPES = [
	'promotions:readProviders',
	'promotions:readEnvironments',
	'promotions:manageProviders',
	'promotions:manageEnvironments',
];

/**
 * "Manage all settings" now also grants the promotion setup scopes, which the
 * Environments v2 settings page needs. This gives them to the custom instance
 * roles that already have `sourceControl:manage`, so their users keep access to
 * Settings → Environments without an edit to the role.
 *
 * System roles are excluded: their scopes are reconciled from code on every
 * startup (AuthRolesService).
 *
 * The scope rows are inserted first because `role_scope.scopeSlug` references
 * them, and the startup sync that would normally create them runs after
 * migrations.
 *
 * Irreversible: a faithful `down()` would have to know which roles already had
 * these scopes before this ran. The migration does not record that state.
 */
export class AddPromotionSetupScopesToCustomInstanceRoles1797520722908
	implements IrreversibleMigration
{
	async up({ escape, runQuery }: MigrationContext) {
		const scopeTable = escape.tableName('scope');
		const scopeSlug = escape.columnName('slug');
		const displayName = escape.columnName('displayName');
		const description = escape.columnName('description');

		const roleTable = escape.tableName('role');
		const roleScopeTable = escape.tableName('role_scope');
		const roleSlug = escape.columnName('slug');
		const roleType = escape.columnName('roleType');
		const systemRole = escape.columnName('systemRole');
		const mappedRoleSlug = escape.columnName('roleSlug');
		const mappedScopeSlug = escape.columnName('scopeSlug');

		for (const scope of PROMOTION_SETUP_SCOPES) {
			await runQuery(
				`INSERT INTO ${scopeTable} (${scopeSlug}, ${displayName}, ${description})
				 VALUES (:slug, :displayName, NULL)
				 ON CONFLICT (${scopeSlug}) DO NOTHING`,
				// Two parameters: Postgres rejects one parameter for columns of different types.
				{ slug: scope, displayName: scope },
			);

			// systemRole is bound as a parameter so the driver renders the boolean the
			// way each engine expects (Postgres `false` vs SQLite `0`).
			await runQuery(
				`INSERT INTO ${roleScopeTable} (${mappedRoleSlug}, ${mappedScopeSlug})
				 SELECT role.${roleSlug}, :scope
				 FROM ${roleTable} role
				 WHERE role.${roleType} = 'global'
				   AND role.${systemRole} = :isSystemRole
				   AND EXISTS (
				     SELECT 1 FROM ${roleScopeTable} granted
				     WHERE granted.${mappedRoleSlug} = role.${roleSlug}
				       AND granted.${mappedScopeSlug} = 'sourceControl:manage'
				   )
				 ON CONFLICT (${mappedRoleSlug}, ${mappedScopeSlug}) DO NOTHING`,
				{ scope, isSystemRole: false },
			);
		}
	}
}
