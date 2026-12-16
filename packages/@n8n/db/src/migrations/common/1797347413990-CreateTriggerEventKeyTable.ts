import type { MigrationContext, ReversibleMigration } from '../migration-types';

export class CreateTriggerEventKeyTable1797347413990 implements ReversibleMigration {
	async up({ schemaBuilder: { createTable, createIndex, column } }: MigrationContext) {
		await createTable('trigger_event_key').withColumns(
			column('key').varchar(255).primary.comment('Deduplication key of a trigger event'),
			// Rows of a deleted workflow expire and the prune task deletes them; a cascade would delete many rows at once.
			column('workflowId')
				.varchar(36)
				.notNull.comment('Workflow that received the event; no foreign key'),
			column('executionId')
				.varchar(36)
				.comment('Execution that owns the key; no foreign key, may hold a non-integer ID'),
			column('claimId')
				.varchar(36)
				.comment('Token of a claim that has no execution yet; null once an execution owns the key'),
			column('status')
				.varchar(16)
				.withEnumCheck(['canceled', 'crashed', 'error', 'success'])
				.comment('Terminal status of the owning execution; null until it finishes'),
			column('windowSeconds').int.notNull.comment('Deduplication window in seconds'),
			column('expiresAt').timestampTimezone().notNull.comment('Expiry time on the database clock'),
		);
		await createIndex('trigger_event_key', ['executionId']);
		await createIndex('trigger_event_key', ['expiresAt']);
	}

	async down({ schemaBuilder: { dropTable } }: MigrationContext) {
		await dropTable('trigger_event_key');
	}
}
