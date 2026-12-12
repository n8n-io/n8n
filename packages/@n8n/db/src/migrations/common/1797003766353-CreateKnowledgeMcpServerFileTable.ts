import type { MigrationContext, ReversibleMigration } from '../migration-types';

const table = 'knowledge_mcp_server_file';

/**
 * Files that a builder uploads to a custom MCP server. The server serves them to
 * AI clients. A project delete removes the rows through the cascade. The code
 * that deletes a server, a project or a user deletes the stored content.
 */
export class CreateKnowledgeMcpServerFileTable1797003766353 implements ReversibleMigration {
	async up({ schemaBuilder: { createTable, column } }: MigrationContext) {
		await createTable(table)
			.withColumns(
				column('id').varchar(16).primary.comment('Application-generated n8n nano ID'),
				column('mcpServerId').uuid.notNull.comment('Custom MCP server that serves this file'),
				column('projectId')
					.varchar(36)
					.notNull.comment('Project of the server. A server never moves to another project'),
				column('name').varchar(255).notNull,
				column('storedAt')
					.varchar(2)
					.notNull.default("'db'")
					.withEnumCheck(['db', 'fs', 's3', 'az'])
					.comment(
						"Where the file bytes live: 'db' (binary_data table), or a blob-storage backend ('fs', 's3', 'az')",
					),
				column('storageKey').text.notNull.comment(
					'Key addressing the bytes within storedAt: a binary_data.fileId for db, a byte-store key otherwise. Not a foreign key',
				),
				column('mimeType').varchar(255).notNull,
				column('fileSizeBytes').int.notNull.comment('Uploaded file size in bytes'),
				column('createdById').uuid.comment('Author. NULL after the author is deleted'),
			)
			.withTimestamps.withIndexOn(['mcpServerId', 'name'], true)
			.withIndexOn(['mcpServerId', 'createdAt'])
			.withIndexOn(['projectId'])
			.withForeignKey('mcpServerId', {
				tableName: 'mcp_server',
				columnName: 'id',
				onDelete: 'CASCADE',
			})
			.withForeignKey('projectId', {
				tableName: 'project',
				columnName: 'id',
				onDelete: 'CASCADE',
			})
			.withForeignKey('createdById', {
				tableName: 'user',
				columnName: 'id',
				onDelete: 'SET NULL',
			});
	}

	async down({ schemaBuilder: { dropTable } }: MigrationContext) {
		await dropTable(table);
	}
}
