import type { MigrationContext, ReversibleMigration } from '../migration-types';

/**
 * Preview: mark the session that tests a schedule, so it takes no further messages.
 * Plain ALTER TABLE on both dialects, because recreating the table on SQLite would
 * cascade-delete its agent_execution rows.
 */
export class AddTestTaskIdToAgentExecutionThreads1796396410000 implements ReversibleMigration {
	async up({ runQuery, escape, isPostgres }: MigrationContext) {
		const threads = escape.tableName('agent_execution_threads');
		const testTaskId = escape.columnName('testTaskId');

		await runQuery(`ALTER TABLE ${threads} ADD COLUMN ${testTaskId} VARCHAR(32)`);
		if (isPostgres) {
			await runQuery(
				`COMMENT ON COLUMN ${threads}.${testTaskId} IS 'Task that this Preview session tests. The session takes no further messages. Not an FK: the test stays read-only after the task is deleted'`,
			);
		}
	}

	async down({ escape, runQuery }: MigrationContext) {
		await runQuery(
			`ALTER TABLE ${escape.tableName('agent_execution_threads')} DROP COLUMN ${escape.columnName('testTaskId')}`,
		);
	}
}
