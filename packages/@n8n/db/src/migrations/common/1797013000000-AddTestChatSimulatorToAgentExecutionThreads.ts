import type { MigrationContext, ReversibleMigration } from '../migration-types';

/**
 * Safe testing: save the simulator of a test chat when it starts, so every later turn uses it,
 * also on another main and after a restart. Plain ALTER TABLE on both dialects, because
 * recreating the table on SQLite would cascade-delete its agent_execution rows.
 */
export class AddTestChatSimulatorToAgentExecutionThreads1797013000000
	implements ReversibleMigration
{
	async up({ runQuery, escape, isPostgres }: MigrationContext) {
		const threads = escape.tableName('agent_execution_threads');
		const simulator = escape.columnName('testChatSimulator');

		await runQuery(
			`ALTER TABLE ${threads} ADD COLUMN ${simulator} ${isPostgres ? 'json' : 'TEXT'}`,
		);
		if (isPostgres) {
			await runQuery(
				`COMMENT ON COLUMN ${threads}.${simulator} IS 'Simulator of a test chat and its AI Gym providers, set when the test chat starts'`,
			);
		}
	}

	async down({ runQuery, escape }: MigrationContext) {
		// Loses the saved simulator of each test chat. Its next turn uses the default simulator.
		await runQuery(
			`ALTER TABLE ${escape.tableName('agent_execution_threads')} DROP COLUMN ${escape.columnName('testChatSimulator')}`,
		);
	}
}
