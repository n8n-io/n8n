import type { MigrationContext, ReversibleMigration } from '../migration-types';

/**
 * Adds the sign-in setting of an app. NULL means visitors sign in with n8n.
 * Raw `ADD COLUMN` for a nullable column, so SQLite does not rebuild `app`,
 * which other tables reference.
 */
export class AddAuthToApp1796038278290 implements ReversibleMigration {
	async up({ escape, runQuery, isPostgres }: MigrationContext) {
		const tableName = escape.tableName('app');
		const columnName = escape.columnName('auth');
		await runQuery(
			`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${isPostgres ? 'json' : 'text'}`,
		);
		if (isPostgres) {
			await runQuery(
				`COMMENT ON COLUMN ${tableName}.${columnName} IS 'Sign-in provider of the app: NULL for n8n, or an OIDC config with an encrypted client secret'`,
			);
		}
	}

	// Loses the OIDC settings of each app. Its visitors sign in with n8n again.
	async down({ escape, runQuery }: MigrationContext) {
		await runQuery(
			`ALTER TABLE ${escape.tableName('app')} DROP COLUMN ${escape.columnName('auth')}`,
		);
	}
}
