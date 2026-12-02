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

const MIGRATION_NAME = 'AddLeaseClaimColumns1796202030266';

const isSqlite = (process.env.DB_TYPE ?? 'sqlite') === 'sqlite';

const zero = isSqlite ? '0' : "'0'";

const NEW_COLUMNS = ['failedStartAttempts', 'nextStartAttemptAt', 'lastError', 'lastErrorAt'];

describe('AddLeaseClaimColumns migration', () => {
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

	async function withContext<T>(fn: (context: TestMigrationContext) => Promise<T>) {
		const context = createTestMigrationContext(dataSource);
		try {
			return await fn(context);
		} finally {
			await context.queryRunner.release();
		}
	}

	async function getLeaseColumns(context: TestMigrationContext) {
		const table = await context.queryRunner.getTable(`${context.tablePrefix}lease`);
		if (!table) throw new Error('Table lease not found');
		return table;
	}

	async function insertLease(context: TestMigrationContext) {
		const leaseKind = `k-${randomUUID().slice(0, 8)}`;
		const key = randomUUID();
		await context.runQuery(
			`INSERT INTO ${context.escape.tableName('lease_kind')} ("kind") VALUES (:leaseKind)`,
			{ leaseKind },
		);
		await context.runQuery(
			`INSERT INTO ${context.escape.tableName('lease')} ("leaseKind", "key", "data", "dataHash")
			 VALUES (:leaseKind, :key, '{}', 'hash')`,
			{ leaseKind, key },
		);
		return leaseKind;
	}

	async function readLease(context: TestMigrationContext, leaseKind: string) {
		return await context.runQuery<Record<string, unknown>[]>(
			`SELECT * FROM ${context.escape.tableName('lease')} WHERE "leaseKind" = :leaseKind`,
			{ leaseKind },
		);
	}

	it('gives existing leases zero failed attempts and null for the other columns', async () => {
		const leaseKind = await withContext(insertLease);

		await runSingleMigration(MIGRATION_NAME);

		const [row] = await withContext(async (context) => await readLease(context, leaseKind));
		expect(Number(row.failedStartAttempts)).toBe(0);
		expect(row.nextStartAttemptAt).toBeNull();
		expect(row.lastError).toBeNull();
		expect(row.lastErrorAt).toBeNull();
	});

	it('adds the columns with their types, lengths, nullability and default', async () => {
		await runSingleMigration(MIGRATION_NAME);

		await withContext(async (context) => {
			const table = await getLeaseColumns(context);
			const timestamp = isSqlite ? 'datetime' : 'timestamp with time zone';
			const varchar = isSqlite ? 'varchar' : 'character varying';

			const columnShape = (name: string) => {
				const column = table.findColumnByName(name);
				return [column?.type, column?.length, column?.isNullable, column?.default];
			};

			expect(columnShape('failedStartAttempts')).toEqual(['integer', '', false, zero]);
			expect(columnShape('nextStartAttemptAt')).toEqual([timestamp, '', true, undefined]);
			expect(columnShape('lastError')).toEqual([varchar, '2048', true, undefined]);
			expect(columnShape('lastErrorAt')).toEqual([timestamp, '', true, undefined]);
		});
	});

	it('drops only the new columns on down, keeps existing leases, and can be re-applied', async () => {
		const leaseKind = await withContext(insertLease);
		await runSingleMigration(MIGRATION_NAME);

		await undoLastSingleMigration();

		await withContext(async (context) => {
			const table = await getLeaseColumns(context);
			expect(NEW_COLUMNS.filter((name) => table.findColumnByName(name))).toEqual([]);

			const rows = await readLease(context, leaseKind);
			expect(rows).toHaveLength(1);
			expect(rows[0].dataHash).toBe('hash');
		});

		await runSingleMigration(MIGRATION_NAME);

		await withContext(async (context) => {
			const table = await getLeaseColumns(context);
			expect(NEW_COLUMNS.filter((name) => table.findColumnByName(name))).toEqual(NEW_COLUMNS);
		});
	});
});
