import type { MigrationContext, ReversibleMigration } from '../migration-types';

const tableName = 'workflow_publication_trigger_status';
const columnName = 'triggerKind';
const kindDescriptions: Record<string, string> = {
	'in-memory': 'in-memory (registered on the owning instance)',
	persisted: 'persisted (webhook row in webhook_entity)',
	leased: 'leased (held by a lease, not registered on one instance)',
};

export class AllowLeasedKindOnWorkflowPublicationTriggerStatus1795800000000
	implements ReversibleMigration
{
	async up(context: MigrationContext) {
		await this.setKinds(context, ['in-memory', 'persisted', 'leased']);
	}

	async down(context: MigrationContext) {
		const { escape, runQuery } = context;
		// The narrower check rejects leased rows.
		await runQuery(
			`DELETE FROM ${escape.tableName(tableName)} WHERE ${escape.columnName(columnName)} = 'leased'`,
		);
		await this.setKinds(context, ['in-memory', 'persisted']);
	}

	private async setKinds(
		{ escape, runQuery, isPostgres, schemaBuilder }: MigrationContext,
		kinds: string[],
	) {
		if (isPostgres) {
			await runQuery(
				`COMMENT ON COLUMN ${escape.tableName(tableName)}.${escape.columnName(columnName)}
				 IS 'Where the trigger lives once activated: ${kinds.map((kind) => kindDescriptions[kind]).join(' vs ')}'`,
			);
		}
		await schemaBuilder.dropEnumCheck(tableName, columnName, { recreatesOnSqlite: true });
		await schemaBuilder.addEnumCheck(tableName, columnName, kinds, { recreatesOnSqlite: true });
	}
}
