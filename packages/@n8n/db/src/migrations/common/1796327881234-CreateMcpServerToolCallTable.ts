import type { MigrationContext, ReversibleMigration } from '../migration-types';

const toolCallTable = 'mcp_server_tool_call';
const serverTable = 'mcp_server';
const toolTable = 'mcp_server_tool';

/**
 * Tool call log for custom MCP servers: each row records one tool call made by an AI client
 * through a custom MCP server, including who called it, which tool ran, how long it took,
 * and its outcome.
 */
export class CreateMcpServerToolCallTable1796327881234 implements ReversibleMigration {
	async up({ schemaBuilder: { createTable, column } }: MigrationContext) {
		await createTable(toolCallTable)
			.withColumns(
				column('id').int.primary.autoGenerate2,
				column('serverId').uuid.notNull,
				column('toolId').uuid.comment('Tool row at call time. NULL when the tool was removed'),
				column('toolName').varchar(64).notNull.comment('Snapshot of the tool name at call time'),
				column('toolKind')
					.varchar(16)
					.notNull.withEnumCheck(['workflow', 'node', 'agent', 'skill'])
					.comment('What the tool ran: a workflow, a node, an agent, or a skill'),
				// No foreign key: the target table depends on `toolKind` and a log row outlives its target.
				column('targetId')
					.varchar(36)
					.comment('ID of the target workflow, agent, or skill at call time. NULL for a node tool'),
				column('userId').uuid.comment('Person who called the tool. NULL after the user is deleted'),
				column('oauthClientId')
					.varchar()
					.comment('OAuth client that called the tool. NULL when unavailable or deleted'),
				column('clientName')
					.varchar(255)
					.notNull.comment('Snapshot of the OAuth client name at call time, e.g. "Claude Code"'),
				column('status')
					.varchar(16)
					.notNull.withEnumCheck(['success', 'error', 'unfinished'])
					.comment(
						'Outcome of the tool call: success, error, or unfinished (the run outlived the call)',
					),
				column('durationMs').int.notNull.comment('Duration of the tool call in milliseconds'),
				// No foreign key to `execution_entity`: executions are pruned on a schedule and the table is busy.
				column('executionId')
					.varchar(36)
					.comment('Workflow execution ID when a workflow run started. NULL otherwise'),
				column('errorMessage').text.comment(
					'Safe error summary returned for a failed call. NULL on success',
				),
				column('startedAt')
					.timestampTimezone()
					.notNull.default('NOW()')
					.comment('When the tool call started'),
			)
			.withIndexOn(['serverId', 'startedAt', 'id'])
			// For a retention job that deletes calls by age, across all servers.
			.withIndexOn('startedAt')
			// The Logs tab sorts by these columns. `id` breaks ties, as in the queries.
			.withIndexOn(['serverId', 'durationMs', 'id'])
			.withIndexOn(['serverId', 'toolName', 'id'])
			.withIndexOn(['serverId', 'status', 'id'])
			.withIndexOn('toolId')
			.withIndexOn('userId')
			.withIndexOn('oauthClientId')
			.withForeignKey('serverId', {
				tableName: serverTable,
				columnName: 'id',
				onDelete: 'CASCADE',
			})
			.withForeignKey('toolId', {
				tableName: toolTable,
				columnName: 'id',
				onDelete: 'SET NULL',
			})
			.withForeignKey('userId', {
				tableName: 'user',
				columnName: 'id',
				onDelete: 'SET NULL',
			})
			.withForeignKey('oauthClientId', {
				tableName: 'oauth_clients',
				columnName: 'id',
				onDelete: 'SET NULL',
			});
	}

	async down({ schemaBuilder: { dropTable } }: MigrationContext) {
		// Drops the tool call log table and removes all recorded MCP server tool call entries.
		await dropTable(toolCallTable);
	}
}
