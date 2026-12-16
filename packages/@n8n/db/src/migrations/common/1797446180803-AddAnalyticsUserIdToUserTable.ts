import type { MigrationContext, ReversibleMigration } from '../migration-types';

/**
 * The analytics user id of a person: one lowercase UUIDv7 that every analytics
 * tool uses. The resolver writes it once, so the column is nullable, and a
 * partial UNIQUE index covers only the set values.
 *
 * The column is added with raw SQL, so SQLite never rebuilds `user`. The
 * unique index is a separate statement because SQLite cannot add a UNIQUE
 * column.
 */
export class AddAnalyticsUserIdToUserTable1797446180803 implements ReversibleMigration {
	async up({ escape, runQuery, isPostgres }: MigrationContext) {
		const table = escape.tableName('user');
		const column = escape.columnName('analyticsUserId');
		const index = escape.indexName('user_analytics_user_id');
		const type = isPostgres ? 'UUID' : 'VARCHAR(36)';

		await runQuery(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
		await runQuery(
			`CREATE UNIQUE INDEX ${index} ON ${table} (${column}) WHERE ${column} IS NOT NULL`,
		);
	}

	async down({ escape, runQuery }: MigrationContext) {
		const table = escape.tableName('user');
		const column = escape.columnName('analyticsUserId');
		const index = escape.indexName('user_analytics_user_id');

		await runQuery(`DROP INDEX ${index}`);
		await runQuery(`ALTER TABLE ${table} DROP COLUMN ${column}`);
	}
}
