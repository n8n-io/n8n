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

const migrationName = 'AddConnectorKindToMcpServerTools1796752006952';

describe('AddConnectorKindToMcpServerTools migration', () => {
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
		context = createTestMigrationContext(dataSource);
	});

	afterEach(async () => {
		if (!context.queryRunner.isReleased) await context.queryRunner.release();
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	/** Runs a migration step with no connection held, so the small Postgres test pool has room. */
	async function migrate(step: () => Promise<void>) {
		if (!context.queryRunner.isReleased) await context.queryRunner.release();
		await step();
		context = createTestMigrationContext(dataSource);
	}

	async function insert(table: string, row: Record<string, unknown>) {
		const { escape, runQuery } = context;
		const columns = Object.keys(row);
		await runQuery(
			`INSERT INTO ${escape.tableName(table)} (${columns.map(escape.columnName).join(', ')})
			 VALUES (${columns.map((column) => `:${column}`).join(', ')})`,
			row,
		);
	}

	async function column(table: string, name: string) {
		const { escape, runQuery } = context;
		const rows = await runQuery<Array<Record<string, string | null>>>(
			`SELECT ${escape.columnName(name)} FROM ${escape.tableName(table)} ORDER BY ${escape.columnName(name)}`,
		);
		return rows.map((row) => row[name]);
	}

	async function seedServer() {
		const projectId = uuidv7();
		await insert('project', { id: projectId, name: 'Test project', type: 'team' });
		const serverId = uuidv7();
		await insert('mcp_server', {
			id: serverId,
			projectId,
			name: 'My AI tools',
			slug: `my-ai-tools-${serverId.slice(-8)}`,
		});
		const toolId = uuidv7();
		await insert('mcp_server_tool', {
			id: toolId,
			serverId,
			kind: 'workflow',
			targetId: 'wf-1',
			toolName: 'get_pipeline',
		});
		await insert('mcp_server_tool_call', {
			serverId,
			toolId,
			toolName: 'get_pipeline',
			toolKind: 'workflow',
			targetId: 'wf-1',
			clientName: 'Claude Code',
			status: 'success',
			durationMs: 120,
		});
		return { serverId, toolId };
	}

	async function insertConnector(serverId: string) {
		const connectorId = uuidv7();
		await insert('mcp_server_tool', {
			id: connectorId,
			serverId,
			kind: 'connector',
			toolName: 'notion',
		});
		await insert('mcp_server_tool_call', {
			serverId,
			toolId: connectorId,
			toolName: 'notion_search',
			toolKind: 'connector',
			clientName: 'Claude Code',
			status: 'success',
			durationMs: 80,
		});
		return connectorId;
	}

	it('accepts connector tools and calls, and keeps the tool of each logged call', async () => {
		const { serverId, toolId } = await seedServer();
		await expect(insertConnector(serverId)).rejects.toThrow();

		await migrate(async () => await runSingleMigration(migrationName));
		const connectorId = await insertConnector(serverId);

		await expect(
			insert('mcp_server_tool', { id: uuidv7(), serverId, kind: 'webhook', toolName: 'x' }),
		).rejects.toThrow();
		expect(await column('mcp_server_tool_call', 'toolId')).toEqual([toolId, connectorId].sort());
	});

	it('removes connectors and their calls on revert, and accepts them again after up()', async () => {
		const { serverId, toolId } = await seedServer();
		await migrate(async () => await runSingleMigration(migrationName));
		await insertConnector(serverId);

		await migrate(async () => await undoLastSingleMigration());

		expect(await column('mcp_server_tool', 'kind')).toEqual(['workflow']);
		expect(await column('mcp_server_tool_call', 'toolKind')).toEqual(['workflow']);
		expect(await column('mcp_server_tool_call', 'toolId')).toEqual([toolId]);
		await expect(insertConnector(serverId)).rejects.toThrow();

		await migrate(async () => await runSingleMigration(migrationName));
		await expect(insertConnector(serverId)).resolves.toBeTruthy();
	});
});
