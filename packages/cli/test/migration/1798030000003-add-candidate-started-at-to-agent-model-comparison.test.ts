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

const migration = 'AddCandidateStartedAtToAgentModelComparison1798030000003';
// These ids are uuid columns on Postgres.
const IDENTITY_ID = '01890000-0000-7000-8000-000000000001';
const RAN_ID = '01890000-0000-7000-8000-000000000002';
// A comparison whose runs never started.
const NOT_STARTED_ID = '01890000-0000-7000-8000-000000000003';
// A comparison with no runs.
const EMPTY_ID = '01890000-0000-7000-8000-000000000004';

const CANDIDATE = 'openai/gpt-4o@c1';
const OTHER = 'anthropic/claude-sonnet-4@c2';
const NEVER_STARTED = 'openrouter/amazon/nova@c3';

describe('Agent model comparison candidate start migration', () => {
	let dataSource: DataSource;

	beforeAll(async () => {
		await Container.get(DbConnection).init();
		dataSource = Container.get(DataSource);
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

	beforeEach(async () => {
		await withContext(async ({ queryRunner }) => await queryRunner.clearDatabase());
		await initDbUpToMigration(migration);
		await withContext(async ({ escape, runQuery, isSqlite }) => {
			const insert = async (table: string, row: Record<string, string | number | boolean>) =>
				await runQuery(
					`INSERT INTO ${escape.tableName(table)} (${Object.keys(row).map(escape.columnName).join(', ')}) VALUES (${Object.keys(
						row,
					)
						.map((key) => `:${key}`)
						.join(', ')})`,
					row,
				);
			// SQLite keeps the times as text in UTC.
			const at = (seconds: number) =>
				isSqlite ? `2026-01-01 00:00:0${seconds}.000` : `2026-01-01T00:00:0${seconds}.000Z`;
			let runNumber = 10;
			const run = async (
				comparisonId: string,
				modelKey: string,
				isBaseline: boolean,
				startedAt?: string,
			) =>
				await insert('agent_model_comparison_run', {
					id: `01890000-0000-7000-8000-0000000000${runNumber++}`,
					comparisonId,
					originalThreadId: 'thread-1',
					caseTitle: 'Case',
					modelKey,
					model: modelKey.split('@')[0],
					isBaseline,
					repeatIndex: 0,
					status: startedAt ? 'completed' : 'queued',
					...(startedAt ? { startedAt } : {}),
				});

			await insert('project', { id: 'project-1', name: 'Project', type: 'team' });
			await insert('user', { id: IDENTITY_ID, kind: 'service', roleSlug: 'global:agent' });
			await insert('agents', {
				id: 'agent-1',
				name: 'Agent',
				projectId: 'project-1',
				identityId: IDENTITY_ID,
			});
			for (const id of [RAN_ID, NOT_STARTED_ID, EMPTY_ID]) {
				await insert('agent_model_comparison', {
					id,
					agentId: 'agent-1',
					status: 'completed',
					baseline: '{}',
					models: '[]',
					repeats: 2,
				});
			}
			// The baseline started first, but it is not a candidate.
			await run(RAN_ID, 'openai/gpt-4o-mini@c1', true, at(1));
			await run(RAN_ID, CANDIDATE, false, at(5));
			await run(RAN_ID, CANDIDATE, false, at(3));
			await run(RAN_ID, OTHER, false, at(4));
			await run(RAN_ID, NEVER_STARTED, false);
			await run(NOT_STARTED_ID, CANDIDATE, false);
		});
	});

	async function startsById() {
		return await withContext(async ({ escape, runQuery }) => {
			const rows = await runQuery<Array<{ id: string; candidateStartedAt: unknown }>>(
				`SELECT ${escape.columnName('id')}, ${escape.columnName('candidateStartedAt')} FROM ${escape.tableName('agent_model_comparison')}`,
			);
			// SQLite gives the JSON as text, Postgres gives it parsed.
			return Object.fromEntries(
				rows.map(({ id, candidateStartedAt }) => [
					id,
					typeof candidateStartedAt === 'string'
						? jsonParse<unknown>(candidateStartedAt)
						: candidateStartedAt,
				]),
			);
		});
	}

	async function expectRowsKept() {
		await withContext(async ({ escape, runQuery, isSqlite }) => {
			const comparisons = await runQuery<unknown[]>(
				`SELECT ${escape.columnName('id')} FROM ${escape.tableName('agent_model_comparison')}`,
			);
			const runs = await runQuery<unknown[]>(
				`SELECT ${escape.columnName('id')} FROM ${escape.tableName('agent_model_comparison_run')}`,
			);
			expect(comparisons).toHaveLength(3);
			expect(runs).toHaveLength(6);
			if (isSqlite) {
				expect(await runQuery('PRAGMA foreign_key_check')).toEqual([]);
			}
		});
	}

	const BACKFILLED = {
		[CANDIDATE]: '2026-01-01T00:00:03.000Z',
		[OTHER]: '2026-01-01T00:00:04.000Z',
	};

	it('adds a nullable column and keeps the comparisons and their runs', async () => {
		await runSingleMigration(migration);

		await withContext(async ({ queryRunner, tablePrefix }) => {
			const table = await queryRunner.getTable(`${tablePrefix}agent_model_comparison`);
			expect(table?.findColumnByName('candidateStartedAt')?.isNullable).toBe(true);
		});
		await expectRowsKept();
	});

	it('saves the first start of each started candidate, and NULL for a comparison with none', async () => {
		await runSingleMigration(migration);

		expect(await startsById()).toEqual({
			[RAN_ID]: BACKFILLED,
			[NOT_STARTED_ID]: null,
			[EMPTY_ID]: null,
		});
	});

	it('reverts the column, keeps the rows, and runs again', async () => {
		await runSingleMigration(migration);
		await undoLastSingleMigration();

		await withContext(async ({ queryRunner, tablePrefix }) => {
			const table = await queryRunner.getTable(`${tablePrefix}agent_model_comparison`);
			expect(table?.findColumnByName('candidateStartedAt')).toBeUndefined();
		});
		await expectRowsKept();

		await runSingleMigration(migration);
		expect((await startsById())[RAN_ID]).toEqual(BACKFILLED);
		await expectRowsKept();
	});
});
