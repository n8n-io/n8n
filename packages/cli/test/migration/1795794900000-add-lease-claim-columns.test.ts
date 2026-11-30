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

const MIGRATION_NAME = 'AddLeaseClaimColumns1795794900000';

const isSqlite = (process.env.DB_TYPE ?? 'sqlite') === 'sqlite';

const zero = isSqlite ? '0' : "'0'";

const NEW_COLUMNS = ['failedStartAttempts', 'nextStartAttemptAt', 'lastError', 'lastErrorAt'];

describe('AddLeaseClaimColumns migration', () => {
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

	it('adds no start attempt or error columns before it runs', async () => {
		await withContext(async (context) => {
			const table = await getLease(context);
			expect(NEW_COLUMNS.filter((name) => table.findColumnByName(name))).toEqual([]);
		});
	});

	it('gives existing leases zero failed attempts and null for the other columns', async () => {
		const leaseKind = `k-${randomUUID().slice(0, 8)}`;
		await withContext(async (context) => insertLease(context, leaseKind));

		await runSingleMigration(MIGRATION_NAME);

		await withContext(async (context) => {
			const [row] = await context.runQuery<Array<Record<string, unknown>>>(
				`SELECT * FROM ${context.escape.tableName('lease')} WHERE "leaseKind" = :leaseKind`,
				{ leaseKind },
			);
			expect(Number(row.failedStartAttempts)).toBe(0);
			expect(row.nextStartAttemptAt).toBeNull();
			expect(row.lastError).toBeNull();
			expect(row.lastErrorAt).toBeNull();
		});
	});

	it('adds the columns with their types, lengths, nullability and default', async () => {
		await withContext(async (context) => {
			const table = await getLease(context);
			const timestamp = isSqlite ? 'datetime' : 'timestamp with time zone';
			const varchar = isSqlite ? 'varchar' : 'character varying';

			const describe = (name: string) => {
				const column = table.findColumnByName(name);
				return [column?.type, column?.length, column?.isNullable, column?.default];
			};

			expect(describe('failedStartAttempts')).toEqual(['integer', '', false, zero]);
			expect(describe('nextStartAttemptAt')).toEqual([timestamp, '', true, undefined]);
			expect(describe('lastError')).toEqual([varchar, '2048', true, undefined]);
			expect(describe('lastErrorAt')).toEqual([timestamp, '', true, undefined]);
		});
	});

	it('drops the columns on down and can be re-applied', async () => {
		await undoLastSingleMigration();

		await withContext(async (context) => {
			const table = await getLease(context);
			expect(NEW_COLUMNS.filter((name) => table.findColumnByName(name))).toEqual([]);
		});

		await runSingleMigration(MIGRATION_NAME);

		await withContext(async (context) => {
			const table = await getLease(context);
			expect(NEW_COLUMNS.filter((name) => table.findColumnByName(name))).toEqual(NEW_COLUMNS);
		});
	});
});
