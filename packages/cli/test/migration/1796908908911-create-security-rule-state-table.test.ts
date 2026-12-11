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

const migration = 'CreateSecurityRuleStateTable1796908908911';

describe('CreateSecurityRuleStateTable1796908908911', () => {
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
			const table = await queryRunner.getTable(`${tablePrefix}security_rule_state`);
			return table?.columns.map(({ name }) => name).sort();
		});
	}

	async function insertDecision({ escape, runQuery }: TestMigrationContext, decision: string) {
		const columns = ['ruleId', 'ranAt', 'decision'].map((name) => escape.columnName(name));
		await runQuery(
			`INSERT INTO ${escape.tableName('security_rule_state')} (${columns.join(', ')}) VALUES (:ruleId, :ranAt, :decision)`,
			{ ruleId: 'git-node-risk', ranAt: new Date(), decision },
		);
	}

	it('creates the table, removes it on revert, and creates it again', async () => {
		expect(await getColumns()).toBeUndefined();

		await runSingleMigration(migration);
		const created = ['createdAt', 'decision', 'ranAt', 'ruleId', 'updatedAt'];
		expect(await getColumns()).toEqual(created);

		await undoLastSingleMigration();
		expect(await getColumns()).toBeUndefined();

		await runSingleMigration(migration);
		expect(await getColumns()).toEqual(created);
	});

	it('stores an allowed decision', async () => {
		await runSingleMigration(migration);

		await withContext(async (context) => {
			await insertDecision(context, 'kept');
			const rows = await context.runQuery<Array<{ decision: string }>>(
				`SELECT ${context.escape.columnName('decision')} FROM ${context.escape.tableName('security_rule_state')}`,
			);
			expect(rows).toEqual([{ decision: 'kept' }]);
		});
	});

	it('refuses a decision outside the allowed values', async () => {
		await runSingleMigration(migration);

		await withContext(async (context) => {
			await expect(insertDecision(context, 'maybe')).rejects.toThrow();
		});
	});
});
