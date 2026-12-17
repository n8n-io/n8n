import type { MigrationContext, ReversibleMigration } from '../migration-types';

const TABLE = 'hardening_rule_state';

/**
 * Persists the scan results of the startup hardening rules: one row per rule. A rule with a row never
 * runs again. Its key is the rule id from code, so the table holds a few rows only.
 */
export class CreateHardeningRuleStateTable1797518783040 implements ReversibleMigration {
	async up({ schemaBuilder: { createTable, column } }: MigrationContext) {
		await createTable(TABLE).withColumns(
			column('ruleId')
				.varchar(128)
				.primary.comment('Id of the hardening rule. Comes from code, not generated.'),
			column('ranAt').timestampTimezone().notNull.comment('When the startup rule ran.'),
			column('scanResult').json.notNull.comment(
				'Result of the rule scan. Each rule defines its shape and validates it when it reads the row.',
			),
		).withTimestamps;
	}

	async down({ schemaBuilder: { dropTable } }: MigrationContext) {
		// Loses the stored scan results. The rules run again after the next `up()`.
		await dropTable(TABLE);
	}
}
