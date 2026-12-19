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

const migration = 'AddAnalyticsUserIdToUserTable1797597868376';

const userId = '0e9f4d36-5a49-4c55-bb5f-9d8b9b7f0001';
const otherUserId = '0e9f4d36-5a49-4c55-bb5f-9d8b9b7f0002';
const analyticsUserId = '019b2a6e-1111-7000-8000-000000000001';

describe('AddAnalyticsUserIdToUserTable migration', () => {
	let dataSource: DataSource;

	beforeAll(async () => {
		await Container.get(DbConnection).init();
		dataSource = Container.get(DataSource);
	});

	beforeEach(async () => {
		await withContext(async ({ queryRunner }) => await queryRunner.clearDatabase());
		await initDbUpToMigration(migration);
		await withContext(async ({ escape, runQuery }) => {
			for (const [id, email] of [
				[userId, 'ada@example.com'],
				[otherUserId, 'bob@example.com'],
			]) {
				await runQuery(
					`INSERT INTO ${escape.tableName('user')} (${['id', 'email', 'roleSlug'].map(escape.columnName).join(', ')}) VALUES (:id, :email, :role)`,
					{ id, email, role: 'global:member' },
				);
			}
			// A row that refers to `user` with ON DELETE CASCADE. A SQLite table rebuild would delete it.
			await runQuery(
				`INSERT INTO ${escape.tableName('project')} (${['id', 'name', 'type'].map(escape.columnName).join(', ')}) VALUES ('project-1', 'Ada', 'personal')`,
			);
			await runQuery(
				`INSERT INTO ${escape.tableName('project_relation')} (${['projectId', 'userId', 'role'].map(escape.columnName).join(', ')}) VALUES ('project-1', :userId, :role)`,
				{ userId, role: 'project:personalOwner' },
			);
		});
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

	async function setAnalyticsUserId(id: string, value: string | null) {
		await withContext(async ({ escape, runQuery }) => {
			await runQuery(
				`UPDATE ${escape.tableName('user')} SET ${escape.columnName('analyticsUserId')} = :value WHERE ${escape.columnName('id')} = :id`,
				{ id, value },
			);
		});
	}

	/** The column as the database describes it, or `undefined` when it does not exist. */
	async function describeColumn() {
		return await withContext(async ({ isPostgres, runQuery, tablePrefix }) => {
			if (isPostgres) {
				const rows: Array<{ data_type: string; is_nullable: string }> = await runQuery(
					"SELECT data_type, is_nullable FROM information_schema.columns WHERE table_name = :table AND column_name = 'analyticsUserId'",
					{ table: `${tablePrefix}user` },
				);
				return rows[0] && { type: rows[0].data_type, nullable: rows[0].is_nullable === 'YES' };
			}
			const rows: Array<{ name: string; type: string; notnull: number }> = await runQuery(
				`PRAGMA table_info(${tablePrefix}user)`,
			);
			const row = rows.find((r) => r.name === 'analyticsUserId');
			return row && { type: row.type.toLowerCase(), nullable: row.notnull === 0 };
		});
	}

	/** The SQL definition of the index, or `undefined` when it does not exist. */
	async function indexDefinition() {
		return await withContext(async ({ isPostgres, runQuery, tablePrefix }) => {
			const name = `IDX_${tablePrefix}user_analytics_user_id`;
			const rows: Array<{ definition: string }> = isPostgres
				? await runQuery('SELECT indexdef AS definition FROM pg_indexes WHERE indexname = :name', {
						name,
					})
				: await runQuery(
						"SELECT sql AS definition FROM sqlite_master WHERE type = 'index' AND name = :name",
						{ name },
					);
			return rows[0]?.definition;
		});
	}

	async function projectRelationCount() {
		return await withContext(async ({ escape, runQuery }) => {
			const rows: Array<{ count: number | string }> = await runQuery(
				`SELECT COUNT(*) AS count FROM ${escape.tableName('project_relation')} WHERE ${escape.columnName('userId')} = :userId`,
				{ userId },
			);
			return Number(rows[0].count);
		});
	}

	it('adds a nullable UUID column that is null for existing users', async () => {
		await runSingleMigration(migration);

		expect(await describeColumn()).toEqual({
			type: (process.env.DB_TYPE ?? 'sqlite') === 'sqlite' ? 'varchar(36)' : 'uuid',
			nullable: true,
		});
		const rows = await withContext(
			async ({ escape, runQuery }) =>
				await runQuery<Array<{ analyticsUserId: string | null }>>(
					`SELECT ${escape.columnName('analyticsUserId')} FROM ${escape.tableName('user')}`,
				),
		);
		expect(rows.length).toBeGreaterThanOrEqual(2);
		expect(rows.every((row) => row.analyticsUserId === null)).toBe(true);
	});

	it('adds a unique index that covers only set values', async () => {
		await runSingleMigration(migration);

		const definition = await indexDefinition();
		expect(definition).toMatch(/UNIQUE/i);
		expect(definition).toMatch(/WHERE.*analyticsUserId.*IS NOT NULL/i);

		await setAnalyticsUserId(userId, analyticsUserId);
		await expect(setAnalyticsUserId(otherUserId, analyticsUserId)).rejects.toThrow();
	});

	it('keeps the rows that refer to the user table', async () => {
		await runSingleMigration(migration);

		expect(await projectRelationCount()).toBe(1);
	});

	it('removes the column and the index on revert, and can run again', async () => {
		await runSingleMigration(migration);
		await setAnalyticsUserId(userId, analyticsUserId);

		await undoLastSingleMigration();

		expect(await describeColumn()).toBeUndefined();
		expect(await indexDefinition()).toBeUndefined();
		expect(await projectRelationCount()).toBe(1);

		await runSingleMigration(migration);

		expect(await describeColumn()).toBeDefined();
		expect(await indexDefinition()).toBeDefined();
	});
});
