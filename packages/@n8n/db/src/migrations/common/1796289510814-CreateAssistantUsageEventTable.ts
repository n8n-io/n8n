import type { MigrationContext, ReversibleMigration } from '../migration-types';

const tableName = 'assistant_usage_event';

/**
 * Usage log of the n8n Assistant for the admin usage page: one row for each
 * thing that a user did with the Assistant, or that the Assistant did for the
 * user. Rows outlive the Assistant threads and the resources they name, so
 * thread and resource IDs have no foreign key. A system task deletes rows past
 * the retention period.
 */
export class CreateAssistantUsageEventTable1796289510814 implements ReversibleMigration {
	async up({ schemaBuilder: { createTable, createIndex, column }, escape }: MigrationContext) {
		await createTable(tableName)
			.withColumns(
				column('id').int.primary.autoGenerate2,
				// No CHECK, like `activity_event.action`: on SQLite, each new event type would
				// recreate the table. The one writer is typed, so the compiler rejects other values.
				column('type')
					.varchar(64)
					.notNull.comment(
						'What happened, such as message-sent, resource-created or tokens-used. See AssistantUsageEventType',
					),
				column('userId').uuid.comment('User of the conversation. NULL after the user is deleted'),
				column('threadId')
					.varchar(128)
					.notNull.comment(
						'Agents runtime thread of the conversation. Kept after the thread is deleted',
					),
				column('projectId')
					.varchar(36)
					.comment(
						'Project of the resource, else the working project of the thread. NULL after the project is deleted',
					),
				column('resourceType')
					.varchar(32)
					.comment('Type of the resource that the event names, such as workflow'),
				column('resourceId')
					.varchar(64)
					.comment('ID of the resource that the event names. Kept after the resource is deleted'),
				column('data').json.comment(
					'Details of the event, such as the rating of a rated response. Never user data',
				),
				// Typed columns, not `data`: the usage page adds them up and sorts by them.
				column('model')
					.varchar(128)
					.comment('Model of the calls, such as anthropic/claude-sonnet-5-5. Only for tokens-used'),
				column('inputTokens').int.comment(
					'Input tokens, cache reads and writes included. Only for tokens-used',
				),
				column('outputTokens').int.comment('Output tokens. Only for tokens-used'),
				column('cacheReadTokens').int.comment(
					'Input tokens read from the prompt cache. Only for tokens-used',
				),
				column('cacheWriteTokens').int.comment(
					'Input tokens written to the prompt cache. Only for tokens-used',
				),
			)
			.withCreatedAt.withIndexOn('createdAt')
			.withIndexOn(['projectId', 'createdAt'])
			.withIndexOn('userId')
			.withIndexOn('threadId')
			.withForeignKey('userId', { tableName: 'user', columnName: 'id', onDelete: 'SET NULL' })
			.withForeignKey('projectId', {
				tableName: 'project',
				columnName: 'id',
				onDelete: 'SET NULL',
			});

		// A resource counts once, however often a tool reports that it created it.
		await createIndex(
			tableName,
			['resourceType', 'resourceId'],
			true,
			'IDX_assistant_usage_event_resource',
			`${escape.columnName('type')} = 'resource-created'`,
		);
		// A change counts once for each thread, however often the Assistant changes the resource.
		await createIndex(
			tableName,
			['resourceType', 'resourceId', 'threadId'],
			true,
			'IDX_assistant_usage_event_modified',
			`${escape.columnName('type')} = 'resource-modified'`,
		);
	}

	async down({ schemaBuilder: { dropTable } }: MigrationContext) {
		await dropTable(tableName);
	}
}
