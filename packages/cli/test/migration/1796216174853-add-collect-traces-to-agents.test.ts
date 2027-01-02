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
import { randomUUID } from 'node:crypto';

const migration = 'AddCollectTracesToAgents1796216174853';

describe('Agent trace collection migration', () => {
	let dataSource: DataSource;

	beforeAll(async () => {
		await Container.get(DbConnection).init();
		dataSource = Container.get(DataSource);
	});

	beforeEach(async () => {
		await withContext(async ({ queryRunner }) => await queryRunner.clearDatabase());
		await initDbUpToMigration(migration);
		await withContext(async ({ escape, runQuery }) => {
			await runQuery(
				`INSERT INTO ${escape.tableName('project')} (${escape.columnName('id')}, ${escape.columnName('name')}, ${escape.columnName('type')}) VALUES ('project-1', 'Project', 'team')`,
			);
			const identityId = randomUUID();
			await runQuery(
				`INSERT INTO ${escape.tableName('user')} (${['id', 'kind', 'roleSlug'].map(escape.columnName).join(', ')}) VALUES (:identityId, 'service', :roleSlug)`,
				{ identityId, roleSlug: 'global:agent' },
			);
			await runQuery(
				`INSERT INTO ${escape.tableName('agents')} (${['id', 'name', 'projectId', 'identityId'].map(escape.columnName).join(', ')}) VALUES ('agent-1', 'Agent', 'project-1', :identityId)`,
				{ identityId },
			);
			await runQuery(
				`INSERT INTO ${escape.tableName('agent_execution_threads')} (${['id', 'agentId', 'agentName', 'projectId'].map(escape.columnName).join(', ')}) VALUES ('thread-1', 'agent-1', 'Agent', 'project-1')`,
			);
		});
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

	async function readAgentSessions({ escape, runQuery }: TestMigrationContext) {
		return await runQuery(
			`SELECT ${escape.columnName('id')} FROM ${escape.tableName('agent_execution_threads')}`,
		);
	}

	it('turns collection off for existing agents and keeps their sessions', async () => {
		await runSingleMigration(migration);

		await withContext(async (context) => {
			const { escape, runQuery } = context;
			const rows = await runQuery<Array<{ collectTraces: boolean | number }>>(
				`SELECT ${escape.columnName('collectTraces')} FROM ${escape.tableName('agents')}`,
			);
			expect(rows.map((row) => Boolean(row.collectTraces))).toEqual([false]);
			expect(await readAgentSessions(context)).toEqual([{ id: 'thread-1' }]);
		});
	});

	it('removes the column on revert and can run again', async () => {
		await runSingleMigration(migration);
		await undoLastSingleMigration();

		await withContext(async (context) => {
			const agentTable = await context.queryRunner.getTable(`${context.tablePrefix}agents`);
			expect(agentTable?.findColumnByName('collectTraces')).toBeUndefined();
			expect(await readAgentSessions(context)).toEqual([{ id: 'thread-1' }]);
		});

		await runSingleMigration(migration);
		await withContext(async (context) => {
			const agentTable = await context.queryRunner.getTable(`${context.tablePrefix}agents`);
			expect(agentTable?.findColumnByName('collectTraces')?.isNullable).toBe(false);
		});
	});
});
