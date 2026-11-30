import type { MigrationContext, ReversibleMigration } from '../migration-types';

export class CreateTriggerEventKeyTable1796035223122 implements ReversibleMigration {
	async up({ schemaBuilder: { createTable, createIndex, column } }: MigrationContext) {
		await createTable('trigger_event_key').withColumns(
			column('key').varchar(255).primary,
			column('workflowId').varchar(36).notNull,
			column('executionId').varchar(36),
			column('status').varchar(16),
			column('windowSeconds').int.notNull,
			column('expiresAt').timestampTimezone().notNull,
		);
		await createIndex('trigger_event_key', ['executionId']);
		await createIndex('trigger_event_key', ['expiresAt']);
	}

	async down({ schemaBuilder: { dropTable } }: MigrationContext) {
		await dropTable('trigger_event_key');
	}
}
