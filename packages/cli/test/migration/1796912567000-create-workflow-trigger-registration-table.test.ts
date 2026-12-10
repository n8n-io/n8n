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

const MIGRATION_NAME = 'CreateWorkflowTriggerRegistrationTable1796912567000';
const TABLE = 'workflow_trigger_registration';

describe('CreateWorkflowTriggerRegistrationTable migration', () => {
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

	async function insertWorkflow(context: TestMigrationContext) {
		const id = randomUUID().slice(0, 16);
		await context.runQuery(
			`INSERT INTO ${context.escape.tableName('workflow_entity')} ("id", "name", "active", "nodes", "connections", "versionId", "triggerCount") VALUES (:id, 'wf', false, '[]', '{}', :versionId, 0)`,
			{ id, versionId: randomUUID() },
		);
		return id;
	}

	async function insertRegistration(
		context: TestMigrationContext,
		workflowId: string,
		nodeId: string,
		registrationId: string = randomUUID(),
	) {
		await context.runQuery(
			`INSERT INTO ${context.escape.tableName(TABLE)} ("workflowId", "nodeId", "registrationId", "versionId") VALUES (:workflowId, :nodeId, :registrationId, :versionId)`,
			{ workflowId, nodeId, registrationId, versionId: randomUUID() },
		);
	}

	it('has no table before it runs', async () => {
		await withContext(async (context) => {
			expect(await context.queryRunner.hasTable(`${context.tablePrefix}${TABLE}`)).toBe(false);
		});
	});

	it('creates the columns and the composite primary key', async () => {
		await runSingleMigration(MIGRATION_NAME);

		await withContext(async (context) => {
			const table = await context.queryRunner.getTable(`${context.tablePrefix}${TABLE}`);
			if (!table) throw new Error('Table not found');
			const columns = table.columns.map((column) => column.name).sort();
			expect(columns).toEqual(
				[
					'workflowId',
					'nodeId',
					'registrationId',
					'versionId',
					'replicaCount',
					'createdAt',
					'updatedAt',
				].sort(),
			);
			expect(
				table.columns
					.filter((column) => column.isPrimary)
					.map((column) => column.name)
					.sort(),
			).toEqual(['nodeId', 'workflowId']);
			expect(table.findColumnByName('replicaCount')?.isNullable).toBe(false);
		});
	});

	it('defaults replicaCount to 1', async () => {
		await runSingleMigration(MIGRATION_NAME);

		await withContext(async (context) => {
			const workflowId = await insertWorkflow(context);
			await insertRegistration(context, workflowId, 'node-1');
			const [row] = await context.runQuery<Array<{ replicaCount: number | string }>>(
				`SELECT "replicaCount" FROM ${context.escape.tableName(TABLE)} WHERE "workflowId" = :workflowId`,
				{ workflowId },
			);
			expect(Number(row.replicaCount)).toBe(1);
		});
	});

	it('deletes registrations when their workflow is deleted', async () => {
		await runSingleMigration(MIGRATION_NAME);

		await withContext(async (context) => {
			const workflowId = await insertWorkflow(context);
			await insertRegistration(context, workflowId, 'node-1');
			await context.runQuery(
				`DELETE FROM ${context.escape.tableName('workflow_entity')} WHERE "id" = :workflowId`,
				{ workflowId },
			);
			const rows = await context.runQuery<unknown[]>(
				`SELECT * FROM ${context.escape.tableName(TABLE)} WHERE "workflowId" = :workflowId`,
				{ workflowId },
			);
			expect(rows).toHaveLength(0);
		});
	});

	it('rejects a duplicate registrationId', async () => {
		await runSingleMigration(MIGRATION_NAME);

		await withContext(async (context) => {
			const workflowId = await insertWorkflow(context);
			const registrationId = randomUUID();
			await insertRegistration(context, workflowId, 'node-1', registrationId);
			await expect(
				insertRegistration(context, workflowId, 'node-2', registrationId),
			).rejects.toThrow();
		});
	});

	it('drops the table on down and can be re-applied', async () => {
		await runSingleMigration(MIGRATION_NAME);

		await undoLastSingleMigration();

		await withContext(async (context) => {
			expect(await context.queryRunner.hasTable(`${context.tablePrefix}${TABLE}`)).toBe(false);
		});

		await runSingleMigration(MIGRATION_NAME);

		await withContext(async (context) => {
			expect(await context.queryRunner.hasTable(`${context.tablePrefix}${TABLE}`)).toBe(true);
		});
	});
});
