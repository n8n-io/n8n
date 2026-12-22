import type { MigrationContext, ReversibleMigration } from '../migration-types';

export class AddMcpServerApps1797922103234 implements ReversibleMigration {
	async up({ escape, runQuery, isPostgres, queryRunner, tablePrefix }: MigrationContext) {
		const version = escape.tableName('mcp_server_version');
		const toolCall = escape.tableName('mcp_server_tool_call');

		// ALTER TABLE keeps the tools and publish events that reference the version table on SQLite.
		// Temporary: the preview of this pull request has the column from the earlier migration name.
		if (!(await queryRunner.hasColumn(`${tablePrefix}mcp_server_version`, 'apps'))) {
			await runQuery(
				`ALTER TABLE ${version} ADD COLUMN ${escape.columnName('apps')} ${isPostgres ? 'JSON' : 'TEXT'}`,
			);
		}
		await runQuery(
			`ALTER TABLE ${toolCall} ADD COLUMN ${escape.columnName('appEvent')} VARCHAR(16)`,
		);
	}

	async down({ escape, runQuery }: MigrationContext) {
		const version = escape.tableName('mcp_server_version');
		const toolCall = escape.tableName('mcp_server_tool_call');
		await runQuery(`ALTER TABLE ${toolCall} DROP COLUMN ${escape.columnName('appEvent')}`);
		await runQuery(`ALTER TABLE ${version} DROP COLUMN ${escape.columnName('apps')}`);
	}
}
