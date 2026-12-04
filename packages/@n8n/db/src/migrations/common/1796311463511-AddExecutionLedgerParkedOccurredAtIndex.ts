import type { MigrationContext, ReversibleMigration } from '../migration-types';

const TABLE_NAME = 'execution_ledger_parked';
const INDEX_COLUMNS = ['occurredAt', 'id'];

/**
 * Indexes `execution_ledger_parked` by `(occurredAt, id)` so the daily pruning task
 * deletes expired batches in order without scanning the whole table.
 */
export class AddExecutionLedgerParkedOccurredAtIndex1796311463511 implements ReversibleMigration {
	async up({ schemaBuilder: { createIndex } }: MigrationContext) {
		await createIndex(TABLE_NAME, INDEX_COLUMNS, false);
	}

	async down({ schemaBuilder: { dropIndex } }: MigrationContext) {
		await dropIndex(TABLE_NAME, INDEX_COLUMNS);
	}
}
