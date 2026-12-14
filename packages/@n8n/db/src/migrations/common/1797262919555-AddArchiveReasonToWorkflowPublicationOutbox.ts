import type { MigrationContext, ReversibleMigration } from '../migration-types';

const tableName = 'workflow_publication_outbox';
const columnName = 'reason';

/** Allows `archive`, the reason for the unpublish that archiving a published workflow enqueues. */
export class AddArchiveReasonToWorkflowPublicationOutbox1797262919555
	implements ReversibleMigration
{
	async up({ schemaBuilder: { dropEnumCheck, addEnumCheck } }: MigrationContext) {
		await dropEnumCheck(tableName, columnName, { recreatesOnSqlite: true });
		await addEnumCheck(
			tableName,
			columnName,
			['publish', 'startup', 'leadership-takeover', 'reconcile', 'transfer', 'archive'],
			{ recreatesOnSqlite: true },
		);
	}

	async down({
		schemaBuilder: { dropEnumCheck, addEnumCheck },
		escape,
		runQuery,
	}: MigrationContext) {
		const table = escape.tableName(tableName);
		const reason = escape.columnName(columnName);
		// Loses the archive origin: the old code reads these records as user unpublishes.
		await runQuery(`UPDATE ${table} SET ${reason} = 'publish' WHERE ${reason} = 'archive'`);
		await dropEnumCheck(tableName, columnName, { recreatesOnSqlite: true });
		await addEnumCheck(
			tableName,
			columnName,
			['publish', 'startup', 'leadership-takeover', 'reconcile', 'transfer'],
			{ recreatesOnSqlite: true },
		);
	}
}
