import type { MigrationContext, ReversibleMigration } from '../migration-types';

const taskTables = ['agent_task_definition', 'agent_task_snapshot'];

export class AddOneTimeAgentTasks1797325146000 implements ReversibleMigration {
	async up({
		schemaBuilder: { createTable, column, dropNotNull, addColumns },
		isSqlite,
		escape,
		runQuery,
	}: MigrationContext) {
		for (const table of taskTables) {
			await dropNotNull(table, 'cronExpression', { recreatesOnSqlite: true });
			// Use native ALTER TABLE on SQLite to avoid a second table rebuild.
			if (isSqlite) {
				await runQuery(
					`ALTER TABLE ${escape.tableName(table)} ADD COLUMN ${escape.columnName('runAt')} varchar(24)`,
				);
			} else {
				await addColumns(
					table,
					[column('runAt').varchar(24).comment('One-time schedule in UTC ISO 8601 format')],
					{ recreatesOnSqlite: true },
				);
			}
		}

		await createTable('agent_task_claim')
			.withColumns(
				column('agentId').varchar(36).primary,
				column('taskId').varchar(32).primary,
				column('runAt').varchar(24).primary.comment('One-time schedule in UTC ISO 8601 format'),
				column('lastRunAt').varchar(24).notNull.comment('Dispatch time in UTC ISO 8601 format'),
			)
			.withForeignKey('agentId', { tableName: 'agents', columnName: 'id', onDelete: 'CASCADE' });
	}

	async down({ schemaBuilder: { addNotNull, dropTable }, escape, runQuery }: MigrationContext) {
		// Restore the constraint first. Rollback must fail if one-time schedules still exist.
		for (const table of taskTables) {
			await addNotNull(table, 'cronExpression', { recreatesOnSqlite: true });
			await runQuery(
				`ALTER TABLE ${escape.tableName(table)} DROP COLUMN ${escape.columnName('runAt')}`,
			);
		}
		await dropTable('agent_task_claim');
	}
}
