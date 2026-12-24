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
import { jsonParse } from 'n8n-workflow';

const migration = 'AddInputsToAgentModelComparisonRun1798030000002';
// These ids are uuid columns on Postgres.
const IDENTITY_ID = '01890000-0000-7000-8000-000000000001';
const CASE_ID = '01890000-0000-7000-8000-000000000002';
const COMPARISON_ID = '01890000-0000-7000-8000-000000000003';
const RUN_ID = '01890000-0000-7000-8000-000000000004';
// A run whose gold case the user removed.
const ORPHAN_RUN_ID = '01890000-0000-7000-8000-000000000005';

describe('Agent model comparison run goal and user messages migration', () => {
	let dataSource: DataSource;

	beforeAll(async () => {
		await Container.get(DbConnection).init();
		dataSource = Container.get(DataSource);
	});

	beforeEach(async () => {
		await withContext(async ({ queryRunner }) => await queryRunner.clearDatabase());
		await initDbUpToMigration(migration);
		await withContext(async ({ escape, runQuery }) => {
			const insert = async (table: string, row: Record<string, string | number>) =>
				await runQuery(
					`INSERT INTO ${escape.tableName(table)} (${Object.keys(row).map(escape.columnName).join(', ')}) VALUES (${Object.keys(
						row,
					)
						.map((key) => `:${key}`)
						.join(', ')})`,
					row,
				);
			await insert('project', { id: 'project-1', name: 'Project', type: 'team' });
			await insert('user', { id: IDENTITY_ID, kind: 'service', roleSlug: 'global:agent' });
			await insert('agents', {
				id: 'agent-1',
				name: 'Agent',
				projectId: 'project-1',
				identityId: IDENTITY_ID,
			});
			await insert('agent_gold_case', {
				id: CASE_ID,
				agentId: 'agent-1',
				threadId: 'thread-1',
				state: 'gold',
				userMessages: JSON.stringify(['Where is my order?', 'It is order 42']),
				goal: 'Find the order',
			});
			await insert('agent_model_comparison', {
				id: COMPARISON_ID,
				agentId: 'agent-1',
				status: 'completed',
				baseline: '{}',
				models: '[]',
				repeats: 1,
			});
			await insert('agent_model_comparison_run', {
				id: RUN_ID,
				comparisonId: COMPARISON_ID,
				goldCaseId: CASE_ID,
				originalThreadId: 'thread-1',
				caseTitle: 'Case',
				modelKey: 'openai/gpt-4o@c1',
				model: 'openai/gpt-4o',
				repeatIndex: 0,
				status: 'completed',
			});
			await insert('agent_model_comparison_run', {
				id: ORPHAN_RUN_ID,
				comparisonId: COMPARISON_ID,
				originalThreadId: 'thread-2',
				caseTitle: 'Removed case',
				modelKey: 'openai/gpt-4o@c1',
				model: 'openai/gpt-4o',
				repeatIndex: 0,
				status: 'completed',
			});
		});
	});

	async function goalsById() {
		return await withContext(async ({ escape, runQuery }) => {
			const rows = await runQuery<Array<{ id: string; goal: string | null }>>(
				`SELECT ${escape.columnName('id')}, ${escape.columnName('goal')} FROM ${escape.tableName('agent_model_comparison_run')}`,
			);
			return Object.fromEntries(rows.map(({ id, goal }) => [id, goal]));
		});
	}

	async function userMessagesById() {
		return await withContext(async ({ escape, runQuery }) => {
			const rows = await runQuery<Array<{ id: string; userMessages: unknown }>>(
				`SELECT ${escape.columnName('id')}, ${escape.columnName('userMessages')} FROM ${escape.tableName('agent_model_comparison_run')}`,
			);
			// SQLite gives the JSON as text, Postgres gives it parsed.
			return Object.fromEntries(
				rows.map(({ id, userMessages }) => [
					id,
					typeof userMessages === 'string' ? jsonParse<unknown>(userMessages) : userMessages,
				]),
			);
		});
	}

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

	async function expectRunKept() {
		await withContext(async ({ escape, runQuery, isSqlite }) => {
			expect(
				await runQuery(
					`SELECT ${escape.columnName('id')}, ${escape.columnName('goldCaseId')} FROM ${escape.tableName('agent_model_comparison_run')} ORDER BY ${escape.columnName('id')}`,
				),
			).toEqual([
				{ id: RUN_ID, goldCaseId: CASE_ID },
				{ id: ORPHAN_RUN_ID, goldCaseId: null },
			]);

			if (isSqlite) {
				expect(await runQuery('PRAGMA foreign_key_check')).toEqual([]);
			}
		});
	}

	it('adds nullable goal and user messages columns and keeps the runs', async () => {
		await runSingleMigration(migration);

		await withContext(async ({ queryRunner, tablePrefix }) => {
			const table = await queryRunner.getTable(`${tablePrefix}agent_model_comparison_run`);
			expect(table?.findColumnByName('goal')?.isNullable).toBe(true);
			expect(table?.findColumnByName('userMessages')?.isNullable).toBe(true);
		});
		await expectRunKept();
	});

	it('saves the current goal of the gold case on the existing runs', async () => {
		await runSingleMigration(migration);

		// A later edit of the gold case must not change the goal of the existing runs.
		await withContext(async ({ escape, runQuery }) => {
			await runQuery(
				`UPDATE ${escape.tableName('agent_gold_case')} SET ${escape.columnName('goal')} = 'Another goal'`,
			);
		});

		expect(await goalsById()).toEqual({ [RUN_ID]: 'Find the order', [ORPHAN_RUN_ID]: null });
	});

	it('saves the current user messages of the gold case on the existing runs', async () => {
		await runSingleMigration(migration);

		// A later turn of the chat must not change the user messages of the existing runs.
		await withContext(async ({ escape, runQuery }) => {
			await runQuery(
				`UPDATE ${escape.tableName('agent_gold_case')} SET ${escape.columnName('userMessages')} = :messages`,
				{ messages: JSON.stringify(['Where is my order?', 'It is order 42', 'Thanks']) },
			);
		});

		expect(await userMessagesById()).toEqual({
			[RUN_ID]: ['Where is my order?', 'It is order 42'],
			[ORPHAN_RUN_ID]: null,
		});
	});

	it('reverts the goal and user messages columns, keeps the runs, and runs again', async () => {
		await runSingleMigration(migration);
		await undoLastSingleMigration();

		await withContext(async ({ queryRunner, tablePrefix }) => {
			const table = await queryRunner.getTable(`${tablePrefix}agent_model_comparison_run`);
			expect(table?.findColumnByName('goal')).toBeUndefined();
			expect(table?.findColumnByName('userMessages')).toBeUndefined();
		});
		await expectRunKept();

		await runSingleMigration(migration);
		await expectRunKept();
	});
});
