import type { MigrationContext, ReversibleMigration } from '../migration-types';

/**
 * Safe testing: mark a test chat when it first gets a simulated world, so that only a chat that
 * had a world gets the lost-world message, also on another main and after a restart. Plain
 * ALTER TABLE on both dialects, because recreating the table on SQLite would cascade-delete its
 * agent_execution rows.
 */
export class AddTestChatHadWorldToAgentExecutionThreads1797944530493
	implements ReversibleMigration
{
	async up({ runQuery, escape, isPostgres }: MigrationContext) {
		const threads = escape.tableName('agent_execution_threads');
		const hadWorld = escape.columnName('testChatHadWorld');

		await runQuery(`ALTER TABLE ${threads} ADD COLUMN ${hadWorld} boolean NOT NULL DEFAULT false`);
		if (isPostgres) {
			await runQuery(
				`COMMENT ON COLUMN ${threads}.${hadWorld} IS 'True after a test chat had a simulated world. Only such a chat can lose its world.'`,
			);
		}
	}

	async down({ runQuery, escape }: MigrationContext) {
		// Loses the mark. A test chat then shows no lost-world message until its next world opens.
		await runQuery(
			`ALTER TABLE ${escape.tableName('agent_execution_threads')} DROP COLUMN ${escape.columnName('testChatHadWorld')}`,
		);
	}
}
