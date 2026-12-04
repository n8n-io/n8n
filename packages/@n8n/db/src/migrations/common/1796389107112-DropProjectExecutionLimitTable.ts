import type { MigrationContext, ReversibleMigration } from '../migration-types';

const TABLE = 'project_execution_limit';

/**
 * Execution limit policies replace this table, and no code reads or writes it.
 *
 * The rows are not converted. Releases from 2.49.0 contain the table, but only an
 * instance that enables the `execution-limits` module, which is not a default
 * module, and has its licence can have rows. The switch to policies stopped the
 * limit check from reading this table, so a row sets no limit before this drop.
 * The drop ships at least one release after that switch.
 *
 * The `down` creates the table again with no rows. It does not restore the
 * deleted rows.
 */
export class DropProjectExecutionLimitTable1796389107112 implements ReversibleMigration {
	async up({ schemaBuilder: { dropTable } }: MigrationContext) {
		await dropTable(TABLE);
	}

	// Loses the rows: the table comes back empty.
	async down({ schemaBuilder: { createTable, column }, tablePrefix }: MigrationContext) {
		await createTable(TABLE)
			.withColumns(
				column('projectId').varchar(36).primary,
				column('maxExecutions').int.notNull.comment(
					'Maximum number of executions for the project in one period. The instance setting features.executionLimits sets the period',
				),
			)
			.withForeignKey('projectId', {
				tableName: 'project',
				columnName: 'id',
				onDelete: 'CASCADE',
				name: `FK_${tablePrefix}${TABLE}_projectId`,
			})
			.withCheck(`CHK_${tablePrefix}${TABLE}_max_executions_positive`, '"maxExecutions" > 0')
			.withTimestamps;
	}
}
