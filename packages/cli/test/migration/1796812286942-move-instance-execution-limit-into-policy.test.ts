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
import { jsonParse } from 'n8n-workflow';

import { indexColumnsInOrder } from './shared/index-columns';

const MIGRATION_NAME = 'MoveInstanceExecutionLimitIntoPolicy1796812286942';
const SETTINGS_KEY = 'features.executionLimits';
const SCOPE_INDEX_NAME = 'execution_limit_scope';

const FIRST_POLICY_ID = '019b0000-0000-7000-8000-000000000001';
const SECOND_POLICY_ID = '019b0000-0000-7000-8000-000000000002';

type PolicyRow = { name: string | null; periodUnit: string; maxExecutions: number | null };

describe('MoveInstanceExecutionLimitIntoPolicy migration', () => {
	let dataSource: DataSource;

	async function withContext<T>(run: (context: TestMigrationContext) => Promise<T>): Promise<T> {
		const context = createTestMigrationContext(dataSource);
		try {
			return await run(context);
		} finally {
			await context.queryRunner.release();
		}
	}

	async function insertSettings(value: string): Promise<void> {
		await withContext(async ({ escape, runQuery }) => {
			await runQuery(
				`INSERT INTO ${escape.tableName('settings')} (${escape.columnName('key')}, ${escape.columnName('value')}, ${escape.columnName('loadOnStartup')}) VALUES (:key, :value, :loadOnStartup)`,
				{ key: SETTINGS_KEY, value, loadOnStartup: false },
			);
		});
	}

	async function readSettings(): Promise<unknown> {
		return await withContext(async ({ escape, runQuery }) => {
			const rows = await runQuery<Array<{ value: string }>>(
				`SELECT ${escape.columnName('value')} AS value FROM ${escape.tableName('settings')} WHERE ${escape.columnName('key')} = :key`,
				{ key: SETTINGS_KEY },
			);
			return rows.length === 0 ? null : jsonParse<unknown>(rows[0].value);
		});
	}

	async function insertPolicy(id: string, name: string | null): Promise<void> {
		await withContext(async ({ escape, runQuery }) => {
			await runQuery(
				`INSERT INTO ${escape.tableName('execution_limit_policy')} (${['id', 'name', 'periodUnit', 'maxExecutions'].map(escape.columnName).join(', ')}) VALUES (:id, :name, 'day', 10)`,
				{ id, name },
			);
		});
	}

	async function insertScopeAssignment(policyId: string, scope: string): Promise<void> {
		await withContext(async ({ escape, runQuery }) => {
			await runQuery(
				`INSERT INTO ${escape.tableName('execution_limit_policy_scope_assignment')} (${escape.columnName('policyId')}, ${escape.columnName('scope')}) VALUES (:policyId, :scope)`,
				{ policyId, scope },
			);
		});
	}

	async function readScopeAssignments(): Promise<Array<{ policyId: string; scope: string }>> {
		return await withContext(async ({ escape, runQuery }) => {
			return await runQuery(
				`SELECT ${escape.columnName('policyId')} AS ${escape.columnName('policyId')}, ${escape.columnName('scope')} AS scope FROM ${escape.tableName('execution_limit_policy_scope_assignment')} ORDER BY ${escape.columnName('scope')}, ${escape.columnName('policyId')}`,
			);
		});
	}

	async function readInstancePolicies(): Promise<PolicyRow[]> {
		return await withContext(async ({ escape, runQuery }) => {
			const policy = escape.tableName('execution_limit_policy');
			const scope = escape.tableName('execution_limit_policy_scope_assignment');
			const rows = await runQuery<PolicyRow[]>(
				`SELECT p.${escape.columnName('name')} AS name, p.${escape.columnName('periodUnit')} AS ${escape.columnName('periodUnit')}, p.${escape.columnName('maxExecutions')} AS ${escape.columnName('maxExecutions')} FROM ${policy} p INNER JOIN ${scope} s ON s.${escape.columnName('policyId')} = p.${escape.columnName('id')} WHERE s.${escape.columnName('scope')} = 'instance'`,
			);
			// SQLite and Postgres return the maximum as a number; keep the shape strict.
			return rows.map(({ name, periodUnit, maxExecutions }) => ({
				name,
				periodUnit,
				maxExecutions: maxExecutions === null ? null : Number(maxExecutions),
			}));
		});
	}

	async function readScopeIndexColumns(): Promise<string[] | undefined> {
		return await withContext(
			async (context) => await indexColumnsInOrder(context, SCOPE_INDEX_NAME),
		);
	}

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

	it('moves a settings row with a limit into an instance policy and removes the limit keys from the row', async () => {
		await insertSettings(
			JSON.stringify({
				periodUnit: 'week',
				instanceMaxExecutions: 100,
				defaultProjectMaxExecutions: 10,
			}),
		);

		await runSingleMigration(MIGRATION_NAME);

		expect(await readInstancePolicies()).toEqual([
			{ name: null, periodUnit: 'week', maxExecutions: 100 },
		]);
		expect(await readSettings()).toEqual({ defaultProjectMaxExecutions: 10 });
		expect(await readScopeIndexColumns()).toEqual(['scope']);
	});

	it('moves a settings row with no maximum into an instance policy with no maximum and the same period', async () => {
		await insertSettings(JSON.stringify({ periodUnit: 'day', instanceMaxExecutions: null }));

		await runSingleMigration(MIGRATION_NAME);

		expect(await readInstancePolicies()).toEqual([
			{ name: null, periodUnit: 'day', maxExecutions: null },
		]);
		expect(await readSettings()).toEqual({});
	});

	it('makes no instance policy and no settings row when the instance has no settings row', async () => {
		await runSingleMigration(MIGRATION_NAME);

		expect(await readInstancePolicies()).toEqual([]);
		expect(await readSettings()).toBeNull();
	});

	it('fails when the settings row is not valid, and keeps the row', async () => {
		await insertSettings(JSON.stringify({ periodUnit: 'year', instanceMaxExecutions: 100 }));

		await expect(runSingleMigration(MIGRATION_NAME)).rejects.toThrow();

		expect(await readSettings()).toEqual({ periodUnit: 'year', instanceMaxExecutions: 100 });
	});

	it('keeps the lowest policy of a scope that has several, and rejects a second policy on the instance scope', async () => {
		await insertSettings(JSON.stringify({ periodUnit: 'month', instanceMaxExecutions: 1000 }));
		await insertPolicy(FIRST_POLICY_ID, 'First');
		await insertPolicy(SECOND_POLICY_ID, 'Second');
		await insertScopeAssignment(SECOND_POLICY_ID, 'newProjects');
		await insertScopeAssignment(FIRST_POLICY_ID, 'newProjects');

		await runSingleMigration(MIGRATION_NAME);

		expect((await readScopeAssignments()).filter(({ scope }) => scope === 'newProjects')).toEqual([
			{ policyId: FIRST_POLICY_ID, scope: 'newProjects' },
		]);
		await expect(insertScopeAssignment(SECOND_POLICY_ID, 'instance')).rejects.toThrow(/unique/i);
		expect(await readInstancePolicies()).toEqual([
			{ name: null, periodUnit: 'month', maxExecutions: 1000 },
		]);
	});

	it('restores the settings row and removes the instance policy and the unique index on revert, and runs again', async () => {
		await insertSettings(
			JSON.stringify({
				periodUnit: 'week',
				instanceMaxExecutions: 100,
				defaultProjectMaxExecutions: 10,
			}),
		);
		await runSingleMigration(MIGRATION_NAME);

		await undoLastSingleMigration();

		expect(await readSettings()).toEqual({
			periodUnit: 'week',
			instanceMaxExecutions: 100,
			defaultProjectMaxExecutions: 10,
		});
		expect(await readInstancePolicies()).toEqual([]);
		expect(await readScopeIndexColumns()).toBeUndefined();
		await insertPolicy(FIRST_POLICY_ID, 'First');
		await insertPolicy(SECOND_POLICY_ID, 'Second');
		await insertScopeAssignment(FIRST_POLICY_ID, 'newProjects');
		await insertScopeAssignment(SECOND_POLICY_ID, 'newProjects');
		expect(await readScopeAssignments()).toHaveLength(2);

		await withContext(async ({ escape, runQuery }) => {
			await runQuery(
				`DELETE FROM ${escape.tableName('execution_limit_policy_scope_assignment')} WHERE ${escape.columnName('policyId')} = :id`,
				{ id: SECOND_POLICY_ID },
			);
		});
		await runSingleMigration(MIGRATION_NAME);

		expect(await readInstancePolicies()).toEqual([
			{ name: null, periodUnit: 'week', maxExecutions: 100 },
		]);
	});

	it('writes the default period and no maximum back on revert when the settings row has no instance policy', async () => {
		await runSingleMigration(MIGRATION_NAME);
		// A limit write after the migration creates the lock row with no limit keys.
		await insertSettings('{}');

		await undoLastSingleMigration();

		expect(await readSettings()).toEqual({ periodUnit: 'month', instanceMaxExecutions: null });
	});
});
