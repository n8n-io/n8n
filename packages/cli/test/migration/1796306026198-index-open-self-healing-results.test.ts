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

const migration = 'IndexOpenSelfHealingResults1796306026198';

describe('IndexOpenSelfHealingResults1796306026198', () => {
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

	async function getResultIndexes() {
		return await withContext(async ({ queryRunner, tablePrefix }) => {
			const table = await queryRunner.getTable(`${tablePrefix}self_healing_result`);
			return {
				hasOpenExecutionIndex:
					table?.indices.some(
						(index) =>
							index.name === `IDX_${tablePrefix}self_healing_result_executionId` &&
							index.columnNames.length === 1 &&
							index.columnNames[0] === 'executionId' &&
							Boolean(index.where?.includes('open')),
					) ?? false,
				hasOpenWorkflowIndex:
					table?.indices.some(
						(index) =>
							index.name === `IDX_${tablePrefix}self_healing_result_workflowId` &&
							index.columnNames.length === 1 &&
							index.columnNames[0] === 'workflowId' &&
							Boolean(index.where?.includes('open')),
					) ?? false,
				hasFullWorkflowFkIndex:
					table?.indices.some(
						(index) =>
							index.name !== `IDX_${tablePrefix}self_healing_result_workflowId` &&
							index.columnNames.length === 1 &&
							index.columnNames[0] === 'workflowId' &&
							!index.where,
					) ?? false,
			};
		});
	}

	it('adds partial open-result indexes, removes them on revert without dropping the FK index, and reapplies cleanly', async () => {
		expect(await getResultIndexes()).toEqual({
			hasOpenExecutionIndex: false,
			hasOpenWorkflowIndex: false,
			hasFullWorkflowFkIndex: true,
		});

		await runSingleMigration(migration);
		expect(await getResultIndexes()).toEqual({
			hasOpenExecutionIndex: true,
			hasOpenWorkflowIndex: true,
			hasFullWorkflowFkIndex: true,
		});

		await undoLastSingleMigration();
		expect(await getResultIndexes()).toEqual({
			hasOpenExecutionIndex: false,
			hasOpenWorkflowIndex: false,
			hasFullWorkflowFkIndex: true,
		});

		await runSingleMigration(migration);
		expect(await getResultIndexes()).toEqual({
			hasOpenExecutionIndex: true,
			hasOpenWorkflowIndex: true,
			hasFullWorkflowFkIndex: true,
		});
	});
});
