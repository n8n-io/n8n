import {
	createTestMigrationContext,
	initDbUpToMigration,
	runSingleMigration,
	undoLastSingleMigration,
	type TestMigrationContext,
} from '@n8n/backend-test-utils';
import { DbConnection } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { v7 as uuidv7 } from 'uuid';

<<<<<<<< HEAD:packages/cli/test/migration/1797451109202-add-mcp-server-versions.test.ts
const migrationName = 'AddMcpServerVersions1797451109202';
========
const migrationName = 'AddMcpServerVersions1797443973155';
>>>>>>>> 2a3da04dccc:packages/cli/test/migration/1797443973155-add-mcp-server-versions.test.ts

type Seed = {
	userId: string;
	clientId: string;
	serverId: string;
	deletedServerId: string;
	emptyServerId: string;
	toolIds: string[];
};

describe('AddMcpServerVersions migration', () => {
	let dataSource: DataSource;

	beforeAll(async () => {
		await Container.get(DbConnection).init();
		dataSource = Container.get(DataSource);
	});

	beforeEach(async () => {
		await withContext(async ({ queryRunner }) => await queryRunner.clearDatabase());
		await initDbUpToMigration(migrationName);
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	async function withContext<T>(run: (context: TestMigrationContext) => Promise<T>): Promise<T> {
		const context = createTestMigrationContext(dataSource);
		try {
			return await run(context);
		} finally {
			await context.queryRunner.release();
		}
	}

	async function insert(table: string, row: Record<string, unknown>) {
		await withContext(async ({ escape, runQuery }) => {
			const columns = Object.keys(row);
			await runQuery(
				`INSERT INTO ${escape.tableName(table)} (${columns.map(escape.columnName).join(', ')})
				 VALUES (${columns.map((column) => `:${column}`).join(', ')})`,
				row,
			);
		});
	}

	async function select<T>(table: string, columns: string[], orderBy = 'id'): Promise<T[]> {
		return await withContext(async ({ escape, runQuery }) => {
			return await runQuery<T[]>(
				`SELECT ${columns.map(escape.columnName).join(', ')} FROM ${escape.tableName(table)}
				 ORDER BY ${escape.columnName(orderBy)}`,
			);
		});
	}

	async function hasColumn(table: string, column: string) {
		return await withContext(
			async ({ queryRunner, tablePrefix }) =>
				await queryRunner.hasColumn(`${tablePrefix}${table}`, column),
		);
	}

	async function hasTable(table: string) {
		return await withContext(
			async ({ queryRunner, tablePrefix }) => await queryRunner.hasTable(`${tablePrefix}${table}`),
		);
	}

	/** Servers, tools, a connection, a call, and an old slug, as the previous release wrote them. */
	async function seedPreviousRelease(): Promise<Seed> {
		const projectId = uuidv7();
		await insert('project', { id: projectId, name: 'Marketing', type: 'team' });
		const userId = uuidv7();
		await insert('user', {
			id: userId,
			email: `${userId}@example.com`,
			firstName: 'Test',
			lastName: 'User',
			password: 'password',
			roleSlug: 'global:member',
		});
		const clientId = uuidv7();
		await insert('oauth_clients', {
			id: clientId,
			name: 'Claude Code',
			redirectUris: '[]',
			grantTypes: '[]',
		});

		const serverId = uuidv7();
		await insert('mcp_server', {
			id: serverId,
			projectId,
			createdById: userId,
			name: 'Sales tools',
			slug: 'sales-tools',
			description: 'Pipeline numbers',
		});
		await insert('mcp_server_reserved_slug', { slug: 'old-sales-tools', serverId });

		const deletedServerId = uuidv7();
		await insert('mcp_server', {
			id: deletedServerId,
			projectId,
			name: 'Gone',
			slug: 'gone-tools',
			deletedAt: new Date(),
		});
		const emptyServerId = uuidv7();
		await insert('mcp_server', {
			id: emptyServerId,
			projectId,
			name: 'Empty',
			slug: 'empty-tools',
		});

		const toolIds = [uuidv7(), uuidv7()];
		for (const [position, toolId] of toolIds.entries()) {
			await insert('mcp_server_tool', {
				id: toolId,
				serverId,
				kind: 'workflow',
				targetId: `wf-${position}`,
				toolName: `tool_${position}`,
				position,
			});
		}
		await insert('mcp_server_connection', {
			serverId,
			userId,
			oauthClientId: clientId,
			clientName: 'Claude Code',
		});
		await insert('mcp_server_tool_call', {
			serverId,
			toolId: toolIds[0],
			toolName: 'tool_0',
			toolKind: 'workflow',
			targetId: 'wf-0',
			clientName: 'Claude Code',
			status: 'success',
			durationMs: 10,
		});

		return { userId, clientId, serverId, deletedServerId, emptyServerId, toolIds };
	}

	type ServerRow = {
		id: string;
		name: string;
		slug: string;
		draftVersionId: string | null;
		publishedVersionId: string | null;
		previewAccess: string;
	};

	const serverColumns = [
		'id',
		'name',
		'slug',
		'draftVersionId',
		'publishedVersionId',
		'previewAccess',
	];

	it('writes a published v1 for each server, deleted ones included, with both pointers on it', async () => {
		const seed = await seedPreviousRelease();

		await runSingleMigration(migrationName);

		const servers = await select<ServerRow>('mcp_server', serverColumns);
		const versions = await select<{
			id: string;
			serverId: string;
			number: number;
			name: string;
			slug: string;
			description: string;
			createdById: string | null;
		}>('mcp_server_version', [
			'id',
			'serverId',
			'number',
			'name',
			'slug',
			'description',
			'createdById',
		]);
		expect(versions).toHaveLength(3);
		for (const server of servers) {
			const version = versions.find((v) => v.serverId === server.id);
			expect(version).toMatchObject({ number: 1, name: server.name, slug: server.slug });
			expect(server.draftVersionId).toBe(version?.id);
			expect(server.publishedVersionId).toBe(version?.id);
			expect(server.previewAccess).toBe('editors');
		}
		expect(versions.find((v) => v.serverId === seed.serverId)).toMatchObject({
			description: 'Pipeline numbers',
			createdById: seed.userId,
		});

		const events = await select<{
			serverId: string;
			versionId: string;
			event: string;
			userId: string | null;
		}>('mcp_server_publish_event', ['serverId', 'versionId', 'event', 'userId']);
		expect(events).toHaveLength(3);
		expect(events.every((e) => e.event === 'published')).toBe(true);
		expect(events.find((e) => e.serverId === seed.serverId)?.userId).toBe(seed.userId);
	});

	it('moves the tools into v1 with key = id, so that the published URL lists the same tools', async () => {
		const seed = await seedPreviousRelease();

		await runSingleMigration(migrationName);

		const [server] = (await select<ServerRow>('mcp_server', serverColumns)).filter(
			(s) => s.id === seed.serverId,
		);
		const tools = await select<{ id: string; key: string; versionId: string }>('mcp_server_tool', [
			'id',
			'key',
			'versionId',
		]);
		expect(tools.map((t) => t.id).sort()).toEqual([...seed.toolIds].sort());
		for (const tool of tools) {
			expect(tool.key).toBe(tool.id);
			expect(tool.versionId).toBe(server.publishedVersionId);
		}
	});

	it('serves the same tools at the published URL, through the lookup of the runtime', async () => {
		await seedPreviousRelease();

		await runSingleMigration(migrationName);

		// The runtime finds the server by the slug of its published version, then lists the tools
		// of that version in their order. The same two queries, in SQL.
		const listed = await withContext(async ({ escape, runQuery }) => {
			const col = escape.columnName;
			return await runQuery<Array<{ toolName: string; key: string }>>(
				`SELECT t.${col('toolName')}, t.${col('key')}
				 FROM ${escape.tableName('mcp_server')} s
				 JOIN ${escape.tableName('mcp_server_version')} v ON v.id = s.${col('publishedVersionId')}
				 JOIN ${escape.tableName('mcp_server_tool')} t ON t.${col('versionId')} = v.id
				 WHERE v.slug = :slug AND s.${col('deletedAt')} IS NULL
				 ORDER BY t.${col('position')}`,
				{ slug: 'sales-tools' },
			);
		});
		expect(listed.map((t) => t.toolName)).toEqual(['tool_0', 'tool_1']);
	});

	it('drops the unique index of the slug copy and indexes both pointers', async () => {
		await runSingleMigration(migrationName);

		const indices = await withContext(async ({ queryRunner, tablePrefix }) => {
			const table = await queryRunner.getTable(`${tablePrefix}mcp_server`);
			return (table?.indices ?? []).map((index) => ({
				columns: index.columnNames,
				unique: index.isUnique,
			}));
		});
		expect(indices.filter((index) => index.columns.includes('slug'))).toEqual([]);
		expect(indices).toContainEqual({ columns: ['publishedVersionId'], unique: false });
		expect(indices).toContainEqual({ columns: ['draftVersionId'], unique: false });
	});

	it('reserves the slug of each server and keeps the old reservations', async () => {
		const seed = await seedPreviousRelease();

		await runSingleMigration(migrationName);

		const reserved = await select<{ slug: string; serverId: string }>(
			'mcp_server_reserved_slug',
			['slug', 'serverId'],
			'slug',
		);
		expect(reserved).toEqual([
			{ slug: 'empty-tools', serverId: seed.emptyServerId },
			{ slug: 'gone-tools', serverId: seed.deletedServerId },
			{ slug: 'old-sales-tools', serverId: seed.serverId },
			{ slug: 'sales-tools', serverId: seed.serverId },
		]);
	});

	it('gives connections the target "published" and keeps call rows with a null version', async () => {
		const seed = await seedPreviousRelease();

		await runSingleMigration(migrationName);

		expect(
			await select<{ target: string }>('mcp_server_connection', ['target'], 'serverId'),
		).toEqual([{ target: 'published' }]);
		const [call] = await select<{ toolId: string; versionId: string | null; isPreview: unknown }>(
			'mcp_server_tool_call',
			['toolId', 'versionId', 'isPreview'],
		);
		expect(call.toolId).toBe(seed.toolIds[0]);
		expect(call.versionId).toBeNull();
		expect(Boolean(call.isPreview)).toBe(false);
	});

	it('makes tool names unique in each version, not in each server', async () => {
		const seed = await seedPreviousRelease();
		await runSingleMigration(migrationName);
		const [server] = (await select<ServerRow>('mcp_server', serverColumns)).filter(
			(s) => s.id === seed.serverId,
		);
		const nextVersionId = uuidv7();
		await insert('mcp_server_version', {
			id: nextVersionId,
			serverId: seed.serverId,
			name: 'Sales tools',
			slug: 'sales-tools',
		});
		const tool = (versionId: string) => ({
			id: uuidv7(),
			key: seed.toolIds[0],
			serverId: seed.serverId,
			versionId,
			kind: 'workflow',
			targetId: 'wf-0',
			toolName: 'tool_0',
		});

		await insert('mcp_server_tool', tool(nextVersionId));
		await expect(
			insert('mcp_server_tool', tool(server.draftVersionId as string)),
		).rejects.toThrow();
	});

	describe('down', () => {
		/** A save after the upgrade: a new draft v2 with a new name and slug, and a copy of one tool. */
		async function saveDraftAfterUpgrade(seed: Seed) {
			const draftId = uuidv7();
			await insert('mcp_server_version', {
				id: draftId,
				serverId: seed.serverId,
				name: 'Revenue tools',
				slug: 'revenue-tools',
			});
			await insert('mcp_server_reserved_slug', { slug: 'revenue-tools', serverId: seed.serverId });
			const copiedToolId = uuidv7();
			await insert('mcp_server_tool', {
				id: copiedToolId,
				key: seed.toolIds[0],
				serverId: seed.serverId,
				versionId: draftId,
				kind: 'workflow',
				targetId: 'wf-0',
				toolName: 'tool_0',
			});
			await insert('mcp_server_tool_call', {
				serverId: seed.serverId,
				toolId: copiedToolId,
				versionId: draftId,
				isPreview: true,
				toolName: 'tool_0',
				toolKind: 'workflow',
				targetId: 'wf-0',
				clientName: 'Claude Code',
				status: 'success',
				durationMs: 10,
			});
			await insert('mcp_server_connection', {
				serverId: seed.serverId,
				userId: seed.userId,
				oauthClientId: seed.clientId,
				target: 'preview',
				clientName: 'Claude Code',
			});
			await withContext(async ({ escape, runQuery }) => {
				await runQuery(
					`UPDATE ${escape.tableName('mcp_server')} SET ${escape.columnName('draftVersionId')} = :draftId
					 WHERE id = :serverId`,
					{ draftId, serverId: seed.serverId },
				);
			});
			return { draftId, copiedToolId };
		}

		it('copies the published version back, keeps its tools, and loses the draft and preview rows', async () => {
			const seed = await seedPreviousRelease();
			await runSingleMigration(migrationName);
			await saveDraftAfterUpgrade(seed);

			await undoLastSingleMigration();

			const servers = await select<{ id: string; name: string; slug: string }>('mcp_server', [
				'id',
				'name',
				'slug',
			]);
			expect(servers.find((s) => s.id === seed.serverId)).toMatchObject({
				name: 'Sales tools',
				slug: 'sales-tools',
			});
			expect(
				(await select<{ id: string }>('mcp_server_tool', ['id'])).map((t) => t.id).sort(),
			).toEqual([...seed.toolIds].sort());
			const calls = await select<{ toolId: string | null }>('mcp_server_tool_call', ['toolId']);
			expect(calls.map((c) => c.toolId)).toEqual([seed.toolIds[0], null]);
			expect(await select('mcp_server_connection', ['serverId'], 'serverId')).toHaveLength(1);
			expect(
				(await select<{ slug: string }>('mcp_server_reserved_slug', ['slug'], 'slug')).map(
					(r) => r.slug,
				),
			).toEqual(['old-sales-tools', 'revenue-tools']);
		});

		it('copies the draft back for a server without a published version', async () => {
			const seed = await seedPreviousRelease();
			await runSingleMigration(migrationName);
			const { copiedToolId } = await saveDraftAfterUpgrade(seed);
			await withContext(async ({ escape, runQuery }) => {
				await runQuery(
					`UPDATE ${escape.tableName('mcp_server')} SET ${escape.columnName('publishedVersionId')} = NULL
					 WHERE id = :serverId`,
					{ serverId: seed.serverId },
				);
			});

			await undoLastSingleMigration();

			const servers = await select<{ id: string; name: string; slug: string }>('mcp_server', [
				'id',
				'name',
				'slug',
			]);
			expect(servers.find((s) => s.id === seed.serverId)).toMatchObject({
				name: 'Revenue tools',
				slug: 'revenue-tools',
			});
			const tools = await select<{ id: string; serverId: string }>('mcp_server_tool', [
				'id',
				'serverId',
			]);
			expect(tools.map((t) => t.id)).toEqual([copiedToolId]);
		});

		it('restores the old schema, and the migration runs again on it', async () => {
			const seed = await seedPreviousRelease();
			await runSingleMigration(migrationName);

			await undoLastSingleMigration();

			expect(await hasTable('mcp_server_version')).toBe(false);
			expect(await hasTable('mcp_server_publish_event')).toBe(false);
			expect(await hasColumn('mcp_server', 'draftVersionId')).toBe(false);
			expect(await hasColumn('mcp_server', 'publishedVersionId')).toBe(false);
			expect(await hasColumn('mcp_server', 'previewAccess')).toBe(false);
			expect(await hasColumn('mcp_server_tool', 'versionId')).toBe(false);
			expect(await hasColumn('mcp_server_tool', 'key')).toBe(false);
			expect(await hasColumn('mcp_server_connection', 'target')).toBe(false);
			expect(await hasColumn('mcp_server_tool_call', 'versionId')).toBe(false);
			expect(await hasColumn('mcp_server_tool_call', 'isPreview')).toBe(false);
			// The rows of the tables that reference the rebuilt tables are still there.
			expect(await select('mcp_server_tool', ['id'])).toHaveLength(2);
			expect(await select('mcp_server_connection', ['serverId'], 'serverId')).toHaveLength(1);
			expect(await select('mcp_server_tool_call', ['id'])).toHaveLength(1);
			// Tool names are unique in each server again.
			await expect(
				insert('mcp_server_tool', {
					id: uuidv7(),
					serverId: seed.serverId,
					kind: 'workflow',
					targetId: 'wf-9',
					toolName: 'tool_0',
				}),
			).rejects.toThrow();

			await runSingleMigration(migrationName);

			expect(await select('mcp_server_version', ['id'])).toHaveLength(3);
		});
	});
});
