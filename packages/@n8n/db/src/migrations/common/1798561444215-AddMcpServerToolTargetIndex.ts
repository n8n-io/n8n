import type { MigrationContext, ReversibleMigration } from '../migration-types';

const tableName = 'mcp_server_tool';
const columns = ['kind', 'targetId'];

/** The workflow dependency index finds the custom MCP servers that use a workflow by its id. */
export class AddMcpServerToolTargetIndex1798561444215 implements ReversibleMigration {
	async up({ schemaBuilder }: MigrationContext) {
		await schemaBuilder.createIndex(tableName, columns);
	}

	async down({ schemaBuilder }: MigrationContext) {
		await schemaBuilder.dropIndex(tableName, columns, { skipIfMissing: true });
	}
}
