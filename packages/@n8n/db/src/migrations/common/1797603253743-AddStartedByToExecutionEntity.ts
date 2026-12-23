import type { MigrationContext, ReversibleMigration } from '../migration-types';

/**
 * Records the account that started an execution, so that execution lists can show
 * it without reading the execution data. The account is a person or the service
 * account of an agent.
 *
 * No foreign key: a foreign key on this large table needs an index, and Postgres
 * scans the table to validate it. When the account is deleted, the ID stays and
 * the lists show "Deleted account".
 */
export class AddStartedByToExecutionEntity1797603253743 implements ReversibleMigration {
	async up({ escape, runQuery, isPostgres }: MigrationContext) {
		const tableName = escape.tableName('execution_entity');
		const startedById = escape.columnName('startedById');

		// Not the addColumns DSL, which recreates this large table on SQLite.
		await runQuery(
			`ALTER TABLE ${tableName} ADD COLUMN ${startedById} ${isPostgres ? 'UUID' : 'VARCHAR(36)'} DEFAULT NULL`,
		);

		// SQLite has no column comments.
		if (isPostgres) {
			await runQuery(
				`COMMENT ON COLUMN ${tableName}.${startedById} IS 'ID of the account (person or agent service account) that started this execution. Kept after the account is deleted.'`,
			);
		}
	}

	async down({ escape, runQuery }: MigrationContext) {
		const tableName = escape.tableName('execution_entity');

		// Loses the attribution of existing executions. The lists then show no one for them.
		await runQuery(`ALTER TABLE ${tableName} DROP COLUMN ${escape.columnName('startedById')}`);
	}
}
