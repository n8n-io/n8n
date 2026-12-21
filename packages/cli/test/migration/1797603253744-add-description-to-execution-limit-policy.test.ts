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
import { v7 as uuidv7 } from 'uuid';

const MIGRATION_NAME = 'AddDescriptionToExecutionLimitPolicy1797603253744';
const POLICY_TABLE = 'execution_limit_policy';
const ASSIGNMENT_TABLE = 'execution_limit_policy_assignment';
const SCOPE_ASSIGNMENT_TABLE = 'execution_limit_policy_scope_assignment';

const isSqlite = (process.env.DB_TYPE ?? 'sqlite') === 'sqlite';

describe('AddDescriptionToExecutionLimitPolicy migration', () => {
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

	async function getPolicyTable(context: TestMigrationContext) {
		const table = await context.queryRunner.getTable(`${context.tablePrefix}${POLICY_TABLE}`);
		if (!table) throw new Error(`Table ${POLICY_TABLE} not found`);
		return table;
	}

	async function insertPolicy(context: TestMigrationContext) {
		const id = uuidv7();
		const now = new Date();
		await context.runQuery(
			`INSERT INTO ${context.escape.tableName(POLICY_TABLE)} ("id", "name", "periodUnit", "maxExecutions", "createdAt", "updatedAt")
			 VALUES (:id, :name, 'month', 100, :createdAt, :updatedAt)`,
			{ id, name: `policy-${randomUUID()}`, createdAt: now, updatedAt: now },
		);
		return id;
	}

	async function insertProject(context: TestMigrationContext) {
		const id = randomUUID();
		const now = new Date();
		await context.runQuery(
			`INSERT INTO ${context.escape.tableName('project')} ("id", "name", "type", "customTelemetryTags", "createdAt", "updatedAt")
			 VALUES (:id, 'Project', 'team', '[]', :createdAt, :updatedAt)`,
			{ id, createdAt: now, updatedAt: now },
		);
		return id;
	}

	async function countRows(context: TestMigrationContext, tableName: string, policyId: string) {
		const rows = await context.runQuery<Array<{ c: number }>>(
			`SELECT COUNT(*) as c FROM ${context.escape.tableName(tableName)} WHERE "policyId" = :policyId`,
			{ policyId },
		);
		return Number(rows[0].c);
	}

	it('has no description column before it runs', async () => {
		await withContext(async (context) => {
			const table = await getPolicyTable(context);
			expect(table.findColumnByName('description')).toBeUndefined();
		});
	});

	it('adds a nullable varchar description column of 255 and gives an existing policy null', async () => {
		let policyId = '';
		await withContext(async (context) => {
			policyId = await insertPolicy(context);
		});

		await runSingleMigration(MIGRATION_NAME);

		await withContext(async (context) => {
			const column = (await getPolicyTable(context)).findColumnByName('description');
			expect([column?.type, column?.length, column?.isNullable, column?.default]).toEqual([
				isSqlite ? 'varchar' : 'character varying',
				'255',
				true,
				undefined,
			]);

			const [row] = await context.runQuery<Array<Record<string, unknown>>>(
				`SELECT * FROM ${context.escape.tableName(POLICY_TABLE)} WHERE "id" = :policyId`,
				{ policyId },
			);
			expect(row).toHaveProperty('description', null);
		});
	});

	it('keeps the project and scope assignments of a policy', async () => {
		let policyId = '';
		await withContext(async (context) => {
			policyId = await insertPolicy(context);
			const projectId = await insertProject(context);
			const now = new Date();
			await context.runQuery(
				`INSERT INTO ${context.escape.tableName(ASSIGNMENT_TABLE)} ("policyId", "projectId", "createdAt")
				 VALUES (:policyId, :projectId, :createdAt)`,
				{ policyId, projectId, createdAt: now },
			);
			await context.runQuery(
				`INSERT INTO ${context.escape.tableName(SCOPE_ASSIGNMENT_TABLE)} ("policyId", "scope", "createdAt")
				 VALUES (:policyId, 'newProjects', :createdAt)`,
				{ policyId, createdAt: now },
			);
		});

		await runSingleMigration(MIGRATION_NAME);

		await withContext(async (context) => {
			expect(await countRows(context, ASSIGNMENT_TABLE, policyId)).toBe(1);
			expect(await countRows(context, SCOPE_ASSIGNMENT_TABLE, policyId)).toBe(1);
		});
	});

	it('drops the column on down and can be re-applied', async () => {
		await runSingleMigration(MIGRATION_NAME);

		await undoLastSingleMigration();

		await withContext(async (context) => {
			const table = await getPolicyTable(context);
			expect(table.findColumnByName('description')).toBeUndefined();
		});

		await runSingleMigration(MIGRATION_NAME);

		await withContext(async (context) => {
			const table = await getPolicyTable(context);
			expect(table.findColumnByName('description')).toBeDefined();
		});
	});
});
