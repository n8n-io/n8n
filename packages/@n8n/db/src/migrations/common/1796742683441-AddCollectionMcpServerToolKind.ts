import type { MigrationContext, ReversibleMigration } from '../migration-types';

const OLD_KINDS = ['workflow', 'node', 'agent', 'skill'];
const NEW_KINDS = [...OLD_KINDS, 'collection'];

/**
 * A custom MCP server can hold a knowledge collection, which it serves as MCP resources. The kind
 * checks of the item table and of the tool call log get the new kind.
 *
 * On SQLite each check change rebuilds the table, and `mcp_server_tool_call.toolId` points at
 * `mcp_server_tool` with ON DELETE SET NULL. The SQLite subclass in `sqlite/` sets
 * `withFKsDisabled`, so the rebuild keeps those links. The DSL has no single "replace check" step,
 * so each table is rebuilt twice, as in the other kind migrations.
 */
export class AddCollectionMcpServerToolKind1796742683441 implements ReversibleMigration {
	async up({ schemaBuilder: { dropEnumCheck, addEnumCheck } }: MigrationContext) {
		await dropEnumCheck('mcp_server_tool', 'kind', { recreatesOnSqlite: true });
		await addEnumCheck('mcp_server_tool', 'kind', NEW_KINDS, { recreatesOnSqlite: true });
		await dropEnumCheck('mcp_server_tool_call', 'toolKind', { recreatesOnSqlite: true });
		await addEnumCheck('mcp_server_tool_call', 'toolKind', NEW_KINDS, { recreatesOnSqlite: true });
	}

	async down({
		schemaBuilder: { dropEnumCheck, addEnumCheck },
		escape,
		runQuery,
	}: MigrationContext) {
		// Older versions do not know the kind. The collection rows go; the collections stay.
		await runQuery(
			`DELETE FROM ${escape.tableName('mcp_server_tool')} WHERE ${escape.columnName('kind')} = 'collection'`,
		);
		await runQuery(
			`DELETE FROM ${escape.tableName('mcp_server_tool_call')} WHERE ${escape.columnName('toolKind')} = 'collection'`,
		);
		await dropEnumCheck('mcp_server_tool_call', 'toolKind', { recreatesOnSqlite: true });
		await addEnumCheck('mcp_server_tool_call', 'toolKind', OLD_KINDS, { recreatesOnSqlite: true });
		await dropEnumCheck('mcp_server_tool', 'kind', { recreatesOnSqlite: true });
		await addEnumCheck('mcp_server_tool', 'kind', OLD_KINDS, { recreatesOnSqlite: true });
	}
}
