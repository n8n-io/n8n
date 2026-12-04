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
import { randomUUID } from 'node:crypto';

const MIGRATION_NAME = 'DropProjectExecutionLimitTable1796389107112';
const TABLE = 'project_execution_limit';

describe('DropProjectExecutionLimitTable migration', () => {
	let dataSource: DataSource;
	let context: TestMigrationContext;

	const tableName = () => `${context.tablePrefix}${TABLE}`;

	beforeEach(async () => {
		const dbConnection = Container.get(DbConnection);
		await dbConnection.init();
		dataSource = Container.get(DataSource);

		const setup = createTestMigrationContext(dataSource);
		await setup.queryRunner.clearDatabase();
		await setup.queryRunner.release();

		await initDbUpToMigration(MIGRATION_NAME);
		context = createTestMigrationContext(dataSource);
	});

	afterEach(async () => {
		await context.queryRunner.release();
		await Container.get(DbConnection).close();
	});

	async function insertProject() {
		const id = randomUUID();
		const now = new Date();
		await context.runQuery(
			`INSERT INTO ${context.escape.tableName('project')} ("id", "name", "type", "customTelemetryTags", "createdAt", "updatedAt")
			 VALUES (:id, :name, :type, :tags, :createdAt, :updatedAt)`,
			{ id, name: 'Project', type: 'team', tags: '[]', createdAt: now, updatedAt: now },
		);
		return id;
	}

	async function insertLimit(projectId: string, maxExecutions: number) {
		const now = new Date();
		await context.runQuery(
			`INSERT INTO ${context.escape.tableName(TABLE)} ("projectId", "maxExecutions", "createdAt", "updatedAt")
			 VALUES (:projectId, :maxExecutions, :createdAt, :updatedAt)`,
			{ projectId, maxExecutions, createdAt: now, updatedAt: now },
		);
	}

	async function countRows(table: string) {
		const rows = await context.runQuery<Array<{ c: number }>>(
			`SELECT COUNT(*) as c FROM ${context.escape.tableName(table)}`,
		);
		return Number(rows[0].c);
	}

	async function runMigration() {
		// Release the connection: on SQLite the migration waits for its write lock.
		await context.queryRunner.release();
		await runSingleMigration(MIGRATION_NAME);
		context = createTestMigrationContext(dataSource);
	}

	it('drops the table and its rows', async () => {
		await insertLimit(await insertProject(), 5000);

		await runMigration();

		expect(await context.queryRunner.hasTable(tableName())).toBe(false);
	});

	it('does not convert the rows to policies', async () => {
		await insertLimit(await insertProject(), 5000);

		await runMigration();

		expect(await countRows('execution_limit_policy')).toBe(0);
		expect(await countRows('execution_limit_policy_assignment')).toBe(0);
	});

	it('recreates an empty table with its columns, foreign key and check on revert', async () => {
		const projectId = await insertProject();
		await insertLimit(projectId, 5000);

		await runMigration();
		await undoLastSingleMigration();

		context = createTestMigrationContext(dataSource);
		const table = await context.queryRunner.getTable(tableName());
		expect(table?.columns.map((column) => column.name).sort()).toEqual([
			'createdAt',
			'maxExecutions',
			'projectId',
			'updatedAt',
		]);
		expect(table?.foreignKeys.map((foreignKey) => foreignKey.onDelete)).toEqual(['CASCADE']);
		expect(table?.primaryColumns.map((column) => column.name)).toEqual(['projectId']);
		expect(table?.findColumnByName('maxExecutions')?.isNullable).toBe(false);
		expect(await countRows(TABLE)).toBe(0);
		await expect(insertLimit(projectId, 0)).rejects.toThrow();
	});

	it('drops the table again after a revert', async () => {
		await runMigration();
		await undoLastSingleMigration();

		await runMigration();

		expect(await context.queryRunner.hasTable(tableName())).toBe(false);
	});
});
