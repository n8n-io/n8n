import type { MigrationContext, ReversibleMigration } from '../migration-types';

/**
 * Records who started an execution, so that execution lists can show it without
 * reading the execution data.
 *
 * No foreign keys:
 * - `startedByAgentId` must keep the ID after the agent is deleted. The lists then show
 *   "Deleted agent", not nothing.
 * - A foreign key on this large table needs an index for each column, and Postgres
 *   scans the table to validate it. A deleted user shows as no one.
 */
export class AddStartedByToExecutionEntity1796298190231 implements ReversibleMigration {
	async up({ escape, runQuery, isPostgres }: MigrationContext) {
		const tableName = escape.tableName('execution_entity');
		const startedByAgentId = escape.columnName('startedByAgentId');
		const startedByUserId = escape.columnName('startedByUserId');

		// Not the addColumns DSL, which recreates this large table on SQLite.
		await runQuery(
			`ALTER TABLE ${tableName} ADD COLUMN ${startedByAgentId} VARCHAR(36) DEFAULT NULL`,
		);
		await runQuery(
			`ALTER TABLE ${tableName} ADD COLUMN ${startedByUserId} ${isPostgres ? 'UUID' : 'VARCHAR(36)'} DEFAULT NULL`,
		);

		// SQLite has no column comments.
		if (isPostgres) {
			await runQuery(
				`COMMENT ON COLUMN ${tableName}.${startedByAgentId} IS 'ID of the agent whose workflow tool started this execution. Kept after the agent is deleted.'`,
			);
			await runQuery(
				`COMMENT ON COLUMN ${tableName}.${startedByUserId} IS 'ID of the user who started this manual execution. Null for every other mode.'`,
			);
		}
	}

	async down({ escape, runQuery }: MigrationContext) {
		const tableName = escape.tableName('execution_entity');

		// Loses the attribution of existing executions. The lists then show no one for them.
		await runQuery(`ALTER TABLE ${tableName} DROP COLUMN ${escape.columnName('startedByUserId')}`);
		await runQuery(`ALTER TABLE ${tableName} DROP COLUMN ${escape.columnName('startedByAgentId')}`);
	}
}
