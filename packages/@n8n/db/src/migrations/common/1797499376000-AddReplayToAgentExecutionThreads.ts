import type { MigrationContext, ReversibleMigration } from '../migration-types';

/**
 * Mark the threads that a model comparison replays, so the Sessions list can leave them out. Plain
 * ALTER TABLE on both dialects, because recreating the table on SQLite would cascade-delete its
 * agent_execution rows.
 */
export class AddReplayToAgentExecutionThreads1797499376000 implements ReversibleMigration {
	async up({ runQuery, escape, isPostgres }: MigrationContext) {
		const threads = escape.tableName('agent_execution_threads');
		const isReplay = escape.columnName('isReplay');

		await runQuery(`ALTER TABLE ${threads} ADD COLUMN ${isReplay} boolean NOT NULL DEFAULT false`);
		if (isPostgres) {
			await runQuery(
				`COMMENT ON COLUMN ${threads}.${isReplay} IS 'True for a session that a model comparison replayed.'`,
			);
		}
	}

	async down({ runQuery, escape }: MigrationContext) {
		// A revert only drops the marker. The replay sessions stay as plain preview chats.
		await runQuery(
			`ALTER TABLE ${escape.tableName('agent_execution_threads')} DROP COLUMN ${escape.columnName('isReplay')}`,
		);
	}
}
