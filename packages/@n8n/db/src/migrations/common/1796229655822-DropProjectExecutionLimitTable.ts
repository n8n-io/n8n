import type { MigrationContext, ReversibleMigration } from '../migration-types';

const TABLE = 'project_execution_limit';

/** Execution limit policies replace the limit of one project. */
export class DropProjectExecutionLimitTable1796229655822 implements ReversibleMigration {
	async up({ schemaBuilder: { dropTable } }: MigrationContext) {
		// n8n 3.5 writes rows only from the default limit of new projects. They are not converted.
		await dropTable(TABLE);
	}

	async down({ schemaBuilder: { createTable, column }, escape, tablePrefix }: MigrationContext) {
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
			.withCheck(
				`CHK_${tablePrefix}${TABLE}_max_executions_positive`,
				`${escape.columnName('maxExecutions')} > 0`,
			).withTimestamps;
	}
}
