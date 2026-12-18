import type { MigrationContext, ReversibleMigration } from '../migration-types';

/**
 * A gold case is `manual` when a user marked the session, and `automatic` when n8n picked it.
 * Raw `ALTER TABLE` keeps SQLite from rebuilding `agent_gold_case`: a rebuild would cascade into
 * the comparison runs and recordings that reference it.
 */
export class AddSourceToAgentGoldCase1797596629170 implements ReversibleMigration {
	async up({ escape, runQuery, isPostgres, tablePrefix }: MigrationContext) {
		const tableName = escape.tableName('agent_gold_case');
		const columnName = escape.columnName('source');
		// Named like the DSL's withEnumCheck() so a later migration can target it.
		const checkName = escape.columnName(`CHK_${tablePrefix}agent_gold_case_source`);

		await runQuery(
			`ALTER TABLE ${tableName} ADD COLUMN ${columnName} VARCHAR(16) NOT NULL DEFAULT 'manual' CONSTRAINT ${checkName} CHECK (${columnName} IN ('manual', 'automatic'))`,
		);
		if (isPostgres) {
			await runQuery(
				`COMMENT ON COLUMN ${tableName}.${columnName} IS 'manual: a user marked the session. automatic: n8n picked it'`,
			);
		}
	}

	async down({ escape, runQuery }: MigrationContext) {
		// The CHECK belongs to the column, so both databases drop it with the column.
		await runQuery(
			`ALTER TABLE ${escape.tableName('agent_gold_case')} DROP COLUMN ${escape.columnName('source')}`,
		);
	}
}
