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

const migration = 'CreateHardeningRuleStateTable1797518783040';

describe('CreateHardeningRuleStateTable1797518783040', () => {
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

	async function getColumns() {
		return await withContext(async ({ queryRunner, tablePrefix }) => {
			const table = await queryRunner.getTable(`${tablePrefix}hardening_rule_state`);
			return table?.columns.map(({ name }) => name).sort();
		});
	}

	async function insertScanResult({ escape, runQuery }: TestMigrationContext, scanResult: string) {
		const columns = ['ruleId', 'ranAt', 'scanResult'].map((name) => escape.columnName(name));
		await runQuery(
			`INSERT INTO ${escape.tableName('hardening_rule_state')} (${columns.join(', ')}) VALUES (:ruleId, :ranAt, :scanResult)`,
			{ ruleId: 'git-node-risk', ranAt: new Date(), scanResult },
		);
	}

	it('creates the table, removes it on revert, and creates it again', async () => {
		expect(await getColumns()).toBeUndefined();

		await runSingleMigration(migration);
		const created = ['createdAt', 'ranAt', 'ruleId', 'scanResult', 'updatedAt'];
		expect(await getColumns()).toEqual(created);

		await undoLastSingleMigration();
		expect(await getColumns()).toBeUndefined();

		await runSingleMigration(migration);
		expect(await getColumns()).toEqual(created);
	});

	it('stores a JSON scan result', async () => {
		await runSingleMigration(migration);

		await withContext(async (context) => {
			await insertScanResult(context, JSON.stringify({ decision: 'kept' }));
			const rows = await context.runQuery<Array<{ ruleId: string }>>(
				`SELECT ${context.escape.columnName('ruleId')} FROM ${context.escape.tableName('hardening_rule_state')}`,
			);
			expect(rows).toEqual([{ ruleId: 'git-node-risk' }]);
		});
	});
});
