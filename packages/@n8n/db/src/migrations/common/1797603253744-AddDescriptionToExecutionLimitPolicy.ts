import type { MigrationContext, ReversibleMigration } from '../migration-types';

export class AddDescriptionToExecutionLimitPolicy1797603253744 implements ReversibleMigration {
	async up({ escape, runQuery, isPostgres }: MigrationContext) {
		const tableName = escape.tableName('execution_limit_policy');
		const description = escape.columnName('description');

		await runQuery(`ALTER TABLE ${tableName} ADD COLUMN ${description} VARCHAR(255)`);

		if (isPostgres) {
			await runQuery(
				`COMMENT ON COLUMN ${tableName}.${description} IS 'Optional text that describes a named policy. NULL when the policy has no description'`,
			);
		}
	}

	async down({ escape, runQuery }: MigrationContext) {
		const tableName = escape.tableName('execution_limit_policy');

		// Drops the description of each policy.
		await runQuery(`ALTER TABLE ${tableName} DROP COLUMN ${escape.columnName('description')}`);
	}
}
