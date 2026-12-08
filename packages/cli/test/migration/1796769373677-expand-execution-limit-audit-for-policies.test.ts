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

const MIGRATION_NAME = 'ExpandExecutionLimitAuditForPolicies1796769373677';
const TABLE = 'execution_limit_audit';

type AuditRow = {
	entity: string | null;
	projectId: string | null;
	field: string | null;
	oldValue: string | null;
	newValue: string | null;
	updatedBy: string | null;
	loginId: string | null;
	policyId: string | null;
};

type StoredRow = { id: number | string; field: string; createdAt: string | Date };

const COLUMNS_BEFORE = [
	'createdAt',
	'field',
	'id',
	'loginId',
	'newValue',
	'oldValue',
	'projectId',
	'updatedBy',
].sort();
const COLUMNS_AFTER = [...COLUMNS_BEFORE, 'entity', 'policyId'].sort();

const SETTINGS = 'settings';
const PROJECT_LIMIT = 'project_execution_limit';
const POLICY = 'execution_limit_policy';
const ASSIGNMENT = 'execution_limit_policy_assignment';
const SCOPE_ASSIGNMENT = 'execution_limit_policy_scope_assignment';
const POLICY_ENTITIES = [POLICY, ASSIGNMENT, SCOPE_ASSIGNMENT];

describe('ExpandExecutionLimitAuditForPolicies migration', () => {
	let dataSource: DataSource;
	let seeded: StoredRow[];

	const projectId = randomUUID();
	const userId = randomUUID();

	// Inserts a row of the shape before this migration: it has no entity and no policyId.
	async function insertOldRow(context: TestMigrationContext, row: Partial<AuditRow>) {
		await context.runQuery(
			`INSERT INTO ${context.escape.tableName(TABLE)} ("projectId", "field", "oldValue", "newValue", "updatedBy", "loginId")
			 VALUES (:projectId, :field, :oldValue, :newValue, :updatedBy, :loginId)`,
			{
				projectId: null,
				field: 'instanceMaxExecutions',
				oldValue: null,
				newValue: null,
				updatedBy: null,
				loginId: null,
				...row,
			},
		);
	}

	async function insertRow(context: TestMigrationContext, row: Partial<AuditRow>) {
		await context.runQuery(
			`INSERT INTO ${context.escape.tableName(TABLE)} ("entity", "projectId", "field", "oldValue", "newValue", "updatedBy", "loginId", "policyId")
			 VALUES (:entity, :projectId, :field, :oldValue, :newValue, :updatedBy, :loginId, :policyId)`,
			{
				entity: SETTINGS,
				projectId: null,
				field: 'instanceMaxExecutions',
				oldValue: null,
				newValue: null,
				updatedBy: null,
				loginId: null,
				policyId: null,
				...row,
			},
		);
	}

	async function readRows(context: TestMigrationContext) {
		return await context.runQuery<StoredRow[]>(
			`SELECT "id", "field", "createdAt" FROM ${context.escape.tableName(TABLE)} ORDER BY "id"`,
		);
	}

	async function readEntities(context: TestMigrationContext) {
		const rows = await context.runQuery<{ entity: string }[]>(
			`SELECT "entity" FROM ${context.escape.tableName(TABLE)} ORDER BY "id"`,
		);
		return rows.map(({ entity }) => entity);
	}

	const time = (value: string | Date) => new Date(value).getTime();
	const normalized = (rows: StoredRow[]) =>
		rows.map(({ id, field, createdAt }) => ({ id: Number(id), field, createdAt: time(createdAt) }));

	beforeAll(async () => {
		const dbConnection = Container.get(DbConnection);
		await dbConnection.init();
		dataSource = Container.get(DataSource);
		const context = createTestMigrationContext(dataSource);
		await context.queryRunner.clearDatabase();
		await context.queryRunner.release();
		await initDbUpToMigration(MIGRATION_NAME);

		const oldContext = createTestMigrationContext(dataSource);
		await insertOldRow(oldContext, {
			field: 'instanceMaxExecutions',
			oldValue: null,
			newValue: '1000',
			updatedBy: userId,
		});
		await insertOldRow(oldContext, {
			projectId,
			field: 'projectMaxExecutions',
			oldValue: '10',
			newValue: '20',
			loginId: 'login-1',
		});
		await insertOldRow(oldContext, {
			field: 'periodUnit',
			oldValue: JSON.stringify('month'),
			newValue: JSON.stringify('week'),
		});
		await insertOldRow(oldContext, {
			field: 'defaultProjectMaxExecutions',
			newValue: '5',
		});
		seeded = await readRows(oldContext);
		await oldContext.queryRunner.release();

		await runSingleMigration(MIGRATION_NAME);
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	it('keeps the rows, their ids and their times', async () => {
		const context = createTestMigrationContext(dataSource);

		const rows = await readRows(context);

		expect(seeded).toHaveLength(4);
		expect(normalized(rows)).toEqual(normalized(seeded));
		await context.queryRunner.release();
	});

	it('keeps the values and the user of a row', async () => {
		const context = createTestMigrationContext(dataSource);

		const rows = await context.runQuery<
			{ field: string; newValue: unknown; updatedBy: string | null; loginId: string | null }[]
		>(
			`SELECT "field", "newValue", "updatedBy", "loginId" FROM ${context.escape.tableName(TABLE)} WHERE "field" IN ('instanceMaxExecutions', 'projectMaxExecutions') ORDER BY "id"`,
		);

		expect(rows.map((row) => [row.field, row.updatedBy, row.loginId])).toEqual([
			['instanceMaxExecutions', userId, null],
			['projectMaxExecutions', null, 'login-1'],
		]);
		const parse = (value: unknown) => (typeof value === 'string' ? JSON.parse(value) : value);
		expect(rows.map((row) => Number(parse(row.newValue)))).toEqual([1000, 20]);
		await context.queryRunner.release();
	});

	it('names the table of each kept row and leaves its policyId empty', async () => {
		const context = createTestMigrationContext(dataSource);

		const entities = await readEntities(context);
		const policyIds = await context.runQuery<{ policyId: string | null }[]>(
			`SELECT "policyId" FROM ${context.escape.tableName(TABLE)} ORDER BY "id"`,
		);

		expect(entities.slice(0, 4)).toEqual([SETTINGS, PROJECT_LIMIT, SETTINGS, SETTINGS]);
		expect(policyIds.slice(0, 4).map(({ policyId }) => policyId)).toEqual([null, null, null, null]);
		await context.queryRunner.release();
	});

	it('gives a new row an id above the kept rows', async () => {
		const context = createTestMigrationContext(dataSource);
		const highest = Math.max(...seeded.map(({ id }) => Number(id)));

		await insertRow(context, { field: 'instanceMaxExecutions', newValue: '5' });

		const rows = await readRows(context);
		expect(Number(rows[rows.length - 1].id)).toBeGreaterThan(highest);
		await context.queryRunner.release();
	});

	it('gives a row that is inserted with no entity the entity settings', async () => {
		const context = createTestMigrationContext(dataSource);

		await insertOldRow(context, { field: 'periodUnit', newValue: JSON.stringify('day') });

		const entities = await readEntities(context);
		expect(entities[entities.length - 1]).toBe(SETTINGS);
		await context.queryRunner.release();
	});

	describe('accepted rows', () => {
		it.each([
			['the period of the settings', { entity: SETTINGS, field: 'periodUnit' }],
			[
				'the instance maximum of the settings',
				{ entity: SETTINGS, field: 'instanceMaxExecutions' },
			],
			[
				'an earlier default project limit',
				{ entity: SETTINGS, field: 'defaultProjectMaxExecutions' },
			],
			[
				'an earlier project limit',
				{ entity: PROJECT_LIMIT, field: 'projectMaxExecutions', projectId },
			],
			['the name of a policy', { entity: POLICY, field: 'name', policyId: randomUUID() }],
			['the period of a policy', { entity: POLICY, field: 'periodUnit', policyId: randomUUID() }],
			[
				'the maximum of a policy',
				{ entity: POLICY, field: 'maxExecutions', policyId: randomUUID() },
			],
			[
				'a policy of a project',
				{ entity: ASSIGNMENT, field: 'policyId', projectId, policyId: randomUUID() },
			],
			['a policy of a scope', { entity: SCOPE_ASSIGNMENT, field: 'scope', policyId: randomUUID() }],
		])('accepts %s', async (_, row) => {
			const context = createTestMigrationContext(dataSource);

			await expect(insertRow(context, row)).resolves.not.toThrow();
			await context.queryRunner.release();
		});

		it('stores a string value and a number value, and reads them back', async () => {
			const context = createTestMigrationContext(dataSource);
			const policyId = randomUUID();
			await insertRow(context, {
				entity: POLICY,
				field: 'name',
				policyId,
				oldValue: JSON.stringify('Free'),
				newValue: JSON.stringify('Paid'),
			});
			await insertRow(context, {
				entity: POLICY,
				field: 'maxExecutions',
				policyId,
				oldValue: JSON.stringify(10),
				newValue: null,
			});

			// Cast to text: the Postgres driver parses json columns and SQLite does not.
			const rows = await context.runQuery<{ oldValue: string; newValue: string | null }[]>(
				`SELECT CAST("oldValue" AS TEXT) AS "oldValue", CAST("newValue" AS TEXT) AS "newValue" FROM ${context.escape.tableName(TABLE)} WHERE "policyId" = :policyId ORDER BY "id"`,
				{ policyId },
			);

			expect(rows.map(({ oldValue }) => JSON.parse(oldValue))).toEqual(['Free', 10]);
			expect(rows.map(({ newValue }) => newValue && JSON.parse(newValue))).toEqual(['Paid', null]);
			await context.queryRunner.release();
		});
	});

	describe('rejected rows', () => {
		it.each([
			['an unknown table', { entity: 'project', field: 'name', policyId: randomUUID() }],
			['a missing table', { entity: null }],
			['a field of another table', { entity: POLICY, field: 'scope', policyId: randomUUID() }],
			['a setting on a policy', { entity: SETTINGS, field: 'name' }],
			['a missing field', { field: null }],
			['a column of a policy with no policy id', { entity: POLICY, field: 'name' }],
			[
				'a policy of a project with no policy id',
				{ entity: ASSIGNMENT, field: 'policyId', projectId },
			],
			['a policy of a scope with no policy id', { entity: SCOPE_ASSIGNMENT, field: 'scope' }],
			[
				'a policy of a project with no project',
				{ entity: ASSIGNMENT, field: 'policyId', policyId: randomUUID() },
			],
			['a project limit with no project', { entity: PROJECT_LIMIT, field: 'projectMaxExecutions' }],
			['an instance setting with a project', { field: 'periodUnit', projectId }],
			['an instance setting with a policy', { field: 'periodUnit', policyId: randomUUID() }],
			[
				'a column of a policy with a project',
				{ entity: POLICY, field: 'name', projectId, policyId: randomUUID() },
			],
			[
				'a policy of a scope with a project',
				{ entity: SCOPE_ASSIGNMENT, field: 'scope', projectId, policyId: randomUUID() },
			],
		])('rejects %s', async (_, row) => {
			const context = createTestMigrationContext(dataSource);

			await expect(insertRow(context, row)).rejects.toThrow();
			await context.queryRunner.release();
		});
	});

	it('creates an entity column with a default, a nullable policyId column and no foreign key', async () => {
		const context = createTestMigrationContext(dataSource);

		const table = await context.queryRunner.getTable(`${context.tablePrefix}${TABLE}`);

		const policyId = table?.columns.find(({ name }) => name === 'policyId');
		expect(policyId?.type).toBe(context.isPostgres ? 'uuid' : 'varchar');
		expect(policyId?.isNullable).toBe(true);
		const entity = table?.columns.find(({ name }) => name === 'entity');
		expect(entity?.isNullable).toBe(false);
		expect(entity?.default).toContain(SETTINGS);
		expect(table?.foreignKeys).toHaveLength(0);
		expect(table?.columns.map(({ name }) => name).sort()).toEqual(COLUMNS_AFTER);
		await context.queryRunner.release();
	});

	it('indexes the rows of a policy and of a project by time', async () => {
		const context = createTestMigrationContext(dataSource);

		const table = await context.queryRunner.getTable(`${context.tablePrefix}${TABLE}`);

		// Postgres lists the columns of an index in no fixed order.
		expect(table?.indices.map(({ columnNames }) => [...columnNames].sort())).toEqual(
			expect.arrayContaining([
				['createdAt', 'policyId'],
				['createdAt', 'projectId'],
			]),
		);
		await context.queryRunner.release();
	});

	describe('down and up again', () => {
		let keptBeforeDown: StoredRow[];

		beforeAll(async () => {
			const context = createTestMigrationContext(dataSource);
			await insertRow(context, { field: 'periodUnit', newValue: JSON.stringify('day') });
			// The policy rows come last, so they have the highest ids.
			await insertRow(context, { entity: POLICY, field: 'periodUnit', policyId: randomUUID() });
			await insertRow(context, {
				entity: ASSIGNMENT,
				field: 'policyId',
				projectId,
				policyId: randomUUID(),
			});
			const beforeDown = await readRows(context);
			const entities = await readEntities(context);
			await context.queryRunner.release();
			keptBeforeDown = beforeDown.filter((_, i) => !POLICY_ENTITIES.includes(entities[i]));
			expect(keptBeforeDown.length).toBeLessThan(beforeDown.length);

			await undoLastSingleMigration();
		});

		it('removes the policy rows and keeps the others with their ids', async () => {
			const context = createTestMigrationContext(dataSource);

			const rows = await readRows(context);

			expect(normalized(rows)).toEqual(normalized(keptBeforeDown));
			await context.queryRunner.release();
		});

		it('removes the entity and policyId columns and keeps the other columns', async () => {
			const context = createTestMigrationContext(dataSource);

			const table = await context.queryRunner.getTable(`${context.tablePrefix}${TABLE}`);

			expect(table?.columns.map(({ name }) => name).sort()).toEqual(COLUMNS_BEFORE);
			await context.queryRunner.release();
		});

		it('gives a new row an id above the kept rows', async () => {
			const context = createTestMigrationContext(dataSource);
			const keptIds = (await readRows(context)).map(({ id }) => Number(id));

			await insertOldRow(context, { field: 'periodUnit' });

			const rows = await readRows(context);
			expect(Number(rows[rows.length - 1].id)).toBeGreaterThan(Math.max(...keptIds));
			await context.queryRunner.release();
		});

		it('restores the old checks', async () => {
			const context = createTestMigrationContext(dataSource);

			await expect(insertOldRow(context, { field: 'projectMaxExecutions' })).rejects.toThrow();
			await expect(insertOldRow(context, { field: 'periodUnit', projectId })).rejects.toThrow();
			await expect(insertOldRow(context, { field: 'name' })).rejects.toThrow();
			await expect(
				insertOldRow(context, { field: 'projectMaxExecutions', projectId }),
			).resolves.not.toThrow();
			await context.queryRunner.release();
		});

		it('runs again', async () => {
			await runSingleMigration(MIGRATION_NAME);

			const context = createTestMigrationContext(dataSource);
			const table = await context.queryRunner.getTable(`${context.tablePrefix}${TABLE}`);
			expect(table?.columns.map(({ name }) => name).sort()).toEqual(COLUMNS_AFTER);
			await expect(
				insertRow(context, { entity: POLICY, field: 'name', policyId: randomUUID() }),
			).resolves.not.toThrow();
			await context.queryRunner.release();
		});
	});
});
