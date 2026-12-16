import type { MigrationContext, ReversibleMigration } from '../migration-types';

const EVENT_TYPE_TABLE = 'mcp_server_event_type';
const EVENT_TABLE = 'mcp_server_event';
const SERVER_TABLE = 'mcp_server';

/**
 * MCP events for custom MCP servers. An event type is a thing that AI clients subscribe to by
 * name. The event table is the log of its occurrences, and a client resumes from a row ID.
 */
export class CreateMcpServerEventTables1797435330008 implements ReversibleMigration {
	async up({ schemaBuilder: { createTable, column } }: MigrationContext) {
		await createTable(EVENT_TYPE_TABLE)
			.withColumns(
				column('id').uuid.primary.comment('UUIDv7, made by the application'),
				column('serverId').uuid.notNull,
				column('name')
					.varchar(64)
					.notNull.comment('Name that clients subscribe to, for example incident.opened'),
				column('description').text.notNull.default("''"),
				column('source')
					.varchar(16)
					.notNull.withEnumCheck(['workflow', 'trigger', 'builtin'])
					.comment(
						'Where occurrences come from: a workflow or agent, a trigger of the server, or n8n',
					),
				column('builtinKind')
					.varchar(32)
					.withEnumCheck(['workflow_failed', 'tool_run_finished'])
					.comment('Which built-in event. NULL for the other sources'),
				column('filters').json.comment(
					'Payload fields that a subscription can filter on: [{ name, description, options? }]',
				),
				column('payloadExample').json.comment('Example payload. The payload schema comes from it'),
				// No foreign key: the workflow can be deleted while the event type stays as broken.
				column('workflowId')
					.varchar(36)
					.comment('For a trigger event: the workflow that n8n keeps for the trigger node'),
				column('triggerNodeType').varchar(255).comment('For a trigger event: the node type'),
				column('triggerNodeName').varchar(128).comment('For a trigger event: the node name'),
			)
			.withTimestamps.withIndexOn(['serverId', 'name'], true)
			.withIndexOn('workflowId')
			.withForeignKey('serverId', {
				tableName: SERVER_TABLE,
				columnName: 'id',
				onDelete: 'CASCADE',
			});

		await createTable(EVENT_TABLE)
			.withColumns(
				column('id').int.primary.autoGenerate2.comment('Grows with each insert. It is the cursor'),
				column('serverId').uuid.notNull,
				column('eventTypeId').uuid.comment('NULL after the event type is removed'),
				column('name').varchar(64).notNull.comment('Snapshot of the event name'),
				column('eventId')
					.varchar(255)
					.notNull.comment('ID of the event in its source system. Clients drop duplicates by it'),
				column('data').json.notNull.comment('The payload that subscribers get'),
				column('recipientUserIds').json.comment(
					'IDs of the users who can receive the occurrence. NULL for every subscriber',
				),
				column('source')
					.varchar(16)
					.notNull.withEnumCheck(['workflow', 'builtin', 'test'])
					.comment('What sent the occurrence: a workflow or agent, n8n, or a test from the editor'),
				// No foreign keys: workflows and executions can go while the log row stays.
				column('workflowId')
					.varchar(36)
					.comment('Workflow that sent the occurrence, if any'),
				column('executionId').varchar(36).comment('Execution that sent the occurrence, if any'),
				column('deliveryCount')
					.int.notNull.default(0)
					.comment('Number of subscriptions that n8n delivered the occurrence to'),
				column('createdAt').timestampTimezone().notNull.default('NOW()'),
			)
			.withIndexOn(['serverId', 'name', 'id'])
			.withIndexOn(['serverId', 'id'])
			// For a retention job that deletes occurrences by age, across all servers.
			.withIndexOn('createdAt')
			.withIndexOn('eventTypeId')
			.withForeignKey('serverId', {
				tableName: SERVER_TABLE,
				columnName: 'id',
				onDelete: 'CASCADE',
			})
			.withForeignKey('eventTypeId', {
				tableName: EVENT_TYPE_TABLE,
				columnName: 'id',
				onDelete: 'SET NULL',
			});
	}

	async down({ schemaBuilder: { dropTable } }: MigrationContext) {
		// Drops the event log first, because it refers to the event types.
		await dropTable(EVENT_TABLE);
		await dropTable(EVENT_TYPE_TABLE);
	}
}
