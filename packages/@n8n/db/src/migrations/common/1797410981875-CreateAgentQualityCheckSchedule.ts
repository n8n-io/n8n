import type { MigrationContext, ReversibleMigration } from '../migration-types';

const SCHEDULE_TABLE = 'agent_quality_check_schedule';
const COMPARISON_TABLE = 'agent_model_comparison';
const AGENTS_TABLE = 'agents';
const USER_TABLE = 'user';

/**
 * The schedule of the quality checks of an agent. A check replays the gold cases on the models that the
 * user tried, under a spend cap. A comparison also stores what started it and its cap. No release
 * contains these columns: the feature is behind a flag.
 */
export class CreateAgentQualityCheckSchedule1797410981875 implements ReversibleMigration {
	async up({ schemaBuilder: { createTable, addColumns, column } }: MigrationContext) {
		await createTable(SCHEDULE_TABLE)
			.withColumns(
				column('agentId').varchar(36).primary,
				column('projectId').varchar(36).notNull,
				column('cadence')
					.varchar(16)
					.notNull.withEnumCheck(['disabled', 'weekly', 'monthly'])
					.comment('disabled, weekly or monthly. Disabled keeps the settings and has no job'),
				column('spendCapUsd').double.notNull.comment('A check starts no run above this cost'),
				column('runAsUserId').uuid.comment(
					'The user who saved the schedule. Checks run as this user',
				),
				column('baseline').json.notNull.comment('Model and credential of the agent at the save'),
				column('models').json.notNull.comment('The candidate models, copied at the save'),
				column('repeats').int.notNull,
				column('lastComparisonId').uuid.comment('The comparison of the last check that started'),
				column('lastRunAt').timestampTimezone(),
				column('lastOutcome').varchar(32).comment('started, or why the last check did not start'),
				column('lastError').text,
			)
			.withForeignKey('agentId', { tableName: AGENTS_TABLE, columnName: 'id', onDelete: 'CASCADE' })
			.withForeignKey('runAsUserId', {
				tableName: USER_TABLE,
				columnName: 'id',
				onDelete: 'SET NULL',
			}).withTimestamps;

		await addColumns(
			COMPARISON_TABLE,
			[
				column('trigger')
					.varchar(16)
					.notNull.default("'manual'")
					.comment('manual, or schedule for a scheduled quality check'),
				column('spendCapUsd').double.comment('The cap of a scheduled check. NULL for a manual one'),
			],
			{ recreatesOnSqlite: true },
		);
	}

	async down({ schemaBuilder: { dropTable, dropColumns } }: MigrationContext) {
		await dropColumns(COMPARISON_TABLE, ['trigger', 'spendCapUsd'], { recreatesOnSqlite: true });
		await dropTable(SCHEDULE_TABLE);
	}
}
