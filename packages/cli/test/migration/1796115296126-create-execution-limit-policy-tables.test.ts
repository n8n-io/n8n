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

const MIGRATION_NAME = 'CreateExecutionLimitPolicyTables1796115296126';
const POLICY_TABLE = 'execution_limit_policy';
const ASSIGNMENT_TABLE = 'execution_limit_policy_assignment';
const SCOPE_ASSIGNMENT_TABLE = 'execution_limit_policy_scope_assignment';
const OLD_TABLE = 'project_execution_limit';

describe('CreateExecutionLimitPolicyTables migration', () => {
	let dataSource: DataSource;

	beforeAll(async () => {
		const dbConnection = Container.get(DbConnection);
		await dbConnection.init();
		dataSource = Container.get(DataSource);
		const context = createTestMigrationContext(dataSource);
		await context.queryRunner.clearDatabase();
		await context.queryRunner.release();
		await initDbUpToMigration(MIGRATION_NAME);
		await runSingleMigration(MIGRATION_NAME);
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	async function insertProject(context: TestMigrationContext) {
		const id = randomUUID();
		const now = new Date();
		await context.runQuery(
			`INSERT INTO ${context.escape.tableName('project')} ("id", "name", "type", "customTelemetryTags", "createdAt", "updatedAt")
			 VALUES (:id, :name, :type, :tags, :createdAt, :updatedAt)`,
			{ id, name: 'Project', type: 'team', tags: '[]', createdAt: now, updatedAt: now },
		);
		return id;
	}

	async function insertPolicy(
		context: TestMigrationContext,
		{
			name = `policy-${randomUUID()}` as string | null,
			projectId = null as string | null,
			periodUnit = 'month' as string | null,
			maxExecutions = 100 as number | null,
		} = {},
	) {
		const id = uuidv7();
		const now = new Date();
		await context.runQuery(
			`INSERT INTO ${context.escape.tableName(POLICY_TABLE)} ("id", "name", "projectId", "periodUnit", "maxExecutions", "createdAt", "updatedAt")
			 VALUES (:id, :name, :projectId, :periodUnit, :maxExecutions, :createdAt, :updatedAt)`,
			{ id, name, projectId, periodUnit, maxExecutions, createdAt: now, updatedAt: now },
		);
		return id;
	}

	async function countPolicies(context: TestMigrationContext, policyId: string) {
		const rows = await context.runQuery<Array<{ c: number }>>(
			`SELECT COUNT(*) as c FROM ${context.escape.tableName(POLICY_TABLE)} WHERE "id" = :policyId`,
			{ policyId },
		);
		return Number(rows[0].c);
	}

	async function insertAssignment(
		context: TestMigrationContext,
		policyId: string,
		projectId: string,
	) {
		await context.runQuery(
			`INSERT INTO ${context.escape.tableName(ASSIGNMENT_TABLE)} ("policyId", "projectId", "createdAt")
			 VALUES (:policyId, :projectId, :createdAt)`,
			{ policyId, projectId, createdAt: new Date() },
		);
	}

	async function insertScopeAssignment(
		context: TestMigrationContext,
		policyId: string,
		scope: string,
	) {
		await context.runQuery(
			`INSERT INTO ${context.escape.tableName(SCOPE_ASSIGNMENT_TABLE)} ("policyId", "scope", "createdAt")
			 VALUES (:policyId, :scope, :createdAt)`,
			{ policyId, scope, createdAt: new Date() },
		);
	}

	async function count(context: TestMigrationContext, table: string, policyId: string) {
		const rows = await context.runQuery<Array<{ c: number }>>(
			`SELECT COUNT(*) as c FROM ${context.escape.tableName(table)} WHERE "policyId" = :policyId`,
			{ policyId },
		);
		return Number(rows[0].c);
	}

	async function countByProject(context: TestMigrationContext, projectId: string) {
		const rows = await context.runQuery<Array<{ c: number }>>(
			`SELECT COUNT(*) as c FROM ${context.escape.tableName(ASSIGNMENT_TABLE)} WHERE "projectId" = :projectId`,
			{ projectId },
		);
		return Number(rows[0].c);
	}

	describe('policy', () => {
		it('rejects a second policy with the same name', async () => {
			const context = createTestMigrationContext(dataSource);
			await insertPolicy(context, { name: 'Free tier' });

			await expect(insertPolicy(context, { name: 'Free tier' })).rejects.toThrow();
			await context.queryRunner.release();
		});

		it.each(['day', 'week', 'month'])('accepts the %s period unit', async (periodUnit) => {
			const context = createTestMigrationContext(dataSource);
			const policyId = await insertPolicy(context, { periodUnit });

			expect(await countPolicies(context, policyId)).toBe(1);
			await context.queryRunner.release();
		});

		it.each([
			['a missing period unit', { periodUnit: null }],
			['an unknown period unit', { periodUnit: 'year' }],
			['a zero max executions value', { maxExecutions: 0 }],
		])('rejects %s', async (_, values) => {
			const context = createTestMigrationContext(dataSource);

			await expect(insertPolicy(context, values)).rejects.toThrow();
			await context.queryRunner.release();
		});

		it('accepts a policy with no max executions value', async () => {
			const context = createTestMigrationContext(dataSource);
			const policyId = await insertPolicy(context, { maxExecutions: null });

			expect(await countPolicies(context, policyId)).toBe(1);
			await context.queryRunner.release();
		});
	});

	describe('own policy of a project', () => {
		it('accepts a policy with no name and one owner project per row', async () => {
			const context = createTestMigrationContext(dataSource);
			const [first, second] = [await insertProject(context), await insertProject(context)];

			const ids = [
				await insertPolicy(context, { name: null, projectId: first }),
				await insertPolicy(context, { name: null, projectId: second }),
			];

			for (const id of ids) expect(await countPolicies(context, id)).toBe(1);
			await context.queryRunner.release();
		});

		it('rejects a second own policy for the same project', async () => {
			const context = createTestMigrationContext(dataSource);
			const projectId = await insertProject(context);
			await insertPolicy(context, { name: null, projectId });

			await expect(insertPolicy(context, { name: null, projectId })).rejects.toThrow();
			await context.queryRunner.release();
		});

		it('rejects a policy with neither a name nor an owner project', async () => {
			const context = createTestMigrationContext(dataSource);

			await expect(insertPolicy(context, { name: null })).rejects.toThrow();
			await context.queryRunner.release();
		});

		it('rejects a policy with both a name and an owner project', async () => {
			const context = createTestMigrationContext(dataSource);
			const projectId = await insertProject(context);

			await expect(insertPolicy(context, { projectId })).rejects.toThrow();
			await context.queryRunner.release();
		});

		it('rejects an owner project that does not exist', async () => {
			const context = createTestMigrationContext(dataSource);

			await expect(
				insertPolicy(context, { name: null, projectId: randomUUID() }),
			).rejects.toThrow();
			await context.queryRunner.release();
		});

		it('deletes the own policy and its assignment when the project is deleted', async () => {
			const context = createTestMigrationContext(dataSource);
			const projectId = await insertProject(context);
			const policyId = await insertPolicy(context, { name: null, projectId });
			await insertAssignment(context, policyId, projectId);

			await context.runQuery(
				`DELETE FROM ${context.escape.tableName('project')} WHERE "id" = :id`,
				{ id: projectId },
			);

			expect(await countPolicies(context, policyId)).toBe(0);
			expect(await count(context, ASSIGNMENT_TABLE, policyId)).toBe(0);
			await context.queryRunner.release();
		});
	});

	describe('project assignment', () => {
		it('allows two policies on one project', async () => {
			const context = createTestMigrationContext(dataSource);
			const projectId = await insertProject(context);
			const first = await insertPolicy(context);
			const second = await insertPolicy(context);

			await insertAssignment(context, first, projectId);
			await insertAssignment(context, second, projectId);

			expect(await countByProject(context, projectId)).toBe(2);
			await context.queryRunner.release();
		});

		it('rejects the same policy twice on one project', async () => {
			const context = createTestMigrationContext(dataSource);
			const projectId = await insertProject(context);
			const policyId = await insertPolicy(context);
			await insertAssignment(context, policyId, projectId);

			await expect(insertAssignment(context, policyId, projectId)).rejects.toThrow();
			await context.queryRunner.release();
		});

		it('rejects an assignment to a project that does not exist', async () => {
			const context = createTestMigrationContext(dataSource);
			const policyId = await insertPolicy(context);

			await expect(insertAssignment(context, policyId, randomUUID())).rejects.toThrow();
			await context.queryRunner.release();
		});

		it('rejects an assignment of a policy that does not exist', async () => {
			const context = createTestMigrationContext(dataSource);
			const projectId = await insertProject(context);

			await expect(insertAssignment(context, uuidv7(), projectId)).rejects.toThrow();
			await context.queryRunner.release();
		});

		it('drops the assignments of a project when the project is deleted', async () => {
			const context = createTestMigrationContext(dataSource);
			const projectId = await insertProject(context);
			const policyId = await insertPolicy(context);
			await insertAssignment(context, policyId, projectId);

			await context.runQuery(
				`DELETE FROM ${context.escape.tableName('project')} WHERE "id" = :id`,
				{ id: projectId },
			);

			expect(await countByProject(context, projectId)).toBe(0);
			await context.queryRunner.release();
		});
	});

	describe('scope assignment', () => {
		it.each(['instance', 'newProjects', 'personalProjects'])(
			'accepts the %s scope',
			async (scope) => {
				const context = createTestMigrationContext(dataSource);
				const policyId = await insertPolicy(context);

				await insertScopeAssignment(context, policyId, scope);

				expect(await count(context, SCOPE_ASSIGNMENT_TABLE, policyId)).toBe(1);
				await context.queryRunner.release();
			},
		);

		it('rejects an unknown scope', async () => {
			const context = createTestMigrationContext(dataSource);
			const policyId = await insertPolicy(context);

			await expect(insertScopeAssignment(context, policyId, 'teamProjects')).rejects.toThrow();
			await context.queryRunner.release();
		});

		it('allows two policies on one scope', async () => {
			const context = createTestMigrationContext(dataSource);
			const first = await insertPolicy(context);
			const second = await insertPolicy(context);

			await insertScopeAssignment(context, first, 'newProjects');
			await insertScopeAssignment(context, second, 'newProjects');

			expect(await count(context, SCOPE_ASSIGNMENT_TABLE, first)).toBe(1);
			expect(await count(context, SCOPE_ASSIGNMENT_TABLE, second)).toBe(1);
			await context.queryRunner.release();
		});

		it('rejects an assignment of a policy that does not exist', async () => {
			const context = createTestMigrationContext(dataSource);

			await expect(insertScopeAssignment(context, uuidv7(), 'newProjects')).rejects.toThrow();
			await context.queryRunner.release();
		});
	});

	it('drops the rows of both assignment tables when the policy is deleted', async () => {
		const context = createTestMigrationContext(dataSource);
		const projectId = await insertProject(context);
		const policyId = await insertPolicy(context);
		await insertAssignment(context, policyId, projectId);
		await insertScopeAssignment(context, policyId, 'personalProjects');

		await context.runQuery(
			`DELETE FROM ${context.escape.tableName(POLICY_TABLE)} WHERE "id" = :id`,
			{ id: policyId },
		);

		expect(await count(context, ASSIGNMENT_TABLE, policyId)).toBe(0);
		expect(await count(context, SCOPE_ASSIGNMENT_TABLE, policyId)).toBe(0);
		await context.queryRunner.release();
	});

	it('creates the columns and the cascading foreign keys of the three tables', async () => {
		const context = createTestMigrationContext(dataSource);
		const getTable = async (name: string) =>
			await context.queryRunner.getTable(`${context.tablePrefix}${name}`);
		const cascadeTo = (column: string, table: string) =>
			expect.objectContaining({
				columnNames: [column],
				referencedTableName: `${context.tablePrefix}${table}`,
				referencedColumnNames: ['id'],
				onDelete: 'CASCADE',
			});
		const idType = context.isPostgres ? 'uuid' : 'varchar';
		const textType = context.isPostgres ? 'character varying' : 'varchar';

		const policy = await getTable(POLICY_TABLE);
		expect(policy?.columns.map(({ name, type, isNullable }) => [name, type, isNullable])).toEqual(
			expect.arrayContaining([
				['id', idType, false],
				['name', textType, true],
				['projectId', textType, true],
				['periodUnit', textType, false],
				['maxExecutions', 'integer', true],
			]),
		);
		expect(policy?.columns.map(({ name }) => name).sort()).toEqual(
			['createdAt', 'id', 'maxExecutions', 'name', 'periodUnit', 'projectId', 'updatedAt'].sort(),
		);
		expect(policy?.foreignKeys).toEqual([cascadeTo('projectId', 'project')]);

		const assignment = await getTable(ASSIGNMENT_TABLE);
		expect(assignment?.columns.map(({ name }) => name).sort()).toEqual(
			['createdAt', 'policyId', 'projectId'].sort(),
		);
		expect(assignment?.foreignKeys).toHaveLength(2);
		expect(assignment?.foreignKeys).toEqual(
			expect.arrayContaining([
				cascadeTo('policyId', POLICY_TABLE),
				cascadeTo('projectId', 'project'),
			]),
		);

		const scopeAssignment = await getTable(SCOPE_ASSIGNMENT_TABLE);
		expect(scopeAssignment?.columns.map(({ name }) => name).sort()).toEqual(
			['createdAt', 'policyId', 'scope'].sort(),
		);
		expect(scopeAssignment?.foreignKeys).toEqual([cascadeTo('policyId', POLICY_TABLE)]);
		await context.queryRunner.release();
	});

	it('keeps the single project limit table', async () => {
		const context = createTestMigrationContext(dataSource);

		expect(await context.queryRunner.hasTable(`${context.tablePrefix}${OLD_TABLE}`)).toBe(true);
		await context.queryRunner.release();
	});

	it('drops the three tables on down and can be re-applied', async () => {
		await undoLastSingleMigration();

		const context = createTestMigrationContext(dataSource);
		const prefixed = (table: string) => `${context.tablePrefix}${table}`;
		for (const table of [POLICY_TABLE, ASSIGNMENT_TABLE, SCOPE_ASSIGNMENT_TABLE]) {
			expect(await context.queryRunner.hasTable(prefixed(table))).toBe(false);
		}
		await context.queryRunner.release();

		await runSingleMigration(MIGRATION_NAME);
		const afterContext = createTestMigrationContext(dataSource);
		for (const table of [POLICY_TABLE, ASSIGNMENT_TABLE, SCOPE_ASSIGNMENT_TABLE]) {
			expect(await afterContext.queryRunner.hasTable(prefixed(table))).toBe(true);
		}
		expect(await afterContext.queryRunner.hasTable(prefixed(OLD_TABLE))).toBe(true);
		await afterContext.queryRunner.release();
	});
});
