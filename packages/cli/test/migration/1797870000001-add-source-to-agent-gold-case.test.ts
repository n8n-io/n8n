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

const migration = 'AddSourceToAgentGoldCase1797870000001';
// These ids are uuid columns on Postgres.
const IDENTITY_ID = '01890000-0000-7000-8000-000000000001';
const CASE_ID = '01890000-0000-7000-8000-000000000002';
const COMPARISON_ID = '01890000-0000-7000-8000-000000000003';
const RUN_ID = '01890000-0000-7000-8000-000000000004';

describe('Agent gold case source migration', () => {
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
				userMessages: '[]',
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
			await insert('agent_model_comparison_recording', {
				comparisonId: COMPARISON_ID,
				goldCaseId: CASE_ID,
				entries: '[]',
			});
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

	async function expectChildRowsKept() {
		await withContext(async ({ escape, runQuery, isSqlite }) => {
			expect(
				await runQuery(
					`SELECT ${escape.columnName('goldCaseId')} FROM ${escape.tableName('agent_model_comparison_run')}`,
				),
			).toEqual([{ goldCaseId: CASE_ID }]);
			expect(
				await runQuery(
					`SELECT ${escape.columnName('goldCaseId')} FROM ${escape.tableName('agent_model_comparison_recording')}`,
				),
			).toEqual([{ goldCaseId: CASE_ID }]);

			if (isSqlite) {
				expect(await runQuery('PRAGMA foreign_key_check')).toEqual([]);
			}
		});
	}

	it('marks existing gold cases as manual and keeps their runs and recordings', async () => {
		await runSingleMigration(migration);

		await withContext(async ({ escape, runQuery }) => {
			expect(
				await runQuery(
					`SELECT ${escape.columnName('source')} FROM ${escape.tableName('agent_gold_case')}`,
				),
			).toEqual([{ source: 'manual' }]);
			await expect(
				runQuery(
					`UPDATE ${escape.tableName('agent_gold_case')} SET ${escape.columnName('source')} = 'other'`,
				),
			).rejects.toThrow();
		});
		await expectChildRowsKept();
	});

	it('reverts the source column, keeps the runs and recordings, and runs again', async () => {
		await runSingleMigration(migration);
		await undoLastSingleMigration();

		await withContext(async ({ queryRunner, tablePrefix }) => {
			const table = await queryRunner.getTable(`${tablePrefix}agent_gold_case`);
			expect(table?.findColumnByName('source')).toBeUndefined();
			expect(table?.checks.map((check) => check.name)).not.toContain(
				`CHK_${tablePrefix}agent_gold_case_source`,
			);
		});
		await expectChildRowsKept();

		await runSingleMigration(migration);
		await expectChildRowsKept();
	});
});
