import {
	createTestMigrationContext,
	initDbUpToMigration,
	runSingleMigration,
	undoLastSingleMigration,
} from '@n8n/backend-test-utils';
import { DbConnection } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

const MIGRATION_NAME = 'DropProjectExecutionLimitTable1796229655822';
const TABLE = 'project_execution_limit';

describe('DropProjectExecutionLimitTable migration', () => {
	let dataSource: DataSource;

	beforeAll(async () => {
		const dbConnection = Container.get(DbConnection);
		await dbConnection.init();
		dataSource = Container.get(DataSource);
		const context = createTestMigrationContext(dataSource);
		await context.queryRunner.clearDatabase();
		await context.queryRunner.release();
		await initDbUpToMigration(MIGRATION_NAME);
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	const hasTable = async () => {
		const context = createTestMigrationContext(dataSource);
		const exists = await context.queryRunner.hasTable(`${context.tablePrefix}${TABLE}`);
		await context.queryRunner.release();
		return exists;
	};

	it('drops the single project limit table, restores it on down and can be re-applied', async () => {
		expect(await hasTable()).toBe(true);

		await runSingleMigration(MIGRATION_NAME);
		expect(await hasTable()).toBe(false);

		await undoLastSingleMigration();
		const context = createTestMigrationContext(dataSource);
		const prefixed = (table: string) => `${context.tablePrefix}${table}`;
		const restored = await context.queryRunner.getTable(prefixed(TABLE));
		expect(restored?.columns.map(({ name }) => name).sort()).toEqual([
			'createdAt',
			'maxExecutions',
			'projectId',
			'updatedAt',
		]);
		expect(restored?.foreignKeys).toEqual([
			expect.objectContaining({
				columnNames: ['projectId'],
				referencedTableName: prefixed('project'),
				onDelete: 'CASCADE',
			}),
		]);
		await context.queryRunner.release();

		await runSingleMigration(MIGRATION_NAME);
		expect(await hasTable()).toBe(false);
	});
});
