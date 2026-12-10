import type { MigrationContext, ReversibleMigration } from '../migration-types';

const toolTable = 'mcp_server_tool';
const toolCallTable = 'mcp_server_tool_call';
const kindsBefore = ['workflow', 'node', 'agent', 'skill'];

/**
 * Adds the `connector` kind. A connector row puts the tools of another MCP server, for example
 * Notion, on a custom MCP server. The tool call log stores the kind of each call too.
 *
 * Each check change rebuilds its table on SQLite. Both tables only hold the tools and the tool
 * calls of custom MCP servers, so they stay small.
 */
export class AddConnectorKindToMcpServerTools1796752006952 implements ReversibleMigration {
	async up(context: MigrationContext) {
		await this.setKindChecks(context, ['connector']);
	}

	async down(context: MigrationContext) {
		await this.deleteConnectorRows(context);
		await this.setKindChecks(context, []);
	}

	private async setKindChecks(
		{ schemaBuilder: { addEnumCheck, dropEnumCheck } }: MigrationContext,
		extraKinds: string[],
	) {
		const kinds = [...kindsBefore, ...extraKinds];
		await dropEnumCheck(toolTable, 'kind', { recreatesOnSqlite: true });
		await addEnumCheck(toolTable, 'kind', kinds, { recreatesOnSqlite: true });
		await dropEnumCheck(toolCallTable, 'toolKind', { recreatesOnSqlite: true });
		await addEnumCheck(toolCallTable, 'toolKind', kinds, { recreatesOnSqlite: true });
	}

	/**
	 * The old checks refuse connector rows. Loses data: the connectors made after `up()`, and the
	 * log entries of their calls.
	 */
	private async deleteConnectorRows({ escape, runQuery }: MigrationContext) {
		await runQuery(
			`DELETE FROM ${escape.tableName(toolCallTable)} WHERE ${escape.columnName('toolKind')} = 'connector'`,
		);
		await runQuery(
			`DELETE FROM ${escape.tableName(toolTable)} WHERE ${escape.columnName('kind')} = 'connector'`,
		);
	}
}
