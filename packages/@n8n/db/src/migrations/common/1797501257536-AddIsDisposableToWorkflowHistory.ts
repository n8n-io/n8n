import type { MigrationContext, ReversibleMigration } from '../migration-types';

const COLUMN_COMMENT =
	'True for a version that a tool saved and no person has kept since, by naming it. Pruning and compaction may remove it even if it has a name';

/** Raw `ALTER TABLE ADD COLUMN`: the DSL recreates the table on SQLite, and the table has incoming CASCADE keys. */
export class AddIsDisposableToWorkflowHistory1797501257536 implements ReversibleMigration {
	async up({ escape, runQuery, isPostgres, tablePrefix }: MigrationContext) {
		const tableName = escape.tableName('workflow_history');
		const columnName = escape.columnName('isDisposable');
		const columnDefinition = `${columnName} BOOLEAN NOT NULL DEFAULT FALSE`;

		if (isPostgres) {
			await runQuery(`ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS ${columnDefinition}`);
			await runQuery(`COMMENT ON COLUMN ${tableName}.${columnName} IS '${COLUMN_COMMENT}'`);
		} else {
			const existing = await runQuery<unknown[]>(
				"SELECT 1 FROM pragma_table_info(:table) WHERE name = 'isDisposable'",
				{ table: `${tablePrefix}workflow_history` },
			);
			if (existing.length === 0) {
				await runQuery(`ALTER TABLE ${tableName} ADD COLUMN ${columnDefinition}`);
			}
		}
	}

	/** Keeps the column on SQLite, which `up` then reuses: there `DROP COLUMN` rewrites every row in one transaction. */
	async down({ escape, runQuery, isPostgres }: MigrationContext) {
		if (isPostgres) {
			await runQuery(
				`ALTER TABLE ${escape.tableName('workflow_history')} DROP COLUMN IF EXISTS ${escape.columnName('isDisposable')}`,
			);
		}
	}
}
