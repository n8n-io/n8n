import {
	createTestMigrationContext,
	initDbUpToMigration,
	runSingleMigration,
	type TestMigrationContext,
	undoLastSingleMigration,
} from '@n8n/backend-test-utils';
import { DbConnection } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';

const MIGRATION_NAME = 'AddLeaseRemovedAt1795810000000';

const isSqlite = (process.env.DB_TYPE ?? 'sqlite') === 'sqlite';

describe('AddLeaseRemovedAt migration', () => {
	let dataSource: DataSource;

	beforeEach(async () => {
		const dbConnection = Container.get(DbConnection);
		await dbConnection.init();
		dataSource = Container.get(DataSource);
		const context = createTestMigrationContext(dataSource);
		await context.queryRunner.clearDatabase();
		await context.queryRunner.release();
		await initDbUpToMigration(MIGRATION_NAME);
	});

	afterEach(async () => {
		await Container.get(DbConnection).close();
	});

	async function withContext(fn: (context: TestMigrationContext) => Promise<void>) {
		const context = createTestMigrationContext(dataSource);
		try {
			await fn(context);
		} finally {
			await context.queryRunner.release();
		}
	}

	async function getLease(context: TestMigrationContext) {
		const table = await context.queryRunner.getTable(`${context.tablePrefix}lease`);
		if (!table) throw new Error('Table lease not found');
		return table;
	}

	async function insertLease(context: TestMigrationContext, leaseKind: string) {
		await context.runQuery(
			`INSERT INTO ${context.escape.tableName('lease_kind')} ("kind") VALUES (:leaseKind)`,
			{ leaseKind },
		);
		await context.runQuery(
			`INSERT INTO ${context.escape.tableName('lease')} ("leaseKind", "key", "data", "dataHash")
			 VALUES (:leaseKind, :key, '{}', 'hash')`,
			{ leaseKind, key: randomUUID() },
		);
	}

	it('has no removedAt column before it runs', async () => {
		await withContext(async (context) => {
			const table = await getLease(context);
			expect(table.findColumnByName('removedAt')).toBeUndefined();
		});
	});

	it('gives existing leases a null removedAt', async () => {
		const leaseKind = `k-${randomUUID().slice(0, 8)}`;
		await withContext(async (context) => await insertLease(context, leaseKind));

		await runSingleMigration(MIGRATION_NAME);

		await withContext(async (context) => {
			const [row] = await context.runQuery<Array<Record<string, unknown>>>(
				`SELECT * FROM ${context.escape.tableName('lease')} WHERE "leaseKind" = :leaseKind`,
				{ leaseKind },
			);
			expect(row).toHaveProperty('removedAt', null);
		});
	});

	it('adds removedAt as a nullable timestamp without a default', async () => {
		await runSingleMigration(MIGRATION_NAME);

		await withContext(async (context) => {
			const table = await getLease(context);
			const column = table.findColumnByName('removedAt');
			const timestamp = isSqlite ? 'datetime' : 'timestamp with time zone';

			expect([column?.type, column?.isNullable, column?.default]).toEqual([
				timestamp,
				true,
				undefined,
			]);
		});
	});

	it('drops the column on down and can be re-applied', async () => {
		await runSingleMigration(MIGRATION_NAME);

		await undoLastSingleMigration();

		await withContext(async (context) => {
			const table = await getLease(context);
			expect(table.findColumnByName('removedAt')).toBeUndefined();
		});

		await runSingleMigration(MIGRATION_NAME);

		await withContext(async (context) => {
			const table = await getLease(context);
			expect(table.findColumnByName('removedAt')).toBeDefined();
		});
	});
});
