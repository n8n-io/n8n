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

import { indexColumnListsOfTable } from './shared/index-columns';

const MIGRATION_NAME = 'ReplaceExecutionLimitAuditTable1796836889832';
const TABLE = 'execution_limit_audit';

const NEW_COLUMNS = [
	'id',
	'action',
	'policyId',
	'projectId',
	'scope',
	'before',
	'after',
	'updatedBy',
	'loginId',
	'createdAt',
];
const OLD_COLUMNS = [
	'id',
	'projectId',
	'field',
	'oldValue',
	'newValue',
	'updatedBy',
	'loginId',
	'createdAt',
];

describe('ReplaceExecutionLimitAuditTable1796836889832', () => {
	let dataSource: DataSource;

	beforeAll(async () => {
		await Container.get(DbConnection).init();
		dataSource = Container.get(DataSource);
	});

	beforeEach(async () => {
		await withContext(async ({ queryRunner }) => await queryRunner.clearDatabase());
		await initDbUpToMigration(MIGRATION_NAME);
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

	async function insertOldRow(field: string) {
		await withContext(
			async (context) =>
				await context.runQuery(
					`INSERT INTO ${context.escape.tableName(TABLE)} ("projectId", "field", "oldValue", "newValue")
					 VALUES (:projectId, :field, :oldValue, :newValue)`,
					{
						projectId: field === 'projectMaxExecutions' ? randomUUID() : null,
						field,
						oldValue: null,
						newValue: null,
					},
				),
		);
	}

	async function insertRow(row: Partial<Record<'action' | 'policyId', string | null>>) {
		await withContext(
			async (context) =>
				await context.runQuery(
					`INSERT INTO ${context.escape.tableName(TABLE)} ("action", "policyId")
					 VALUES (:action, :policyId)`,
					{ action: 'created', policyId: randomUUID(), ...row },
				),
		);
	}

	async function countRows() {
		return await withContext(async (context) => {
			const [{ count }] = await context.runQuery<Array<{ count: number | string }>>(
				`SELECT COUNT(*) AS count FROM ${context.escape.tableName(TABLE)}`,
			);

			return Number(count);
		});
	}

	async function readColumns() {
		return await withContext(async ({ queryRunner, tablePrefix }) => {
			const table = await queryRunner.getTable(`${tablePrefix}${TABLE}`);

			return table?.columns ?? [];
		});
	}

	it('deletes the old rows and creates the table with the new columns', async () => {
		await insertOldRow('instanceMaxExecutions');

		await runSingleMigration(MIGRATION_NAME);

		expect(await countRows()).toBe(0);
		const columns = await readColumns();
		expect(columns.map(({ name }) => name).sort()).toEqual([...NEW_COLUMNS].sort());
		expect(
			Object.fromEntries(columns.map(({ name, isNullable }) => [name, isNullable])),
		).toMatchObject({
			action: false,
			policyId: false,
			createdAt: false,
			projectId: true,
			scope: true,
			before: true,
			after: true,
			updatedBy: true,
			loginId: true,
		});
	});

	it('creates an index on policyId then createdAt and one on projectId then createdAt', async () => {
		await runSingleMigration(MIGRATION_NAME);

		const indexes = await withContext(
			async (context) => await indexColumnListsOfTable(context, TABLE),
		);

		expect(indexes).toContainEqual(['policyId', 'createdAt']);
		expect(indexes).toContainEqual(['projectId', 'createdAt']);
	});

	it('accepts a row with no project, no scope, no values and no user', async () => {
		await runSingleMigration(MIGRATION_NAME);

		await insertRow({});

		expect(await countRows()).toBe(1);
	});

	it('accepts an action that the writer does not use, because the column has no CHECK', async () => {
		await runSingleMigration(MIGRATION_NAME);

		await insertRow({ action: 'archived' });

		expect(await countRows()).toBe(1);
	});

	it.each([
		['no action', { action: null }],
		['no policy', { policyId: null }],
	])('rejects a row with %s', async (_, row) => {
		await runSingleMigration(MIGRATION_NAME);

		await expect(insertRow(row)).rejects.toThrow();
		expect(await countRows()).toBe(0);
	});

	it('restores the old columns and checks with no rows on down, and up runs again', async () => {
		await runSingleMigration(MIGRATION_NAME);
		await insertRow({});

		await undoLastSingleMigration();

		expect((await readColumns()).map(({ name }) => name).sort()).toEqual([...OLD_COLUMNS].sort());
		expect(await countRows()).toBe(0);
		await expect(insertOldRow('maxExecutions')).rejects.toThrow();
		await insertOldRow('instanceMaxExecutions');
		expect(await countRows()).toBe(1);

		await runSingleMigration(MIGRATION_NAME);

		expect((await readColumns()).map(({ name }) => name).sort()).toEqual([...NEW_COLUMNS].sort());
		expect(await countRows()).toBe(0);
	});
});
