import type { MigrationContext, ReversibleMigration } from '../migration-types';

export class DeleteExecutionLimitSettingsRow1796979185510 implements ReversibleMigration {
	async up({ escape, runQuery }: MigrationContext) {
		await runQuery(
			`DELETE FROM ${escape.tableName('settings')} WHERE ${escape.columnName('key')} = 'features.executionLimits'`,
		);
	}

	async down({ escape, runQuery }: MigrationContext) {
		const key = escape.columnName('key');
		// Adds an empty row. Keys that up() deleted, for example defaultProjectMaxExecutions, are not restored.
		await runQuery(
			`INSERT INTO ${escape.tableName('settings')} (${key}, ${escape.columnName('value')}, ${escape.columnName('loadOnStartup')}) VALUES ('features.executionLimits', '{}', false) ON CONFLICT (${key}) DO NOTHING`,
		);
	}
}
