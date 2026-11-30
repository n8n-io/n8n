import type { MigrationContext, ReversibleMigration } from '../migration-types';

const tableName = 'workflow_publication_trigger_status';
const columnName = 'triggerKind';

export class AllowLeasedKindOnWorkflowPublicationTriggerStatus1795800000000
	implements ReversibleMigration
{
	async up(context: MigrationContext) {
		await this.setKinds(context, ['in-memory', 'persisted', 'leased']);
	}

	async down(context: MigrationContext) {
		const { escape, runQuery } = context;
		await runQuery(
			`DELETE FROM ${escape.tableName(tableName)} WHERE ${escape.columnName(columnName)} = 'leased'`,
		);
		await this.setKinds(context, ['in-memory', 'persisted']);
	}

	private async setKinds({ schemaBuilder }: MigrationContext, kinds: string[]) {
		await schemaBuilder.dropEnumCheck(tableName, columnName, { recreatesOnSqlite: true });
		await schemaBuilder.addEnumCheck(tableName, columnName, kinds, { recreatesOnSqlite: true });
	}
}
