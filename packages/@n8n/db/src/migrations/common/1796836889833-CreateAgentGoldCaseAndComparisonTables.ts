import type { MigrationContext, ReversibleMigration } from '../migration-types';

const GOLD_CASE_TABLE = 'agent_gold_case';
const COMPARISON_TABLE = 'agent_model_comparison';
const RUN_TABLE = 'agent_model_comparison_run';
const RECORDING_TABLE = 'agent_model_comparison_recording';
const AGENTS_TABLE = 'agents';
const USER_TABLE = 'user';

const COMPARISON_STATUSES = ['queued', 'running', 'completed', 'failed', 'cancelled'];
const STATUS_COMMENT = 'queued, running, completed, failed or cancelled';
const UUID_COMMENT = 'UUIDv7, made by the application';

/**
 * Gold cases (sessions that a user marked as good examples) and the model comparisons that replay them.
 * A run keeps the original session and a title, because the user can remove a gold case after a
 * comparison. No release contains these tables: the feature is behind a flag.
 */
export class CreateAgentGoldCaseAndComparisonTables1796836889833 implements ReversibleMigration {
	async up(context: MigrationContext) {
		await this.createGoldCaseTable(context);
		await this.createComparisonTable(context);
		await this.createRunTable(context);
		await this.createRecordingTable(context);
	}

	async down({ schemaBuilder: { dropTable } }: MigrationContext) {
		// Drops the gold cases and the comparisons with their runs and recordings.
		await dropTable(RECORDING_TABLE);
		await dropTable(RUN_TABLE);
		await dropTable(COMPARISON_TABLE);
		await dropTable(GOLD_CASE_TABLE);
	}

	private async createGoldCaseTable({ schemaBuilder: { createTable, column } }: MigrationContext) {
		await createTable(GOLD_CASE_TABLE)
			.withColumns(
				column('id').uuid.primary.comment(UUID_COMMENT),
				column('agentId').varchar(36).notNull,
				column('threadId')
					.varchar(128)
					.notNull.comment(
						'The original session. No foreign key: the session can be deleted and the gold case stays',
					),
				column('state')
					.varchar(16)
					.notNull.withEnumCheck(['gold', 'rejected'])
					.comment('Empty is no row. Rejected means that the user removed the gold case'),
				column('userMessages').json.notNull.comment('The user messages of the session, in order'),
				column('goal').text.comment('What the user wanted. Found at the first comparison'),
				column('createdBy').uuid,
			)
			.withIndexOn(['agentId', 'threadId'], true)
			.withForeignKey('agentId', { tableName: AGENTS_TABLE, columnName: 'id', onDelete: 'CASCADE' })
			.withForeignKey('createdBy', {
				tableName: USER_TABLE,
				columnName: 'id',
				onDelete: 'SET NULL',
			}).withTimestamps;
	}

	private async createComparisonTable({
		schemaBuilder: { createTable, column },
	}: MigrationContext) {
		await createTable(COMPARISON_TABLE)
			.withColumns(
				column('id').uuid.primary.comment(UUID_COMMENT),
				column('agentId').varchar(36).notNull,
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
	}

	private async createRunTable({ schemaBuilder: { createTable, column } }: MigrationContext) {
		await createTable(RUN_TABLE)
			.withColumns(
				column('id').uuid.primary.comment(UUID_COMMENT),
				column('comparisonId').uuid.notNull,
				column('goldCaseId').uuid.comment('NULL after the user removes the gold case'),
				column('originalThreadId')
					.varchar(128)
					.notNull.comment(
						'The session of the gold case. No foreign key: the session can be deleted and the report stays',
					),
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
				column('sessionId')
					.varchar(128)
					.comment(
						'The replayed session. No foreign key: the session can be deleted and the report stays',
					),
				column('verdict')
					.varchar(16)
					.withEnumCheck(['achieved', 'not_achieved', 'inconclusive'])
					.comment('achieved, not_achieved or inconclusive. NULL when the goal check did not run'),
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
			.withIndexOn('goldCaseId')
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
	}

	/** One recording for each gold case of a comparison. Only the job of the comparison reads it. */
	private async createRecordingTable({ schemaBuilder: { createTable, column } }: MigrationContext) {
		await createTable(RECORDING_TABLE)
			.withColumns(
				column('comparisonId').uuid.primary,
				column('goldCaseId').uuid.primary,
				column('entries').json.notNull.comment('The reads that the baseline run recorded'),
				column('readCount').int.notNull.default(0),
			)
			.withIndexOn('goldCaseId')
			.withForeignKey('comparisonId', {
				tableName: COMPARISON_TABLE,
				columnName: 'id',
				onDelete: 'CASCADE',
			})
			.withForeignKey('goldCaseId', {
				tableName: GOLD_CASE_TABLE,
				columnName: 'id',
				onDelete: 'CASCADE',
			}).withCreatedAt;
	}
}
