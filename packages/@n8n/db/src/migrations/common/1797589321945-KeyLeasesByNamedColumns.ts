import type { MigrationContext, ReversibleMigration } from '../migration-types';
import { createLeaseTableWithIdAndKeyColumns } from './1797589321944-AddLeaseIdAndKeyColumns';

/**
 * Drops the `key` column of `lease` and makes the key field columns unique within a kind instead. The table has no data to keep.
 *
 * Postgres does not count columns in an expression or partial unique index as key columns, and nothing updates `id` or the key columns of a row.
 */
export class KeyLeasesByNamedColumns1797589321945 implements ReversibleMigration {
	async up({ schemaBuilder: { createIndex, dropIndex }, escape, runQuery }: MigrationContext) {
		const tableName = escape.tableName('lease');
		const leaseKind = escape.columnName('leaseKind');
		const workflowId = escape.columnName('workflowId');
		const nodeId = escape.columnName('nodeId');

		// The rows written so far have no key fields, and sync writes them again.
		await runQuery(`DELETE FROM ${tableName}`);
		await dropIndex('lease', ['leaseKind', 'key']);
		// SQLite drops the column in place, so the table keeps its constraint names.
		await runQuery(`ALTER TABLE ${tableName} DROP COLUMN ${escape.columnName('key')}`);
		await createIndex('lease', ['leaseKind', 'workflowId', 'nodeId']);
		// An absent key field is null, and null values are distinct in a unique index.
		await runQuery(
			`CREATE UNIQUE INDEX ${escape.indexName('lease_key')} ON ${tableName} (${leaseKind}, COALESCE(${workflowId}, ''), COALESCE(${nodeId}, ''))`,
		);
	}

	async down(context: MigrationContext) {
		await context.schemaBuilder.dropTable('lease');
		await createLeaseTableWithIdAndKeyColumns(context);
	}
}
