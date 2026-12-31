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

const migration = 'CreateAgentGoldCaseAndComparisonTables1796836889833';

const tables = [
	'agent_gold_case',
	'agent_model_comparison',
	'agent_model_comparison_run',
	'agent_model_comparison_recording',
];

describe('Gold case and model comparison tables migration', () => {
	let dataSource: DataSource;

	beforeAll(async () => {
		await Container.get(DbConnection).init();
		dataSource = Container.get(DataSource);
	});

	beforeEach(async () => {
		await withContext(async ({ queryRunner }) => await queryRunner.clearDatabase());
		await initDbUpToMigration(migration);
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

	const tableOf = async (name: string) =>
		await withContext(
			async ({ queryRunner, tablePrefix }) => await queryRunner.getTable(`${tablePrefix}${name}`),
		);

	it('keys the gold cases, the comparisons and the runs by a UUID', async () => {
		await runSingleMigration(migration);

		for (const name of tables.slice(0, 3)) {
			const table = await tableOf(name);
			expect(table?.primaryColumns.map((column) => column.name)).toEqual(['id']);
			expect(table?.findColumnByName('id')?.type).toBe(
				dataSource.options.type === 'postgres' ? 'uuid' : 'varchar',
			);
		}
	});

	it('keys a recording by its comparison and its gold case, with a foreign key to each', async () => {
		await runSingleMigration(migration);

		const table = await tableOf('agent_model_comparison_recording');

		expect(table?.findColumnByName('id')).toBeUndefined();
		expect(table?.primaryColumns.map((column) => column.name).sort()).toEqual([
			'comparisonId',
			'goldCaseId',
		]);
		// The referenced name can carry a schema and a table prefix.
		const parentOf = (name: string) =>
			name
				.split('.')
				.at(-1)
				?.replace(/^.*?(agent_)/, '$1');
		expect(
			table?.foreignKeys
				.map(
					(key) =>
						`${key.columnNames.join(',')} -> ${parentOf(key.referencedTableName)}.${key.referencedColumnNames.join(',')} ${key.onDelete}`,
				)
				.sort(),
		).toEqual([
			'comparisonId -> agent_model_comparison.id CASCADE',
			'goldCaseId -> agent_gold_case.id CASCADE',
		]);
	});

	it('has no project column on a comparison, and indexes the gold case of a run', async () => {
		await runSingleMigration(migration);

		const comparison = await tableOf('agent_model_comparison');
		const run = await tableOf('agent_model_comparison_run');

		expect(comparison?.findColumnByName('projectId')).toBeUndefined();
		expect(run?.indices.map((index) => index.columnNames.join(','))).toEqual(
			expect.arrayContaining(['comparisonId', 'goldCaseId']),
		);
	});

	it('drops every table on rollback and creates them again', async () => {
		await runSingleMigration(migration);

		await undoLastSingleMigration();
		for (const name of tables) expect(await tableOf(name)).toBeUndefined();

		await runSingleMigration(migration);
		for (const name of tables) expect(await tableOf(name)).toBeDefined();
	});
});
