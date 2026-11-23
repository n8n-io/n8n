import type { MigrationContext, ReversibleMigration } from '../migration-types';

/**
 * The PostHog distinct id of a person. The resolver writes it once, so the
 * column is nullable and UNIQUE.
 *
 * The column is added with raw SQL, so SQLite never rebuilds `user`. The
 * unique index is a separate statement because SQLite cannot add a UNIQUE
 * column.
 */
export class AddAnalyticsDistinctIdToUserTable1795100000000 implements ReversibleMigration {
	async up({ escape, runQuery }: MigrationContext) {
		const table = escape.tableName('user');
		const column = escape.columnName('analyticsDistinctId');
		const index = escape.indexName('analyticsDistinctId');

		await runQuery(`ALTER TABLE ${table} ADD COLUMN ${column} VARCHAR(36)`);
		await runQuery(`CREATE UNIQUE INDEX ${index} ON ${table} (${column})`);
	}

	async down({ escape, runQuery }: MigrationContext) {
		const table = escape.tableName('user');
		const column = escape.columnName('analyticsDistinctId');
		const index = escape.indexName('analyticsDistinctId');

		await runQuery(`DROP INDEX ${index}`);
		await runQuery(`ALTER TABLE ${table} DROP COLUMN ${column}`);
	}
}
