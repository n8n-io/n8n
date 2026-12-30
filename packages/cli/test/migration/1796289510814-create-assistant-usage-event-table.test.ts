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

const migration = 'CreateAssistantUsageEventTable1796289510814';
const table = 'assistant_usage_event';

describe('Create Assistant usage event table migration', () => {
	let dataSource: DataSource;

	beforeAll(async () => {
		await Container.get(DbConnection).init();
		dataSource = Container.get(DataSource);
	});

	beforeEach(async () => {
		await withContext(async ({ queryRunner }) => await queryRunner.clearDatabase());
		await initDbUpToMigration(migration);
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

	async function insertEvent(
		{ escape, runQuery }: TestMigrationContext,
		type: string,
		resource: { type: string; id: string } | null = null,
		threadId = 'thread-1',
	) {
		const columns = ['type', 'threadId', 'resourceType', 'resourceId']
			.map(escape.columnName)
			.join(', ');
		await runQuery(
			`INSERT INTO ${escape.tableName(table)} (${columns}) VALUES (:type, :threadId, :resourceType, :resourceId)`,
			{ type, threadId, resourceType: resource?.type ?? null, resourceId: resource?.id ?? null },
		);
	}

	it('creates the table with keys to users and projects that are cleared on delete', async () => {
		await runSingleMigration(migration);

		await withContext(async ({ queryRunner, tablePrefix }) => {
			const created = await queryRunner.getTable(`${tablePrefix}${table}`);
			expect(created?.columns.map((column) => column.name).sort()).toEqual([
				'cacheReadTokens',
				'cacheWriteTokens',
				'createdAt',
				'data',
				'id',
				'inputTokens',
				'model',
				'outputTokens',
				'projectId',
				'resourceId',
				'resourceType',
				'threadId',
				'type',
				'userId',
			]);
			expect(
				created?.foreignKeys
					.map((foreignKey) => [foreignKey.columnNames[0], foreignKey.onDelete])
					.sort(),
			).toEqual([
				['projectId', 'SET NULL'],
				['userId', 'SET NULL'],
			]);
			// Postgres lists the columns of an index in alphabetical order.
			const resourceIndex = created?.indices.find(
				(index) => [...index.columnNames].sort().join() === 'resourceId,resourceType',
			);
			expect(resourceIndex?.isUnique).toBe(true);
		});
	});

	it('keeps one row for each created resource, one for each change in a thread, and any number of other rows', async () => {
		await runSingleMigration(migration);

		await withContext(async (context) => {
			const workflow = { type: 'workflow', id: 'wf-1' };
			await insertEvent(context, 'resource-created', workflow);
			await expect(insertEvent(context, 'resource-created', workflow)).rejects.toThrow();
			await insertEvent(context, 'resource-created', { type: 'agent', id: 'wf-1' });
			await insertEvent(context, 'resource-modified', workflow);
			await expect(insertEvent(context, 'resource-modified', workflow)).rejects.toThrow();
			await insertEvent(context, 'resource-modified', workflow, 'thread-2');
			await insertEvent(context, 'response-rated', workflow);
			await insertEvent(context, 'response-rated', workflow);
			// The column has no CHECK, so a new event type needs no migration.
			await insertEvent(context, 'a-future-event');

			const rows = await context.runQuery<Array<{ count: number | string }>>(
				`SELECT COUNT(*) AS count FROM ${context.escape.tableName(table)}`,
			);
			expect(Number(rows[0].count)).toBe(7);
		});
	});

	it('drops the table on revert, and creates it again', async () => {
		await runSingleMigration(migration);
		await undoLastSingleMigration();

		await withContext(async ({ queryRunner, tablePrefix }) => {
			expect(await queryRunner.hasTable(`${tablePrefix}${table}`)).toBe(false);
		});

		await runSingleMigration(migration);

		await withContext(async ({ queryRunner, tablePrefix }) => {
			expect(await queryRunner.hasTable(`${tablePrefix}${table}`)).toBe(true);
		});
	});
});
