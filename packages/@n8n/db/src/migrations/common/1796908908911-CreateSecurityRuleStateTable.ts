import type { MigrationContext, ReversibleMigration } from '../migration-types';

const STATE_TABLE = 'security_rule_state';
const AFFECTED_TABLE = 'security_rule_affected_workflow';

// Inlined on purpose: a migration must not import live enums from other packages.
const DECISIONS = ['resolved', 'kept'];
const OVERRIDES = ['resolved'];

/**
 * Persists the decisions of the Security Center startup rules. `security_rule_state` holds one
 * row per rule; a rule with a row never runs again. Its key is the rule id from code, so the
 * table holds a few rows only and needs no index on `overriddenById`.
 * `security_rule_affected_workflow` holds one row per rule x workflow that uses the rule's node.
 * A save listener keeps it current, so the rows go with their workflow and their rule.
 */
export class CreateSecurityRuleStateTable1796908908911 implements ReversibleMigration {
	async up(context: MigrationContext) {
		await this.createStateTable(context);
		await this.createAffectedWorkflowTable(context);
	}

	async down({ schemaBuilder: { dropTable } }: MigrationContext) {
		// Loses the stored decisions. The rules run again after the next `up()`.
		await dropTable(AFFECTED_TABLE);
		await dropTable(STATE_TABLE);
	}

	private async createStateTable({ schemaBuilder: { createTable, column } }: MigrationContext) {
		await createTable(STATE_TABLE)
			.withColumns(
				column('ruleId')
					.varchar(128)
					.primary.comment('Id of the security rule. Comes from code, not generated.'),
				column('ranAt').timestampTimezone().notNull.comment('When the startup rule ran.'),
				column('scannedAt')
					.timestampTimezone()
					.notNull.comment(
						'When a scan last replaced the affected workflows: the startup run or a refresh.',
					),
				column('decision')
					.varchar(16)
					.notNull.withEnumCheck(DECISIONS)
					.comment(
						'SecurityRuleDecision enum: "resolved" when nothing needed a fix, "kept" when a fix is needed.',
					),
				column('override')
					.varchar(16)
					.withEnumCheck(OVERRIDES)
					.comment(
						'SecurityRuleOverride enum: "resolved" after an owner ran the fix. NULL before.',
					),
				column('overriddenById').uuid.comment(
					'Who ran the fix. NULL before the fix, or after that user was deleted.',
				),
				column('overriddenAt').timestampTimezone().comment('When the fix ran. NULL before.'),
			)
			.withTimestamps.withForeignKey('overriddenById', {
				tableName: 'user',
				columnName: 'id',
				onDelete: 'SET NULL',
			});
	}

	private async createAffectedWorkflowTable({
		schemaBuilder: { createTable, column },
	}: MigrationContext) {
		await createTable(AFFECTED_TABLE)
			.withColumns(column('ruleId').varchar(128).primary, column('workflowId').varchar(36).primary)
			// The composite key indexes `ruleId`. The cascade delete from a workflow needs its own.
			.withTimestamps.withIndexOn(['workflowId'])
			.withForeignKey('ruleId', {
				tableName: STATE_TABLE,
				columnName: 'ruleId',
				onDelete: 'CASCADE',
			})
			.withForeignKey('workflowId', {
				tableName: 'workflow_entity',
				columnName: 'id',
				onDelete: 'CASCADE',
			});
	}
}
