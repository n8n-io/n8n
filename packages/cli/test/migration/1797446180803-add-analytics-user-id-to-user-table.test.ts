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

const MIGRATION_NAME = 'AddAnalyticsUserIdToUserTable1797446180803';

const ID_A = '019b2a6e-1111-7000-8000-000000000001';

describe('AddAnalyticsUserIdToUserTable Migration', () => {
	let dataSource: DataSource;
	let context: TestMigrationContext;

	beforeAll(async () => {
		const dbConnection = Container.get(DbConnection);
		await dbConnection.init();
		dataSource = Container.get(DataSource);

		const setup = createTestMigrationContext(dataSource);
		await setup.queryRunner.clearDatabase();
		await setup.queryRunner.release();

		await initDbUpToMigration(MIGRATION_NAME);
		await runSingleMigration(MIGRATION_NAME);
	});

	beforeEach(() => {
		context = createTestMigrationContext(dataSource);
	});

	afterEach(async () => {
		await context.queryRunner.release();
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	const user = () => context.escape.tableName('user');
	const column = (name: string) => context.escape.columnName(name);

	async function userIds(): Promise<string[]> {
		const rows: Array<{ id: string }> = await context.runQuery(
			`SELECT ${column('id')} FROM ${user()} ORDER BY ${column('createdAt')} ASC`,
		);
		return rows.map((row) => row.id);
	}

	async function setAnalyticsUserId(id: string, value: string | null) {
		await context.runQuery(
			`UPDATE ${user()} SET ${column('analyticsUserId')} = :value WHERE ${column('id')} = :id`,
			{ id, value },
		);
	}

	it('adds a nullable column that is null for existing users', async () => {
		const rows: Array<{ analyticsUserId: string | null }> = await context.runQuery(
			`SELECT ${column('analyticsUserId')} FROM ${user()}`,
		);

		expect(rows.length).toBeGreaterThan(0);
		expect(rows.every((row) => row.analyticsUserId === null)).toBe(true);
	});

	it('rejects the same id on two users, and accepts many nulls', async () => {
		const [ownerId] = await userIds();
		const otherId = '0e9f4d36-5a49-4c55-bb5f-9d8b9b7f0001';
		await context.runQuery(
			`INSERT INTO ${user()} (${column('id')}, ${column('email')}, ${column('roleSlug')}) VALUES (:id, :email, :role)`,
			{ id: otherId, email: 'second@example.com', role: 'global:member' },
		);

		await setAnalyticsUserId(ownerId, ID_A);
		await expect(setAnalyticsUserId(otherId, ID_A)).rejects.toThrow();

		await setAnalyticsUserId(ownerId, null);
		await setAnalyticsUserId(otherId, null);
		await context.runQuery(`DELETE FROM ${user()} WHERE ${column('id')} = :id`, { id: otherId });
	});

	it('drops the column on revert', async () => {
		await undoLastSingleMigration();

		// SQLite reads an unknown quoted name as a string, so check the schema instead.
		const table = await context.queryRunner.getTable(`${context.tablePrefix}user`);
		expect(table?.findColumnByName('analyticsUserId')).toBeUndefined();

		await runSingleMigration(MIGRATION_NAME);
	});
});
