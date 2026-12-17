import type { MigrationContext, ReversibleMigration } from '../migration-types';

const TABLE = 'agent_gold_case';

/** A gold case is `manual` when a user marked the session, and `automatic` when n8n picked it. */
export class AddSourceToAgentGoldCase1797480000001 implements ReversibleMigration {
	async up({ schemaBuilder: { addColumns, column } }: MigrationContext) {
		await addColumns(
			TABLE,
			[
				column('source')
					.varchar(16)
					.notNull.default("'manual'")
					.withEnumCheck(['manual', 'automatic'])
					.comment('manual: a user marked the session. automatic: n8n picked it'),
			],
			{ recreatesOnSqlite: true },
		);
	}

	async down({ schemaBuilder: { dropColumns } }: MigrationContext) {
		await dropColumns(TABLE, ['source'], { recreatesOnSqlite: true });
	}
}
