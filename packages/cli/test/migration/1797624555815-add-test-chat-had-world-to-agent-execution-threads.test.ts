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

const MIGRATION_NAME = 'AddTestChatHadWorldToAgentExecutionThreads1797624555815';

describe('AddTestChatHadWorldToAgentExecutionThreads migration', () => {
	let projectId: string;
	let agentId: string;
	let threadId: string;

	async function withContext<T>(fn: (context: TestMigrationContext) => Promise<T>): Promise<T> {
		const context = createTestMigrationContext(Container.get(DataSource));
		try {
			return await fn(context);
		} finally {
			await context.queryRunner.release();
		}
	}

	async function insert(
		context: TestMigrationContext,
		table: string,
		values: Record<string, string>,
	) {
		const columns = Object.keys(values);
		await context.runQuery(
			`INSERT INTO ${context.escape.tableName(table)}
			 (${columns.map(context.escape.columnName).join(', ')})
			 VALUES (${columns.map((name) => `:${name}`).join(', ')})`,
			values,
		);
	}

	async function insertThread(context: TestMigrationContext, id: string) {
		await insert(context, 'agent_execution_threads', {
			id,
			projectId,
			agentId,
			agentName: 'Test chat agent',
		});
	}

	async function readThreads() {
		return await withContext(
			async ({ escape, runQuery }) =>
				await runQuery<Array<Record<string, unknown>>>(
					`SELECT * FROM ${escape.tableName('agent_execution_threads')} ORDER BY ${escape.columnName('id')}`,
				),
		);
	}

	async function hadWorldColumn() {
		return await withContext(async ({ queryRunner, tablePrefix }) =>
			(await queryRunner.getTable(`${tablePrefix}agent_execution_threads`))?.findColumnByName(
				'testChatHadWorld',
			),
		);
	}

	beforeAll(async () => await Container.get(DbConnection).init());

	beforeEach(async () => {
		await withContext(async (context) => await context.queryRunner.clearDatabase());
		await initDbUpToMigration(MIGRATION_NAME);

		projectId = randomUUID();
		agentId = randomUUID();
		threadId = randomUUID();
		const identityId = randomUUID();
		await withContext(async (context) => {
			await insert(context, 'user', { id: identityId, kind: 'service', roleSlug: 'global:agent' });
			await insert(context, 'project', { id: projectId, name: 'Test chat project', type: 'team' });
			await insert(context, 'agents', {
				id: agentId,
				projectId,
				identityId,
				name: 'Test chat agent',
				integrations: '[]',
				tools: '{}',
				skills: '{}',
			});
			await insertThread(context, threadId);
			await insert(context, 'agent_execution', {
				id: randomUUID(),
				threadId,
				status: 'success',
			});
		});
	});

	afterAll(async () => await Container.get(DbConnection).close());

	it('adds a required column that is false for existing and new chats', async () => {
		const before = await readThreads();

		await runSingleMigration(MIGRATION_NAME);

		const column = await hadWorldColumn();
		expect(column).toMatchObject({ type: 'boolean', isNullable: false });
		// SQLite has no column comments.
		if (await withContext(async ({ isPostgres }) => isPostgres)) {
			expect(column?.comment).toContain('had a simulated world');
		}
		expect(await readThreads()).toEqual(
			before.map((thread) => ({ ...thread, testChatHadWorld: expect.anything() })),
		);
		const newThreadId = randomUUID();
		await withContext(async (context) => await insertThread(context, newThreadId));
		// SQLite returns 0 and PostgreSQL returns false.
		expect((await readThreads()).map((thread) => Boolean(thread.testChatHadWorld))).toEqual([
			false,
			false,
		]);
	});

	it('removes the column on revert and keeps the chats and their execution records', async () => {
		const before = await readThreads();
		await runSingleMigration(MIGRATION_NAME);
		await withContext(async ({ escape, runQuery }) => {
			await runQuery(
				`UPDATE ${escape.tableName('agent_execution_threads')} SET ${escape.columnName('testChatHadWorld')} = true`,
			);
		});

		await undoLastSingleMigration();

		expect(await hadWorldColumn()).toBeUndefined();
		expect(await readThreads()).toEqual(before);
		const executions = await withContext(
			async ({ escape, runQuery }) =>
				await runQuery<unknown[]>(`SELECT * FROM ${escape.tableName('agent_execution')}`),
		);
		expect(executions).toHaveLength(1);
	});
});
