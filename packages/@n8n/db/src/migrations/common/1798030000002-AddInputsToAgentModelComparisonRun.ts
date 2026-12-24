import type { MigrationContext, ReversibleMigration } from '../migration-types';

/**
 * A run keeps the goal that it was judged against and the user messages that it was given. The
 * comparison saves both when it starts, so a later edit of the goal or a later turn of the chat of the
 * gold case does not change the reports or the replays of the comparison. Existing runs get the goal
 * and the user messages that their gold case has now: they are the nearest known values, and a later
 * edit then does not change them either. A run whose gold case is gone keeps NULL. A run whose gold
 * case has no goal keeps a NULL goal, and its report uses the current goal of the gold case.
 * Raw `ALTER TABLE` keeps SQLite from rebuilding `agent_model_comparison_run`.
 */
export class AddInputsToAgentModelComparisonRun1798030000002 implements ReversibleMigration {
	async up({ escape, runQuery, isPostgres }: MigrationContext) {
		const tableName = escape.tableName('agent_model_comparison_run');
		const goal = escape.columnName('goal');
		const userMessages = escape.columnName('userMessages');
		const goldCaseTable = escape.tableName('agent_gold_case');
		const goldCaseId = escape.columnName('goldCaseId');
		const id = escape.columnName('id');

		await runQuery(`ALTER TABLE ${tableName} ADD COLUMN ${goal} TEXT`);
		// The same type as `agent_gold_case.userMessages`: JSON on Postgres, TEXT on SQLite.
		await runQuery(
			`ALTER TABLE ${tableName} ADD COLUMN ${userMessages} ${isPostgres ? 'JSON' : 'TEXT'}`,
		);
		if (isPostgres) {
			await runQuery(
				`COMMENT ON COLUMN ${tableName}.${goal} IS 'The goal the run was judged against, saved when the comparison started'`,
			);
			await runQuery(
				`COMMENT ON COLUMN ${tableName}.${userMessages} IS 'The user messages the run was given, saved when the comparison started'`,
			);
		}
		const fromGoldCase = (column: string) =>
			`(SELECT ${goldCaseTable}.${column} FROM ${goldCaseTable} WHERE ${goldCaseTable}.${id} = ${tableName}.${goldCaseId})`;
		await runQuery(
			`UPDATE ${tableName} SET ${goal} = ${fromGoldCase(goal)}, ${userMessages} = ${fromGoldCase(userMessages)} WHERE ${tableName}.${goldCaseId} IS NOT NULL`,
		);
	}

	async down({ escape, runQuery }: MigrationContext) {
		const tableName = escape.tableName('agent_model_comparison_run');
		await runQuery(`ALTER TABLE ${tableName} DROP COLUMN ${escape.columnName('userMessages')}`);
		await runQuery(`ALTER TABLE ${tableName} DROP COLUMN ${escape.columnName('goal')}`);
	}
}
