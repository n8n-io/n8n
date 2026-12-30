import type { MigrationContext, ReversibleMigration } from '../migration-types';

export class AddBundleFileNameToExecutionEntity1798591350383 implements ReversibleMigration {
	async up({ escape, runQuery }: MigrationContext) {
		const executionEntity = escape.tableName('execution_entity');
		const bundleFileName = escape.columnName('bundleFileName');

		await runQuery(
			`ALTER TABLE ${executionEntity} ADD COLUMN ${bundleFileName} VARCHAR(32) NOT NULL DEFAULT 'bundle.json'`,
		);
	}

	async down({ escape, runQuery }: MigrationContext) {
		const executionEntity = escape.tableName('execution_entity');
		const bundleFileName = escape.columnName('bundleFileName');

		// Executions saved after `up()` lose the link to their data, because older versions only read `bundle.json`.
		await runQuery(`ALTER TABLE ${executionEntity} DROP COLUMN ${bundleFileName}`);
	}
}
