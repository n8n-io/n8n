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

import { indexColumnsInOrder } from './shared/index-columns';

const MIGRATION_NAME = 'AddExecutionLedgerParkedOccurredAtIndex1796649787897';
const INDEX_NAME = 'execution_ledger_parked_occurredAt_id';

describe('AddExecutionLedgerParkedOccurredAtIndex migration', () => {
	let dataSource: DataSource;

	async function withContext<T>(fn: (context: TestMigrationContext) => Promise<T>): Promise<T> {
		const context = createTestMigrationContext(dataSource);
		try {
			return await fn(context);
		} finally {
			await context.queryRunner.release();
		}
	}

	beforeAll(async () => {
		await Container.get(DbConnection).init();
		dataSource = Container.get(DataSource);
	});

	beforeEach(async () => {
		await withContext(async (context) => await context.queryRunner.clearDatabase());
		await initDbUpToMigration(MIGRATION_NAME);
		await runSingleMigration(MIGRATION_NAME);
		dataSource = Container.get(DataSource);
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	it('indexes occurredAt with id trailing for ordered pruning batches', async () => {
		const columns = await withContext(
			async (context) => await indexColumnsInOrder(context, INDEX_NAME),
		);

		expect(columns).toEqual(['occurredAt', 'id']);
	});

	it('drops the index on revert and recreates it on re-run', async () => {
		await undoLastSingleMigration();
		dataSource = Container.get(DataSource);

		expect(
			await withContext(async (context) => await indexColumnsInOrder(context, INDEX_NAME)),
		).toBeUndefined();

		await runSingleMigration(MIGRATION_NAME);
		dataSource = Container.get(DataSource);

		expect(
			await withContext(async (context) => await indexColumnsInOrder(context, INDEX_NAME)),
		).toEqual(['occurredAt', 'id']);
	});
});
