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

const migration = 'DropRuntimeRevisionFromAgents1798037486342';

const userId = '00000000-0000-4000-8000-000000000001';

describe('DropRuntimeRevisionFromAgents1798037486342', () => {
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
			await runQuery(
				`INSERT INTO ${escape.tableName('user')} (${escape.columnName('id')}, ${escape.columnName('roleSlug')}) VALUES ('${userId}', 'global:member')`,
			);
			await runQuery(
				`INSERT INTO ${escape.tableName('agents')} (${['id', 'name', 'projectId', 'identityId', 'runtimeRevision'].map(escape.columnName).join(', ')}) VALUES ('agent-1', 'Agent', 'project-1', '${userId}', 3)`,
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

	async function hasRuntimeRevisionColumn(): Promise<boolean> {
		return await withContext(async ({ isSqlite, tablePrefix, runQuery }) => {
			const table = `${tablePrefix}agents`;
			if (isSqlite) {
				const rows = await runQuery<Array<{ name: string }>>(`PRAGMA table_info("${table}")`);
				return rows.some(({ name }) => name === 'runtimeRevision');
			}
			const rows = await runQuery<Array<{ column_name: string }>>(
				"SELECT column_name FROM information_schema.columns WHERE table_name = :table AND column_name = 'runtimeRevision'",
				{ table },
			);
			return rows.length > 0;
		});
	}

	it('drops runtimeRevision without touching referencing rows and round-trips on revert', async () => {
		expect(await hasRuntimeRevisionColumn()).toBe(true);

		await runSingleMigration(migration);
		expect(await hasRuntimeRevisionColumn()).toBe(false);
		await withContext(async ({ escape, runQuery }) => {
			expect(
				await runQuery(`SELECT ${escape.columnName('id')} FROM ${escape.tableName('agents')}`),
			).toEqual([{ id: 'agent-1' }]);
			expect(
				await runQuery(
					`SELECT ${escape.columnName('id')} FROM ${escape.tableName('agent_execution_threads')}`,
				),
			).toEqual([{ id: 'thread-1' }]);
		});

		await undoLastSingleMigration();
		expect(await hasRuntimeRevisionColumn()).toBe(true);
		await withContext(async ({ escape, runQuery }) => {
			expect(
				await runQuery(
					`SELECT ${escape.columnName('runtimeRevision')} FROM ${escape.tableName('agents')} WHERE ${escape.columnName('id')} = 'agent-1'`,
				),
			).toEqual([{ runtimeRevision: 0 }]);
			expect(
				await runQuery(
					`SELECT ${escape.columnName('id')} FROM ${escape.tableName('agent_execution_threads')}`,
				),
			).toEqual([{ id: 'thread-1' }]);
		});

		await runSingleMigration(migration);
		expect(await hasRuntimeRevisionColumn()).toBe(false);
	});
});
