import type { MigrationContext, ReversibleMigration } from '../migration-types';

const tableName = 'model_usage';
const unpricedIndexName = (tablePrefix: string) => `IDX_${tablePrefix}model_usage_unpriced`;

/**
 * Model usage log: one row for each call that the instance makes to an AI model, with the
 * tokens, an estimated cost and who made the call.
 *
 * The key is the call ID that the app computes before the insert. Two capture points that see
 * the same call compute the same ID, so the second insert is skipped.
 *
 * No foreign keys. Rows are written in batches after the call, so a referenced row can already
 * be gone, and one failed reference would fail the whole batch. Cost history must also outlive
 * the workflows, projects, users and credentials that it names.
 */
export class CreateModelUsageTable1796973092394 implements ReversibleMigration {
	async up({
		schemaBuilder: { createTable, createIndex, column },
		escape,
		tablePrefix,
	}: MigrationContext) {
		await createTable(tableName)
			.withColumns(
				column('callId')
					.varchar(64)
					.primary.comment(
						'Call identity: a SHA-256 of the provider call, else a UUIDv7. The same call always gets the same ID',
					),
				column('startedAt')
					.timestampTimezone()
					.comment('When the call started. NULL when the capture point does not know it'),
				column('finishedAt').timestampTimezone().notNull.comment('When the call finished'),
				column('durationMs').int.comment(
					'Duration of the call in milliseconds. NULL without startedAt',
				),
				column('callerType')
					.varchar(32)
					.notNull.withEnumCheck(['node', 'agent', 'instance-ai', 'unknown'])
					.comment('What made the call: a workflow node, an agent, the n8n Assistant, or unknown'),
				column('capturedBy')
					.varchar(32)
					.withEnumCheck(['langchain', 'ai-sdk', 'http'])
					.comment(
						'Capture point that saw the call: LangChain, the AI SDK, or an HTTP request. For diagnostics only',
					),
				column('workflowId')
					.varchar(36)
					.comment(
						'Workflow of the call. NULL outside a workflow. Kept after the workflow is deleted',
					),
				// Holds both kinds: a numeric execution ID, or the UUID of an engine v2 execution.
				column('executionId')
					.varchar(36)
					.comment(
						'Execution of the call. NULL outside a workflow. Kept after the execution is deleted',
					),
				column('executionMode')
					.varchar(32)
					.comment('Mode of the run that started the work, such as manual, trigger or webhook'),
				column('nodeName').text.comment('Name of the node that made the call. NULL outside a node'),
				column('nodeType').text.comment('Type of the node that made the call. NULL outside a node'),
				column('agentId').varchar(36).comment('Agent of the call. NULL outside an agent'),
				column('threadId')
					.varchar(128)
					.comment('Conversation thread of the call. NULL outside a conversation'),
				column('projectId')
					.varchar(36)
					.comment('Project of the call. Kept after the project is deleted'),
				column('userId').uuid.comment(
					'User who started the work. NULL for a production run. Kept after the user is deleted',
				),
				column('accountableUserId').uuid.comment(
					'User the call counts against: who started the run, else who published the workflow',
				),
				column('credentialId')
					.varchar(36)
					.comment('Credential that paid for the call. NULL when n8n manages the key'),
				column('managedBy')
					.varchar(32)
					.withEnumCheck(['aiGateway', 'assistant'])
					.comment(
						'Who manages the key when no credential paid: Gateway credits, or the n8n Assistant',
					),
				column('provider')
					.varchar(64)
					.notNull.comment('Provider host ID of the price catalog, such as openai or aws-bedrock'),
				column('model')
					.varchar(255)
					.notNull.comment('Model that answered, as the response reports it'),
				column('providerResponseId')
					.varchar(255)
					.comment('Response ID of the provider, such as chatcmpl-... or msg_...'),
				column('inputTokens')
					.int.notNull.default(0)
					.comment('All input tokens, cache reads and writes included'),
				column('outputTokens')
					.int.notNull.default(0)
					.comment('All output tokens, reasoning included'),
				column('reasoningTokens')
					.int.notNull.default(0)
					.comment('Reasoning tokens. Part of outputTokens'),
				column('cacheReadTokens')
					.int.notNull.default(0)
					.comment('Input tokens read from the prompt cache. Part of inputTokens'),
				column('cacheWriteTokens')
					.int.notNull.default(0)
					.comment('Input tokens written to the prompt cache. Part of inputTokens'),
				column('cacheWriteLongTtlTokens')
					.int.notNull.default(0)
					.comment('Cache writes with the long (1 hour) lifetime. Part of cacheWriteTokens'),
				column('usageEstimated')
					.bool.notNull.default(false)
					.comment('Whether n8n estimated the tokens because the response did not report them'),
				column('units').json.comment(
					'Usage that is not tokens, as a map of unit to count, such as {"webSearchCall": 2}',
				),
				column('estimatedCostUsd').double.comment(
					'Estimated cost in USD from the price catalog. NULL until priced',
				),
				column('priced')
					.bool.notNull.default(false)
					.comment('Whether estimatedCostUsd is set. Unpriced calls get a price later'),
			)
			// Every read is a time range.
			.withIndexOn('finishedAt');

		// Repricing finds the unpriced calls without a full table scan.
		await createIndex(
			tableName,
			['callId'],
			false,
			unpricedIndexName(tablePrefix),
			`${escape.columnName('priced')} = false`,
		);
	}

	async down({ schemaBuilder: { dropTable } }: MigrationContext) {
		await dropTable(tableName);
	}
}
