import type { MigrationContext, ReversibleMigration } from '../migration-types';

/**
 * A run keeps the goal that it was judged against. The comparison saves the goal when it starts, so a
 * later edit of the goal of the gold case does not change the reports or the replays of the
 * comparison. Existing runs get NULL: their reports use the current goal of the gold case.
 * Raw `ALTER TABLE` keeps SQLite from rebuilding `agent_model_comparison_run`.
 */
export class AddGoalToAgentModelComparisonRun1797880000000 implements ReversibleMigration {
	async up({ escape, runQuery, isPostgres }: MigrationContext) {
		const tableName = escape.tableName('agent_model_comparison_run');
		const columnName = escape.columnName('goal');

		await runQuery(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} TEXT`);
		if (isPostgres) {
			await runQuery(
				`COMMENT ON COLUMN ${tableName}.${columnName} IS 'The goal the run was judged against, saved when the comparison started'`,
			);
		}
	}

	async down({ escape, runQuery }: MigrationContext) {
		await runQuery(
			`ALTER TABLE ${escape.tableName('agent_model_comparison_run')} DROP COLUMN ${escape.columnName('goal')}`,
		);
	}
}
