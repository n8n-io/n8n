import type { MigrationContext, ReversibleMigration } from '../migration-types';

export class AddAppsToMcpServerVersion1797845753000 implements ReversibleMigration {
	async up({ escape, runQuery, isPostgres }: MigrationContext) {
		const table = escape.tableName('mcp_server_version');
		const apps = escape.columnName('apps');

		// ALTER TABLE keeps the tools and publish events that reference this table on SQLite.
		await runQuery(`ALTER TABLE ${table} ADD COLUMN ${apps} ${isPostgres ? 'JSON' : 'TEXT'}`);
	}

	async down({ escape, runQuery }: MigrationContext) {
		const table = escape.tableName('mcp_server_version');
		await runQuery(`ALTER TABLE ${table} DROP COLUMN ${escape.columnName('apps')}`);
	}
}
