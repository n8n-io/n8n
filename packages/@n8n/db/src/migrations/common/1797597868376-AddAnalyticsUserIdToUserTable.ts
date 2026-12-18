import type { MigrationContext, ReversibleMigration } from '../migration-types';

/**
 * Adds the analytics user id of a person: one lowercase UUIDv7 that PostHog and
 * the cloud dashboard share. The application writes it once, on first use, so
 * the column is nullable and the migration does not fill it. A partial unique
 * index covers only the set values.
 *
 * The column is added with raw SQL, so SQLite does not rebuild `user`. Many
 * tables refer to `user` with `ON DELETE CASCADE`, and a rebuild would delete
 * their rows. The unique index is a separate statement because SQLite cannot
 * add a UNIQUE column.
 */
export class AddAnalyticsUserIdToUserTable1797597868376 implements ReversibleMigration {
	async up({ escape, runQuery, isPostgres }: MigrationContext) {
		const table = escape.tableName('user');
		const column = escape.columnName('analyticsUserId');
		const index = escape.indexName('user_analytics_user_id');

		await runQuery(
			`ALTER TABLE ${table} ADD COLUMN ${column} ${isPostgres ? 'UUID' : 'VARCHAR(36)'}`,
		);
		await runQuery(
			`CREATE UNIQUE INDEX ${index} ON ${table} (${column}) WHERE ${column} IS NOT NULL`,
		);

		if (isPostgres) {
			await runQuery(
				`COMMENT ON COLUMN ${table}.${column} IS ` +
					"'Analytics user id (lowercase UUIDv7) that PostHog and the cloud dashboard share. NULL until the application writes it on first use.'",
			);
		}
	}

	async down({ escape, runQuery }: MigrationContext) {
		const table = escape.tableName('user');
		const column = escape.columnName('analyticsUserId');
		const index = escape.indexName('user_analytics_user_id');

		// Loses the stored analytics user ids. After a new `up()`, cloud gets the
		// same ids from the dashboard again, but self-hosted mints new ids.
		await runQuery(`DROP INDEX ${index}`);
		await runQuery(`ALTER TABLE ${table} DROP COLUMN ${column}`);
	}
}
