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

const migrationName = 'AllowLeasedKindOnWorkflowPublicationTriggerStatus1795800000000';
const tableName = 'workflow_publication_trigger_status';
const workflowId = 'wf-leased';
const versionId = 'wf-leased-v1';

type TriggerKindRow = { nodeId: string; triggerKind: string };

describe('AllowLeasedKindOnWorkflowPublicationTriggerStatus migration', () => {
	let dataSource: DataSource;

	async function withContext<T>(run: (context: TestMigrationContext) => Promise<T>): Promise<T> {
		const context = createTestMigrationContext(dataSource);
		try {
			return await run(context);
		} finally {
			await context.queryRunner.release();
		}
	}

	async function insertTrigger(nodeId: string, triggerKind: string) {
		await withContext(async ({ escape, runQuery }) => {
			await runQuery(
				`INSERT INTO ${escape.tableName(tableName)}
				   ("workflowId", "nodeId", "versionId", "status", "triggerKind", "createdAt", "updatedAt")
				 VALUES (:workflowId, :nodeId, :versionId, 'activated', :triggerKind, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
				{ workflowId, nodeId, versionId, triggerKind },
			);
		});
	}

	async function readTriggerKinds(): Promise<TriggerKindRow[]> {
		return await withContext(
			async ({ escape, runQuery }) =>
				await runQuery<TriggerKindRow[]>(
					`SELECT "nodeId", "triggerKind" FROM ${escape.tableName(tableName)} ORDER BY "nodeId"`,
				),
		);
	}

	async function readForeignKeys() {
		return await withContext(async ({ queryRunner, tablePrefix }) => {
			const table = await queryRunner.getTable(`${tablePrefix}${tableName}`);
			return (table?.foreignKeys ?? [])
				.map((foreignKey) => ({
					columns: foreignKey.columnNames,
					onDelete: foreignKey.onDelete,
				}))
				.sort((a, b) => a.columns[0].localeCompare(b.columns[0]));
		});
	}

	const expectedForeignKeys = [
		{ columns: ['versionId'], onDelete: 'CASCADE' },
		{ columns: ['workflowId'], onDelete: 'CASCADE' },
	];

	beforeAll(async () => {
		await Container.get(DbConnection).init();
		dataSource = Container.get(DataSource);
	});

	beforeEach(async () => {
		await withContext(async (context) => await context.queryRunner.clearDatabase());
		await initDbUpToMigration(migrationName);
		dataSource = Container.get(DataSource);
		await withContext(async ({ escape, runQuery }) => {
			await runQuery(
				`INSERT INTO ${escape.tableName('workflow_entity')}
				   ("id", "name", "active", "nodes", "connections", "versionId", "createdAt", "updatedAt")
				 VALUES (:workflowId, :workflowId, true, '[]', '{}', :versionId, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
				{ workflowId, versionId },
			);
			await runQuery(
				`INSERT INTO ${escape.tableName('workflow_history')}
				   ("versionId", "workflowId", "authors", "nodes", "connections", "createdAt", "updatedAt")
				 VALUES (:versionId, :workflowId, 'n8n', '[]', '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
				{ workflowId, versionId },
			);
		});
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	it('refuses the leased kind before the migration', async () => {
		await expect(insertTrigger('node-leased', 'leased')).rejects.toThrow(/check constraint/i);
	});

	it('keeps existing rows and foreign keys and accepts leased rows', async () => {
		await insertTrigger('node-in-memory', 'in-memory');
		await insertTrigger('node-persisted', 'persisted');

		await runSingleMigration(migrationName);

		await insertTrigger('node-leased', 'leased');
		expect(await readTriggerKinds()).toEqual([
			{ nodeId: 'node-in-memory', triggerKind: 'in-memory' },
			{ nodeId: 'node-leased', triggerKind: 'leased' },
			{ nodeId: 'node-persisted', triggerKind: 'persisted' },
		]);
		expect(await readForeignKeys()).toEqual(expectedForeignKeys);
		await expect(insertTrigger('node-unknown', 'unknown')).rejects.toThrow(/check constraint/i);
	});

	it('deletes only leased rows on rollback and can upgrade again', async () => {
		await runSingleMigration(migrationName);
		await insertTrigger('node-in-memory', 'in-memory');
		await insertTrigger('node-persisted', 'persisted');
		await insertTrigger('node-leased', 'leased');

		await undoLastSingleMigration();

		const kept = [
			{ nodeId: 'node-in-memory', triggerKind: 'in-memory' },
			{ nodeId: 'node-persisted', triggerKind: 'persisted' },
		];
		expect(await readTriggerKinds()).toEqual(kept);
		expect(await readForeignKeys()).toEqual(expectedForeignKeys);
		await expect(insertTrigger('node-leased', 'leased')).rejects.toThrow(/check constraint/i);

		await runSingleMigration(migrationName);

		expect(await readTriggerKinds()).toEqual(kept);
		await insertTrigger('node-leased', 'leased');
	});
});
