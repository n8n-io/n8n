import type { MigrationContext, ReversibleMigration } from '../migration-types';

export class AddLeaseRemovedAt1796828625594 implements ReversibleMigration {
	async up({ escape, runQuery, isPostgres }: MigrationContext) {
		const tableName = escape.tableName('lease');
		const removedAt = escape.columnName('removedAt');
		const timestamp = isPostgres ? 'timestamptz(3)' : 'datetime(3)';

		await runQuery(`ALTER TABLE ${tableName} ADD COLUMN ${removedAt} ${timestamp}`);

		if (isPostgres) {
			await runQuery(
				`COMMENT ON COLUMN ${tableName}.${removedAt} IS 'Time sync removed a lease that was still held; the holder''s release deletes the row'`,
			);
		}
	}

	async down({ escape, runQuery }: MigrationContext) {
		const tableName = escape.tableName('lease');

		// Drops the time sync removed each held lease.
		await runQuery(`ALTER TABLE ${tableName} DROP COLUMN ${escape.columnName('removedAt')}`);
	}
}
