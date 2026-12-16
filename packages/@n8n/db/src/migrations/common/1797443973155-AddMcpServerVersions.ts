import { UnexpectedError } from '@n8n/errors';
import { v7 as uuidv7 } from 'uuid';

import type { MigrationContext, ReversibleMigration } from '../migration-types';

const serverTable = 'mcp_server';
const versionTable = 'mcp_server_version';
const publishEventTable = 'mcp_server_publish_event';
const toolTable = 'mcp_server_tool';
const connectionTable = 'mcp_server_connection';
const toolCallTable = 'mcp_server_tool_call';
const reservedSlugTable = 'mcp_server_reserved_slug';

type ServerRow = {
	id: string;
	name: string;
	slug: string;
	description: string;
	createdById: string | null;
};

/**
 * Custom MCP servers get versions. The name, the slug, the description, and the tools of a server
 * live in versions. The draft is the newest version with no number. `mcp_server` points to the
 * draft and to the published version. Each existing server becomes published version 1, so the
 * connected people see no change.
 *
 * `mcp_server` keeps its columns `name`, `slug`, and `description` as a copy of the published
 * version, so the down migration has the values. A later migration drops them. The copy of the
 * slug loses its unique index: the reserved slug table owns slugs now.
 *
 * Custom MCP servers are a closed beta, so this migration skips expand and contract on purpose.
 * The previous release does not work on the new schema: it reads tools by server and not by
 * version, and it cannot insert a tool without a version. Do not run both releases at the same
 * time, for example in a rolling deploy.
 */
<<<<<<<< HEAD:packages/@n8n/db/src/migrations/common/1797451109202-AddMcpServerVersions.ts
export class AddMcpServerVersions1797451109202 implements ReversibleMigration {
========
export class AddMcpServerVersions1797443973155 implements ReversibleMigration {
>>>>>>>> 2a3da04dccc:packages/@n8n/db/src/migrations/common/1797443973155-AddMcpServerVersions.ts
	async up(context: MigrationContext) {
		await this.createVersionTable(context);
		await this.createPublishEventTable(context);
		await this.addServerColumns(context);
		await this.dropUniqueServerSlug(context);
		await this.addToolColumns(context);
		await this.addConnectionTarget(context);
		await this.addToolCallColumns(context);
		await this.publishExistingServers(context);
		await this.reserveCurrentSlugs(context);
		await this.moveToolsToVersions(context);
		await this.finishToolColumns(context);
	}

	async down(context: MigrationContext) {
		const {
			schemaBuilder: { dropColumns, dropIndex, dropTable, createIndex },
		} = context;
		await this.copyVersionsBackToServers(context);
		await this.unreserveCurrentSlugs(context);
		await this.keepOnlyServedTools(context);
		await this.deletePreviewConnections(context);

		await dropIndex(toolCallTable, ['serverId', 'isPreview', 'id']);
		await dropIndex(toolCallTable, ['versionId']);
		await dropColumns(toolCallTable, ['versionId', 'isPreview'], { recreatesOnSqlite: true });
		await this.dropColumnsWithChecks(context, connectionTable, ['target']);
		await dropIndex(toolTable, ['versionId', 'toolName']);
		await dropIndex(toolTable, ['serverId']);
		await dropColumns(toolTable, ['versionId', 'key'], { recreatesOnSqlite: true });
		await createIndex(toolTable, ['serverId', 'toolName'], true, oldToolNameIndex(context));
		await dropIndex(serverTable, ['publishedVersionId']);
		await dropIndex(serverTable, ['draftVersionId']);
		await createIndex(serverTable, ['slug'], true, oldServerSlugIndex(context));
		await this.dropColumnsWithChecks(context, serverTable, [
			'draftVersionId',
			'publishedVersionId',
			'previewAccess',
		]);
		// Loses the publish history and every version except the one that the server table got back.
		await dropTable(publishEventTable);
		await dropTable(versionTable);
	}

	private async createVersionTable({ schemaBuilder: { createTable, column } }: MigrationContext) {
		await createTable(versionTable)
			.withColumns(
				column('id').uuid.primary.comment(
					'UUIDv7, made by the application. Clients send it back to detect a stale save',
				),
				column('serverId').uuid.notNull,
				column('number').int.comment(
					'1, 2, 3 for a published version. NULL for a saved version that was never published',
				),
				column('name').varchar(128).notNull,
				column('slug').varchar(128).notNull.comment('Path segment of the server URL'),
				column('description')
					.text.notNull.default("''")
					.comment('Clients get it as the MCP instructions'),
				column('labelName')
					.varchar(128)
					.comment('Name from the publish dialog or from "Name version". NULL without a name'),
				column('labelDescription').text.comment(
					'Description from the publish dialog or from "Name version". NULL without one',
				),
				column('createdById').uuid.comment('Who saved the version. NULL after the user is deleted'),
				column('createdAt').timestampTimezone().notNull.default('NOW()'),
			)
			// NULL numbers do not collide, so each server can have many saved versions.
			.withIndexOn(['serverId', 'number'], true)
			// The server URL finds the server by the slug of its published version.
			.withIndexOn('slug')
			.withIndexOn('createdById')
			.withForeignKey('serverId', { tableName: serverTable, columnName: 'id', onDelete: 'CASCADE' })
			.withForeignKey('createdById', { tableName: 'user', columnName: 'id', onDelete: 'SET NULL' });
	}

	private async createPublishEventTable({
		schemaBuilder: { createTable, column },
	}: MigrationContext) {
		await createTable(publishEventTable)
			.withColumns(
				column('id').int.primary.autoGenerate2,
				column('serverId').uuid.notNull,
				column('versionId').uuid.notNull,
				column('event')
					.varchar(32)
					.notNull.withEnumCheck(['published', 'unpublished'])
					.comment('What happened: the version was published, or the server was unpublished'),
				column('userId').uuid.comment('Who did it. NULL after the user is deleted'),
				column('dependencies').json.comment(
					'The workflow, agent, and skill versions that were live at the publish. NULL when unknown',
				),
				column('createdAt').timestampTimezone().notNull.default('NOW()'),
			)
			.withIndexOn(['serverId', 'createdAt'])
			.withIndexOn('versionId')
			.withIndexOn('userId')
			.withForeignKey('serverId', { tableName: serverTable, columnName: 'id', onDelete: 'CASCADE' })
			.withForeignKey('versionId', {
				tableName: versionTable,
				columnName: 'id',
				onDelete: 'CASCADE',
			})
			.withForeignKey('userId', { tableName: 'user', columnName: 'id', onDelete: 'SET NULL' });
	}

	/**
	 * The pointers have no foreign key: the server and its versions refer to each other, and a
	 * cycle of foreign keys blocks the delete of a project. The application sets both pointers in
	 * the transaction that writes the version.
	 */
	private async addServerColumns({ schemaBuilder: { addColumns, column } }: MigrationContext) {
		await addColumns(
			serverTable,
			[
				column('draftVersionId').uuid.comment(
					'The version that the editor and the preview show. Set for every server after the insert',
				),
				column('publishedVersionId').uuid.comment(
					'The version that the server URL serves. NULL when the server is not published',
				),
				column('previewAccess')
					.varchar(16)
					.notNull.default("'editors'")
					.withEnumCheck(['editors', 'members'])
					.comment(
						'Who can use the preview URL: the editors of the server, or all project members',
					),
			],
			{ recreatesOnSqlite: true },
		);
	}

	/**
	 * A create and a URL change wrote the slug to both tables in opposite orders, so two unique
	 * indexes could deadlock on Postgres. The reserved slug table keeps the only unique index.
	 * The server URL and the preview URL find the server through the new pointer indexes.
	 */
	private async dropUniqueServerSlug(context: MigrationContext) {
		const {
			schemaBuilder: { createIndex, dropIndex },
		} = context;
		await dropIndex(serverTable, ['slug'], { customIndexName: oldServerSlugIndex(context) });
		await createIndex(serverTable, ['publishedVersionId']);
		await createIndex(serverTable, ['draftVersionId']);
	}

	/** Nullable first: the backfill sets both columns, then `finishToolColumns` makes them NOT NULL. */
	private async addToolColumns({ schemaBuilder: { addColumns, column } }: MigrationContext) {
		await addColumns(
			toolTable,
			[
				column('versionId').uuid.comment('The version that holds this tool row'),
				column('key').uuid.comment(
					'Stays the same across versions, so a changed tool is not a removed and an added one',
				),
			],
			{ recreatesOnSqlite: true },
		);
	}

	private async addConnectionTarget({ schemaBuilder: { addColumns, column } }: MigrationContext) {
		await addColumns(
			connectionTable,
			[
				column('target')
					.varchar(16)
					.primary.default("'published'")
					.withEnumCheck(['published', 'preview'])
					.comment('The URL that the client connected to: the server URL or the preview URL'),
			],
			{ recreatesOnSqlite: true },
		);
	}

	private async addToolCallColumns({
		schemaBuilder: { addColumns, addForeignKey, column, createIndex },
	}: MigrationContext) {
		await addColumns(
			toolCallTable,
			[
				column('versionId').uuid.comment(
					'The version that answered the call. NULL for calls before versions existed',
				),
				column('isPreview')
					.bool.notNull.default(false)
					.comment('Whether the call came through the preview URL'),
			],
			{ recreatesOnSqlite: true },
		);
		await addForeignKey(
			toolCallTable,
			'versionId',
			[versionTable, 'id'],
			undefined,
			// A log row outlives its version.
			'SET NULL',
		);
		await createIndex(toolCallTable, ['versionId']);
		// The Logs tab filters by published and preview calls.
		await createIndex(toolCallTable, ['serverId', 'isPreview', 'id']);
	}

	/** Each server, also a deleted one, gets version 1 from its current state, and both pointers. */
	private async publishExistingServers({ escape, runQuery, runInBatches }: MigrationContext) {
		const servers = escape.tableName(serverTable);
		const versions = escape.tableName(versionTable);
		const events = escape.tableName(publishEventTable);
		await runInBatches<ServerRow>(
			`SELECT id, name, slug, description, ${escape.columnName('createdById')} FROM ${servers} ORDER BY id`,
			async (rows) => {
				for (const row of rows) {
					const versionId = uuidv7();
					await runQuery(
						`INSERT INTO ${versions} (id, ${escape.columnName('serverId')}, number, name, slug, description, ${escape.columnName('createdById')})
						VALUES (:versionId, :serverId, 1, :name, :slug, :description, :createdById)`,
						{
							versionId,
							serverId: row.id,
							name: row.name,
							slug: row.slug,
							description: row.description,
							createdById: row.createdById,
						},
					);
					await runQuery(
						`UPDATE ${servers} SET ${escape.columnName('draftVersionId')} = :versionId, ${escape.columnName('publishedVersionId')} = :versionId WHERE id = :serverId`,
						{ versionId, serverId: row.id },
					);
					await runQuery(
						`INSERT INTO ${events} (${escape.columnName('serverId')}, ${escape.columnName('versionId')}, event, ${escape.columnName('userId')})
						VALUES (:serverId, :versionId, 'published', :userId)`,
						{ serverId: row.id, versionId, userId: row.createdById },
					);
				}
			},
		);
	}

	/**
	 * The reserved slug table now holds every slug that a server uses, not only its old ones. It
	 * decides which server owns a slug.
	 */
	private async reserveCurrentSlugs({ escape, runQuery }: MigrationContext) {
		// SQLite needs the WHERE clause to read ON CONFLICT as the upsert clause of the INSERT.
		const reserved = escape.tableName(reservedSlugTable);
		const servers = escape.tableName(serverTable);
		await runQuery(
			`INSERT INTO ${reserved} (slug, ${escape.columnName('serverId')})
			SELECT slug, id FROM ${servers} WHERE 1 = 1
			ON CONFLICT (slug) DO NOTHING`,
		);
	}

	/** Each tool goes to version 1 of its server, and its id becomes its stable key. */
	private async moveToolsToVersions({ escape, runQuery }: MigrationContext) {
		const tools = escape.tableName(toolTable);
		const servers = escape.tableName(serverTable);
		const versionId = escape.columnName('versionId');
		const serverId = escape.columnName('serverId');
		await runQuery(
			`UPDATE ${tools} SET
				${versionId} = (SELECT s.${escape.columnName('draftVersionId')} FROM ${servers} s WHERE s.id = ${tools}.${serverId}),
				${escape.columnName('key')} = id`,
		);
	}

	private async finishToolColumns(context: MigrationContext) {
		const {
			schemaBuilder: { addNotNull, addForeignKey, createIndex, dropIndex },
		} = context;
		await addNotNull(toolTable, 'versionId', { recreatesOnSqlite: true });
		await addNotNull(toolTable, 'key', { recreatesOnSqlite: true });
		await addForeignKey(toolTable, 'versionId', [versionTable, 'id'], undefined, 'CASCADE');
		// Tool names are unique in each version, not in each server.
		await dropIndex(toolTable, ['serverId', 'toolName'], {
			customIndexName: oldToolNameIndex(context),
		});
		await createIndex(toolTable, ['versionId', 'toolName'], true);
		await createIndex(toolTable, ['serverId']);
	}

	private async copyVersionsBackToServers({ escape, runQuery }: MigrationContext) {
		const servers = escape.tableName(serverTable);
		const versions = escape.tableName(versionTable);
		const served = this.servedVersionSql(escape, servers);
		for (const field of ['name', 'slug', 'description'].map(escape.columnName)) {
			await runQuery(
				`UPDATE ${servers} SET ${field} = (SELECT v.${field} FROM ${versions} v WHERE v.id = ${served})
				WHERE ${served} IS NOT NULL`,
			);
		}
	}

	/** The old schema keeps only old slugs in the reserved slug table, not the current one. */
	private async unreserveCurrentSlugs({ escape, runQuery }: MigrationContext) {
		const reserved = escape.tableName(reservedSlugTable);
		const servers = escape.tableName(serverTable);
		await runQuery(
			`DELETE FROM ${reserved} WHERE EXISTS (
				SELECT 1 FROM ${servers} s
				WHERE s.id = ${reserved}.${escape.columnName('serverId')} AND s.slug = ${reserved}.slug
			)`,
		);
	}

	/**
	 * Keeps the tools of the published version, or else of the draft. Loses the tool rows of the
	 * other versions. The call log rows of these tools lose their tool id.
	 */
	private async keepOnlyServedTools({ escape, runQuery }: MigrationContext) {
		const tools = escape.tableName(toolTable);
		const servers = escape.tableName(serverTable);
		const calls = escape.tableName(toolCallTable);
		const versionId = escape.columnName('versionId');
		const toolId = escape.columnName('toolId');
		const served = this.servedVersionSql(escape, 's');
		const otherVersionTools = `SELECT t.id FROM ${tools} t WHERE NOT EXISTS (
			SELECT 1 FROM ${servers} s WHERE s.id = t.${escape.columnName('serverId')} AND ${served} = t.${versionId}
		)`;
		// SQLite turns off foreign keys for this migration, so the SET NULL of the log does not run.
		await runQuery(
			`UPDATE ${calls} SET ${toolId} = NULL WHERE ${toolId} IN (${otherVersionTools})`,
		);
		await runQuery(`DELETE FROM ${tools} WHERE id IN (${otherVersionTools})`);
	}

	/** Loses the connections to preview URLs, which the old schema cannot hold. */
	private async deletePreviewConnections({ escape, runQuery }: MigrationContext) {
		await runQuery(
			`DELETE FROM ${escape.tableName(connectionTable)} WHERE ${escape.columnName('target')} = 'preview'`,
		);
	}

	/**
	 * Drops columns together with their enum checks. When SQLite rebuilds a table, it keeps a CHECK
	 * whose column is gone and then reads the column name as a string, so every row fails the check.
	 * Thus on SQLite the checks go out in the same rebuild. Postgres drops them with the column.
	 */
	private async dropColumnsWithChecks(context: MigrationContext, table: string, columns: string[]) {
		const {
			isSqlite,
			queryRunner,
			tablePrefix,
			schemaBuilder: { dropColumns },
		} = context;
		if (!isSqlite) {
			await dropColumns(table, columns, { recreatesOnSqlite: true });
			return;
		}
		const tableName = `${tablePrefix}${table}`;
		const loaded = await queryRunner.getTable(tableName);
		if (!loaded) throw new UnexpectedError(`Table "${tableName}" not found`);
		const checkNames = new Set(columns.map((column) => `CHK_${tableName}_${column}`));
		loaded.checks = loaded.checks.filter((check) => !checkNames.has(check.name ?? ''));
		await queryRunner.dropColumns(loaded, columns);
	}

	/** The published version of the server row `server`, or else its draft. */
	private servedVersionSql(escape: MigrationContext['escape'], server: string) {
		return `COALESCE(${server}.${escape.columnName('publishedVersionId')}, ${server}.${escape.columnName('draftVersionId')})`;
	}
}

/** The unique index on the slug came from `withIndexOn` in CreateMcpServerTables1795765972133. */
function oldServerSlugIndex({ queryRunner, tablePrefix }: MigrationContext) {
	return queryRunner.connection.namingStrategy.indexName(`${tablePrefix}${serverTable}`, ['slug']);
}

/**
 * The unique index on (serverId, toolName) came from `withIndexOn` in CreateMcpServerTables1795765972133.
 * TypeORM named it with its naming strategy, not with the DSL name.
 */
function oldToolNameIndex({ queryRunner, tablePrefix }: MigrationContext) {
	return queryRunner.connection.namingStrategy.indexName(`${tablePrefix}${toolTable}`, [
		'serverId',
		'toolName',
	]);
}
