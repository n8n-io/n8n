import type { MigrationContext, ReversibleMigration } from '../migration-types';

const GOLD_CASE_TABLE = 'agent_gold_case';
const COMPARISON_TABLE = 'agent_model_comparison';
const RUN_TABLE = 'agent_model_comparison_run';
const RECORDING_TABLE = 'agent_model_comparison_recording';
const AGENTS_TABLE = 'agents';
const USER_TABLE = 'user';

const COMPARISON_STATUSES = ['queued', 'running', 'completed', 'failed', 'cancelled'];
const STATUS_COMMENT = 'queued, running, completed, failed or cancelled';

/**
 * Gold cases (sessions that a user marked as good examples) and the model comparisons that replay them.
 * A run keeps the original session and a title, because the user can remove a gold case after a
 * comparison. The thread ids have no foreign key: sessions can be deleted while a gold case or a report
 * stays.
 */
export class CreateAgentGoldCaseAndComparisonTables1796802985408 implements ReversibleMigration {
	async up({ schemaBuilder: { createTable, column } }: MigrationContext) {
		await createTable(GOLD_CASE_TABLE)
			.withColumns(
				column('id').varchar(36).primary,
				column('agentId').varchar(36).notNull,
				column('threadId').varchar(128).notNull.comment('The original session of the gold case'),
				column('state')
					.varchar(16)
					.notNull.withEnumCheck(['gold', 'rejected'])
					.comment('Empty is no row. Rejected means that the user removed the gold case'),
				column('userMessages').json.notNull.comment('The user messages of the session, in order'),
				column('goal').text.comment('What the user wanted. Found at the first comparison'),
				column('createdBy').uuid,
			)
			.withUniqueConstraintOn(['agentId', 'threadId'])
			.withForeignKey('agentId', { tableName: AGENTS_TABLE, columnName: 'id', onDelete: 'CASCADE' })
			.withForeignKey('createdBy', {
				tableName: USER_TABLE,
				columnName: 'id',
				onDelete: 'SET NULL',
			}).withTimestamps;

		await createTable(COMPARISON_TABLE)
			.withColumns(
				column('id').varchar(36).primary,
				column('agentId').varchar(36).notNull,
				column('projectId').varchar(36).notNull,
				column('createdBy').uuid,
				column('status')
					.varchar(16)
					.notNull.withEnumCheck(COMPARISON_STATUSES)
					.comment(STATUS_COMMENT),
				column('baseline').json.notNull.comment('Model and credential of the agent at the start'),
				column('models').json.notNull.comment(
					'The candidate models: a list of model and credential',
				),
				column('skipped').json.comment('The gold cases left out, with the reason. NULL when none'),
				column('repeats').int.notNull,
				column('error').text,
				column('startedAt').timestampTimezone(),
				column('finishedAt').timestampTimezone(),
			)
			.withIndexOn('agentId')
			.withForeignKey('agentId', { tableName: AGENTS_TABLE, columnName: 'id', onDelete: 'CASCADE' })
			.withForeignKey('createdBy', {
				tableName: USER_TABLE,
				columnName: 'id',
				onDelete: 'SET NULL',
			}).withTimestamps;

		await createTable(RUN_TABLE)
			.withColumns(
				column('id').varchar(36).primary,
				column('comparisonId').varchar(36).notNull,
				column('goldCaseId').varchar(36).comment('NULL after the user removes the gold case'),
				column('originalThreadId').varchar(128).notNull,
				column('caseTitle').text.notNull.comment('The first user message, kept for the report'),
				column('modelKey').varchar(512).notNull.comment('model@credentialId'),
				column('model').varchar(255).notNull,
				column('isBaseline').bool.notNull.default(false),
				column('repeatIndex').int.notNull,
				column('status')
					.varchar(16)
					.notNull.withEnumCheck(COMPARISON_STATUSES)
					.comment(STATUS_COMMENT),
				column('stopReason').varchar(32),
				column('sessionId').varchar(128).comment('The replayed session. Kept after the report'),
				column('verdict').varchar(16).comment('achieved, not_achieved or inconclusive'),
				column('verdictReason').text,
				column('costUsd').double.comment('NULL when a usage row has no price'),
				column('promptTokens').int,
				column('completionTokens').int,
				column('totalTokens').int,
				column('latencyMs').int,
				column('turns').int.notNull.default(0),
				column('readsRecorded').int.notNull.default(0),
				column('readsServed').int.notNull.default(0),
				column('deviations').int.notNull.default(0),
				column('judgeCostUsd').double.comment('Cost of the goal check and the simulated user'),
				column('error').text,
				column('startedAt').timestampTimezone(),
				column('finishedAt').timestampTimezone(),
			)
			.withIndexOn('comparisonId')
			.withForeignKey('comparisonId', {
				tableName: COMPARISON_TABLE,
				columnName: 'id',
				onDelete: 'CASCADE',
			})
			.withForeignKey('goldCaseId', {
				tableName: GOLD_CASE_TABLE,
				columnName: 'id',
				onDelete: 'SET NULL',
			}).withTimestamps;

		await createTable(RECORDING_TABLE)
			.withColumns(
				column('id').varchar(128).primary.comment('comparisonId:goldCaseId'),
				column('comparisonId').varchar(36).notNull,
				column('goldCaseId').varchar(36),
				column('entries').json.notNull.comment('The reads that the baseline run recorded'),
				column('readCount').int.notNull.default(0),
			)
			.withIndexOn('comparisonId')
			.withForeignKey('comparisonId', {
				tableName: COMPARISON_TABLE,
				columnName: 'id',
				onDelete: 'CASCADE',
			}).withCreatedAt;
	}

	async down({ schemaBuilder: { dropTable } }: MigrationContext) {
		await dropTable(RECORDING_TABLE);
		await dropTable(RUN_TABLE);
		await dropTable(COMPARISON_TABLE);
		await dropTable(GOLD_CASE_TABLE);
	}
}
