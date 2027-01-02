import type { MigrationContext, ReversibleMigration } from '../migration-types';

// Other agent tables reference agents with ON DELETE CASCADE. The schema builder
// recreates the table on SQLite to add a column, which would delete their rows.
// Existing agents get false: the owner of each agent must opt in to collection.
export class AddCollectTracesToAgents1796216174853 implements ReversibleMigration {
	async up({ escape, runQuery }: MigrationContext) {
		await runQuery(
			`ALTER TABLE ${escape.tableName('agents')} ADD COLUMN ${escape.columnName('collectTraces')} BOOLEAN NOT NULL DEFAULT FALSE;`,
		);
	}

	// Loses the per-agent collection choice.
	async down({ escape, runQuery }: MigrationContext) {
		await runQuery(
			`ALTER TABLE ${escape.tableName('agents')} DROP COLUMN ${escape.columnName('collectTraces')};`,
		);
	}
}
