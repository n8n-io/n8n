import type { MigrationContext, ReversibleMigration } from '../migration-types';

const TABLE = 'security_rule_state';

// Inlined on purpose: a migration must not import live enums from other packages.
const DECISIONS = ['resolved', 'kept'];

/**
 * Persists the decisions of the startup security rules: one row per rule. A rule with a row never
 * runs again. Its key is the rule id from code, so the table holds a few rows only.
 */
export class CreateSecurityRuleStateTable1796908908911 implements ReversibleMigration {
	async up({ schemaBuilder: { createTable, column } }: MigrationContext) {
		await createTable(TABLE).withColumns(
			column('ruleId')
				.varchar(128)
				.primary.comment('Id of the security rule. Comes from code, not generated.'),
			column('ranAt').timestampTimezone().notNull.comment('When the startup rule ran.'),
			column('decision')
				.varchar(16)
				.notNull.withEnumCheck(DECISIONS)
				.comment(
					'SecurityRuleDecision enum: "resolved" when no workflow uses the node, so n8n disables it. "kept" when workflows use it, so n8n blocks changes to it.',
				),
		).withTimestamps;
	}

	async down({ schemaBuilder: { dropTable } }: MigrationContext) {
		// Loses the stored decisions. The rules run again after the next `up()`.
		await dropTable(TABLE);
	}
}
