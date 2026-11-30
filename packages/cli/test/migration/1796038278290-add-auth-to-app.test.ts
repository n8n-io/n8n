import {
	createTestMigrationContext,
	initDbUpToMigration,
	runSingleMigration,
	undoLastSingleMigration,
} from '@n8n/backend-test-utils';
import { DbConnection } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

const MIGRATION_NAME = 'AddAuthToApp1796038278290';

async function authColumn() {
	const context = createTestMigrationContext(Container.get(DataSource));
	try {
		const table = await context.queryRunner.getTable(`${context.tablePrefix}app`);
		return table?.findColumnByName('auth');
	} finally {
		await context.queryRunner.release();
	}
}

describe('AddAuthToApp migration', () => {
	beforeAll(async () => {
		await Container.get(DbConnection).init();
		const context = createTestMigrationContext(Container.get(DataSource));
		await context.queryRunner.clearDatabase();
		await context.queryRunner.release();
		await initDbUpToMigration(MIGRATION_NAME);
	});

	afterAll(async () => await Container.get(DbConnection).close());

	it('adds a nullable auth column, removes it on revert, and adds it again', async () => {
		expect(await authColumn()).toBeUndefined();

		await runSingleMigration(MIGRATION_NAME);
		expect((await authColumn())?.isNullable).toBe(true);

		await undoLastSingleMigration();
		expect(await authColumn()).toBeUndefined();

		await runSingleMigration(MIGRATION_NAME);
		expect(await authColumn()).toBeDefined();
	});
});
