import type { MigrationContext, ReversibleMigration } from '../migration-types';

const OLD_KINDS = ['workflow', 'node', 'agent', 'skill'];
const NEW_KINDS = [...OLD_KINDS, 'collection'];

/** Allow collection items and their call log entries in versioned MCP servers. */
export class AddCollectionMcpServerToolKind1797489390597 implements ReversibleMigration {
	async up(context: MigrationContext) {
		await this.replaceKindCheck(context, 'mcp_server_tool', 'kind', NEW_KINDS);
		await this.replaceKindCheck(context, 'mcp_server_tool_call', 'toolKind', NEW_KINDS);
	}

	async down(context: MigrationContext) {
		const { escape, runQuery } = context;
		const tools = escape.tableName('mcp_server_tool');
		const calls = escape.tableName('mcp_server_tool_call');
		const kind = escape.columnName('kind');
		const toolId = escape.columnName('toolId');

		// Older versions cannot read these items or calls. Keep the knowledge collections.
		await runQuery(`DELETE FROM ${calls} WHERE ${escape.columnName('toolKind')} = 'collection'`);
		// SQLite disables foreign keys for the rebuild. Keep SET NULL for any other calls.
		await runQuery(
			`UPDATE ${calls} SET ${toolId} = NULL WHERE ${toolId} IN (SELECT id FROM ${tools} WHERE ${kind} = 'collection')`,
		);
		await runQuery(`DELETE FROM ${tools} WHERE ${kind} = 'collection'`);
		await this.replaceKindCheck(context, 'mcp_server_tool_call', 'toolKind', OLD_KINDS);
		await this.replaceKindCheck(context, 'mcp_server_tool', 'kind', OLD_KINDS);
	}

	protected async replaceKindCheck(
		{ schemaBuilder }: MigrationContext,
		table: string,
		column: string,
		kinds: string[],
	) {
		await schemaBuilder.dropEnumCheck(table, column, { recreatesOnSqlite: true });
		await schemaBuilder.addEnumCheck(table, column, kinds, { recreatesOnSqlite: true });
	}
}
