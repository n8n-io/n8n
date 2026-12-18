import type { MigrationContext, ReversibleMigration } from '../migration-types';

const TABLE = 'agent_model_dismissal';
const AGENTS_TABLE = 'agents';
const USER_TABLE = 'user';

/**
 * A user can dismiss a model for an agent. The dismissal is for one baseline: it ends when the
 * baseline changes. No release contains this table: the feature is behind a flag.
 */
export class CreateAgentModelDismissalTable1797596629169 implements ReversibleMigration {
	async up({ schemaBuilder: { createTable, column } }: MigrationContext) {
		await createTable(TABLE)
			.withColumns(
				column('agentId').varchar(36).primary,
				column('baselineKey').varchar(512).primary.comment('model@credentialId of the baseline'),
				column('modelKey')
					.varchar(512)
					.primary.comment('model@credentialId of the dismissed model'),
				column('comparisonId').uuid.notNull.comment(
					'No foreign key: the dismissal stays when the comparison is removed',
				),
				column('userId').uuid,
			)
			.withForeignKey('agentId', { tableName: AGENTS_TABLE, columnName: 'id', onDelete: 'CASCADE' })
			.withForeignKey('userId', {
				tableName: USER_TABLE,
				columnName: 'id',
				onDelete: 'SET NULL',
			}).withTimestamps;
	}

	async down({ schemaBuilder: { dropTable } }: MigrationContext) {
		await dropTable(TABLE);
	}
}
