import {
	createTestMigrationContext,
	initDbUpToMigration,
	runSingleMigration,
	undoLastSingleMigration,
} from '@n8n/backend-test-utils';
import { DbConnection } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

const migrationName = 'CreateTriggerEventKeyTable1797347413990';
const tableName = 'trigger_event_key';

describe('CreateTriggerEventKeyTable migration', () => {
	beforeAll(async () => {
		await Container.get(DbConnection).init();
		await initDbUpToMigration(migrationName);
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	test('creates the table after apply and revert', async () => {
		await runSingleMigration(migrationName);
		await undoLastSingleMigration();
		const revertedContext = createTestMigrationContext(Container.get(DataSource));
		try {
			expect(
				await revertedContext.queryRunner.hasTable(`${revertedContext.tablePrefix}${tableName}`),
			).toBe(false);
		} finally {
			await revertedContext.queryRunner.release();
		}
		await runSingleMigration(migrationName);

		const context = createTestMigrationContext(Container.get(DataSource));
		try {
			const table = await context.queryRunner.getTable(`${context.tablePrefix}${tableName}`);
			expect(table?.primaryColumns.map((column) => column.name)).toEqual(['key']);
			expect(table?.foreignKeys).toHaveLength(0);
			expect(table?.indices.map((index) => index.columnNames.join(',')).sort()).toEqual([
				'executionId',
				'expiresAt',
			]);
			const column = (name: string) => table?.findColumnByName(name);
			const varchar = /^(character varying|varchar)$/;
			expect(column('key')).toMatchObject({ length: '255', isNullable: false });
			expect(column('key')?.type).toMatch(varchar);
			for (const name of ['workflowId', 'executionId', 'claimId']) {
				expect(column(name)?.type).toMatch(varchar);
				expect(column(name)?.length).toBe('36');
			}
			expect(column('workflowId')?.isNullable).toBe(false);
			expect(column('executionId')?.isNullable).toBe(true);
			expect(column('claimId')?.isNullable).toBe(true);
			expect(column('status')).toMatchObject({ length: '16', isNullable: true });
			expect(column('status')?.type).toMatch(varchar);
			expect(column('windowSeconds')?.type).toMatch(/^(integer|int)$/);
			expect(column('windowSeconds')?.isNullable).toBe(false);
			expect(column('expiresAt')?.type).toMatch(/^(timestamp with time zone|timestamp|datetime)$/);
			expect(column('expiresAt')?.isNullable).toBe(false);

			const escapedTable = context.escape.tableName(tableName);
			const columns = ['key', 'workflowId', 'windowSeconds', 'expiresAt', 'status']
				.map((name) => context.escape.columnName(name))
				.join(', ');
			await expect(
				context.runQuery(
					`INSERT INTO ${escapedTable} (${columns}) VALUES ('k', 'w', 60, '2026-11-10 00:00:00', 'running')`,
				),
			).rejects.toThrow();
			await context.runQuery(
				`INSERT INTO ${escapedTable} (${columns}) VALUES ('k', 'w', 60, '2026-11-10 00:00:00', 'success')`,
			);
			expect(await context.runQuery(`SELECT * FROM ${escapedTable}`)).toHaveLength(1);
		} finally {
			await context.queryRunner.release();
		}
	});
});
