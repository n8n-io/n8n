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

import { indexColumnsInOrder } from './shared/index-columns';

const MIGRATION_NAME = 'KeyLeasesByNamedColumns1797420045586';

const isSqlite = (process.env.DB_TYPE ?? 'sqlite') === 'sqlite';

describe('KeyLeasesByNamedColumns migration', () => {
	let dataSource: DataSource;
	let leaseKind: string;

	beforeEach(async () => {
		const dbConnection = Container.get(DbConnection);
		await dbConnection.init();
		dataSource = Container.get(DataSource);
		const context = createTestMigrationContext(dataSource);
		await context.queryRunner.clearDatabase();
		await context.queryRunner.release();
		await initDbUpToMigration(MIGRATION_NAME);
		leaseKind = `k-${randomUUID().slice(0, 8)}`;
		await withContext(
			async (context) =>
				await context.runQuery(
					`INSERT INTO ${context.escape.tableName('lease_kind')} ("kind") VALUES (:leaseKind)`,
					{ leaseKind },
				),
		);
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

	async function getLease(context: TestMigrationContext) {
		const table = await context.queryRunner.getTable(`${context.tablePrefix}lease`);
		if (!table) throw new Error('Table lease not found');
		return table;
	}

	async function insertKeyed(key: { workflowId?: string | null; nodeId?: string | null }) {
		await withContext(
			async (context) =>
				await context.runQuery(
					`INSERT INTO ${context.escape.tableName('lease')} ("leaseKind", "workflowId", "nodeId", "data", "dataHash")
					 VALUES (:leaseKind, :workflowId, :nodeId, '{}', 'hash')`,
					{ leaseKind, workflowId: key.workflowId ?? null, nodeId: key.nodeId ?? null },
				),
		);
	}

	it('drops the existing leases', async () => {
		await withContext(
			async (context) =>
				await context.runQuery(
					`INSERT INTO ${context.escape.tableName('lease')} ("leaseKind", "key", "data", "dataHash")
					 VALUES (:leaseKind, 'old', '{}', 'hash')`,
					{ leaseKind },
				),
		);

		await runSingleMigration(MIGRATION_NAME);

		const rows = await withContext(
			async (context) =>
				await context.runQuery<unknown[]>(`SELECT * FROM ${context.escape.tableName('lease')}`),
		);
		expect(rows).toEqual([]);
	});

	it('keys leases by a generated ID and one nullable column for each key field', async () => {
		await runSingleMigration(MIGRATION_NAME);

		await withContext(async (context) => {
			const table = await getLease(context);
			const shape = (name: string) => {
				const column = table.findColumnByName(name);
				return column && [column.type, column.length, column.isNullable, column.isPrimary];
			};
			const varchar = isSqlite ? 'varchar' : 'character varying';

			expect(table.findColumnByName('key')).toBeUndefined();
			expect(shape('id')).toEqual(['integer', '', false, true]);
			expect(shape('leaseKind')).toEqual([varchar, '24', false, false]);
			expect(shape('workflowId')).toEqual([varchar, '36', true, false]);
			expect(shape('nodeId')).toEqual([varchar, '64', true, false]);
			expect(table.foreignKeys.map((foreignKey) => foreignKey.name)).toEqual([
				`FK_${context.tablePrefix}lease_leaseKind`,
			]);
			expect(await indexColumnsInOrder(context, 'lease_leaseKind_workflowId_nodeId')).toEqual([
				'leaseKind',
				'workflowId',
				'nodeId',
			]);
			expect(await indexColumnsInOrder(context, 'lease_leaseKind_leaseSessionId')).toEqual([
				'leaseKind',
				'leaseSessionId',
			]);
		});
	});

	it('generates a distinct ID for each inserted lease', async () => {
		await runSingleMigration(MIGRATION_NAME);
		await insertKeyed({ workflowId: 'w1' });
		await insertKeyed({ workflowId: 'w2' });

		const rows = await withContext(
			async (context) =>
				await context.runQuery<Array<{ id: number | string }>>(
					`SELECT "id" FROM ${context.escape.tableName('lease')}`,
				),
		);

		const ids = rows.map((row) => Number(row.id));
		expect(ids).toHaveLength(2);
		expect(ids.every(Number.isInteger)).toBe(true);
		expect(new Set(ids).size).toBe(2);
	});

	it('rejects a second lease with the same key, also when a key field is unused', async () => {
		await runSingleMigration(MIGRATION_NAME);
		await insertKeyed({ workflowId: 'w' });
		await insertKeyed({ workflowId: 'w', nodeId: 'n' });

		await expect(insertKeyed({ workflowId: 'w' })).rejects.toThrow();
		await expect(insertKeyed({ workflowId: 'w', nodeId: 'n' })).rejects.toThrow();
	});

	it('accepts the same value in another key field', async () => {
		await runSingleMigration(MIGRATION_NAME);
		await insertKeyed({ workflowId: 'w' });

		await expect(insertKeyed({ nodeId: 'w' })).resolves.toBeUndefined();
	});

	it.each([{ workflowId: '' }, { nodeId: '' }])('rejects the empty key field %o', async (key) => {
		await runSingleMigration(MIGRATION_NAME);

		await expect(insertKeyed(key)).rejects.toThrow();
	});

	it('restores the key column on down and can be re-applied', async () => {
		await runSingleMigration(MIGRATION_NAME);

		await undoLastSingleMigration();

		await withContext(async (context) => {
			const table = await getLease(context);
			expect(table.primaryColumns.map((column) => column.name).sort()).toEqual([
				'key',
				'leaseKind',
			]);
			expect(table.findColumnByName('workflowId')).toBeUndefined();
			expect(table.findColumnByName('removedAt')).toBeDefined();
			expect(table.findColumnByName('failedStartAttempts')).toBeDefined();
		});

		await runSingleMigration(MIGRATION_NAME);

		await withContext(async (context) => {
			const table = await getLease(context);
			expect(table.findColumnByName('workflowId')).toBeDefined();
		});
	});
});
