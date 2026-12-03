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

const migration = 'IndexSelfHealingResultExecutionId1796306026198';

describe('IndexSelfHealingResultExecutionId1796306026198', () => {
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

	async function hasExecutionIdIndex() {
		return await withContext(async ({ queryRunner, tablePrefix }) => {
			const table = await queryRunner.getTable(`${tablePrefix}self_healing_result`);
			return (
				table?.indices.some(
					(index) => index.columnNames.length === 1 && index.columnNames[0] === 'executionId',
				) ?? false
			);
		});
	}

	it('adds the executionId index, removes it on revert, and reapplies cleanly', async () => {
		expect(await hasExecutionIdIndex()).toBe(false);

		await runSingleMigration(migration);
		expect(await hasExecutionIdIndex()).toBe(true);

		await undoLastSingleMigration();
		expect(await hasExecutionIdIndex()).toBe(false);

		await runSingleMigration(migration);
		expect(await hasExecutionIdIndex()).toBe(true);
	});
});
