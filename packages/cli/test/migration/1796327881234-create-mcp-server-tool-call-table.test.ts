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

const migrationName = 'CreateMcpServerToolCallTable1796327881234';
const tableName = 'mcp_server_tool_call';

describe('CreateMcpServerToolCallTable migration', () => {
	let dataSource: DataSource;
	let context: TestMigrationContext;

	beforeAll(async () => {
		await Container.get(DbConnection).init();
		dataSource = Container.get(DataSource);
	});

	beforeEach(async () => {
		context = createTestMigrationContext(dataSource);
		await context.queryRunner.clearDatabase();
		await context.queryRunner.release();
		await initDbUpToMigration(migrationName);
		await runSingleMigration(migrationName);
		context = createTestMigrationContext(dataSource);
	});

	afterEach(async () => {
		if (!context.queryRunner.isReleased) await context.queryRunner.release();
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	async function insert(table: string, row: Record<string, unknown>) {
		const { escape, runQuery } = context;
		const columns = Object.keys(row);
		await runQuery(
			`INSERT INTO ${escape.tableName(table)} (${columns.map(escape.columnName).join(', ')})
			 VALUES (${columns.map((column) => `:${column}`).join(', ')})`,
			row,
		);
	}

	async function count(table: string) {
		const { escape, runQuery } = context;
		const [row] = await runQuery<Array<{ count: number | string }>>(
			`SELECT COUNT(*) AS ${escape.columnName('count')} FROM ${escape.tableName(table)}`,
		);
		return Number(row.count);
	}

	async function seedPrerequisites() {
		const projectId = uuidv7();
		await insert('project', { id: projectId, name: 'Test project', type: 'team' });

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
			name: 'Sales tools',
			slug: `sales-tools-${serverId.slice(-8)}`,
		});

		const toolId = uuidv7();
		await insert('mcp_server_tool', {
			id: toolId,
			serverId,
			kind: 'workflow',
			targetId: 'wf-1',
			toolName: 'get_pipeline',
		});

		return { projectId, userId, clientId, serverId, toolId };
	}

	async function insertToolCall(serverId: string, overrides: Record<string, unknown> = {}) {
		await insert(tableName, {
			serverId,
			toolName: 'get_pipeline',
			toolKind: 'workflow',
			targetId: 'wf-1',
			clientName: 'Claude Code',
			status: 'success',
			durationMs: 120,
			...overrides,
		});
	}

	it('generates an integer id and sets startedAt by default', async () => {
		const { serverId, toolId, userId, clientId } = await seedPrerequisites();
		await insertToolCall(serverId, { toolId, userId, oauthClientId: clientId });
		const { escape, runQuery } = context;

		const [row] = await runQuery<Array<{ id: number; startedAt: Date | string }>>(
			`SELECT ${['id', 'startedAt'].map(escape.columnName).join(', ')}
			 FROM ${escape.tableName(tableName)}`,
		);

		expect(Number(row.id)).toBeGreaterThan(0);
		expect(row.startedAt).toBeTruthy();
	});

	it('accepts only the allowed tool kinds and statuses', async () => {
		const { serverId } = await seedPrerequisites();

		await insertToolCall(serverId, { toolKind: 'workflow', status: 'success' });
		await insertToolCall(serverId, { toolKind: 'node', targetId: null, status: 'error' });
		await insertToolCall(serverId, { toolKind: 'agent', status: 'success' });
		await insertToolCall(serverId, { toolKind: 'skill', status: 'error' });
		await insertToolCall(serverId, { toolKind: 'workflow', status: 'unfinished' });

		await expect(insertToolCall(serverId, { toolKind: 'webhook' })).rejects.toThrow();
		await expect(insertToolCall(serverId, { status: 'running' })).rejects.toThrow();
		expect(await count(tableName)).toBe(5);
	});

	it('deletes tool call rows when the server is deleted', async () => {
		const { serverId, toolId, userId, clientId } = await seedPrerequisites();
		await insertToolCall(serverId, { toolId, userId, oauthClientId: clientId });
		const { escape, runQuery } = context;

		await runQuery(
			`DELETE FROM ${escape.tableName('mcp_server')} WHERE ${escape.columnName('id')} = :id`,
			{ id: serverId },
		);

		expect(await count(tableName)).toBe(0);
	});

	it('keeps the log row and clears toolId, userId, and oauthClientId when those records are deleted', async () => {
		const { serverId, toolId, userId, clientId } = await seedPrerequisites();
		await insertToolCall(serverId, {
			toolId,
			userId,
			oauthClientId: clientId,
			clientName: 'Claude Code',
			toolName: 'get_pipeline',
		});
		const { escape, runQuery } = context;

		await runQuery(
			`DELETE FROM ${escape.tableName('mcp_server_tool')} WHERE ${escape.columnName('id')} = :id`,
			{ id: toolId },
		);
		await runQuery(
			`DELETE FROM ${escape.tableName('user')} WHERE ${escape.columnName('id')} = :id`,
			{ id: userId },
		);
		await runQuery(
			`DELETE FROM ${escape.tableName('oauth_clients')} WHERE ${escape.columnName('id')} = :id`,
			{ id: clientId },
		);

		const [row] = await runQuery<
			Array<{
				toolId: string | null;
				userId: string | null;
				oauthClientId: string | null;
				toolName: string;
				clientName: string;
			}>
		>(
			`SELECT ${['toolId', 'userId', 'oauthClientId', 'toolName', 'clientName']
				.map(escape.columnName)
				.join(', ')}
			 FROM ${escape.tableName(tableName)}`,
		);

		expect(row).toEqual({
			toolId: null,
			userId: null,
			oauthClientId: null,
			toolName: 'get_pipeline',
			clientName: 'Claude Code',
		});
	});

	it('reverts a populated table and can run again', async () => {
		const { serverId, toolId, userId, clientId } = await seedPrerequisites();
		await insertToolCall(serverId, { toolId, userId, oauthClientId: clientId });
		await context.queryRunner.release();

		await undoLastSingleMigration();
		context = createTestMigrationContext(dataSource);
		expect(await context.queryRunner.hasTable(`${context.tablePrefix}${tableName}`)).toBe(false);
		await context.queryRunner.release();

		await runSingleMigration(migrationName);
		context = createTestMigrationContext(dataSource);
		expect(await context.queryRunner.hasTable(`${context.tablePrefix}${tableName}`)).toBe(true);
		await insertToolCall(serverId);
		expect(await count(tableName)).toBe(1);
	});
});
