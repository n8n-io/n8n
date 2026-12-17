import type { MigrationContext, ReversibleMigration } from '../migration-types';

const COLUMN_COMMENT =
	'True for a version saved over MCP and not named by a person since. Pruning ignores the name of such a version';

/** Raw `ALTER TABLE ADD COLUMN`: the DSL recreates the table on SQLite, and the table has incoming CASCADE keys. */
export class AddIsMcpVersionToWorkflowHistory1797501257536 implements ReversibleMigration {
	async up({ escape, runQuery, isPostgres, tablePrefix }: MigrationContext) {
		const tableName = escape.tableName('workflow_history');
		const columnName = escape.columnName('isMcpVersion');
		const columnDefinition = `${columnName} BOOLEAN NOT NULL DEFAULT FALSE`;

		if (isPostgres) {
			await runQuery(`ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS ${columnDefinition}`);
			await runQuery(`COMMENT ON COLUMN ${tableName}.${columnName} IS '${COLUMN_COMMENT}'`);
		} else {
			const existing = await runQuery<unknown[]>(
				"SELECT 1 FROM pragma_table_info(:table) WHERE name = 'isMcpVersion'",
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
				`ALTER TABLE ${escape.tableName('workflow_history')} DROP COLUMN IF EXISTS ${escape.columnName('isMcpVersion')}`,
			);
		}
	}
}
