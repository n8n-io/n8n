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

const migration = 'CreateSecurityRuleStateTable1796908908911';

describe('CreateSecurityRuleStateTable1796908908911', () => {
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

	async function getTables() {
		return await withContext(async ({ queryRunner, tablePrefix }) => {
			const state = await queryRunner.getTable(`${tablePrefix}security_rule_state`);
			const affected = await queryRunner.getTable(`${tablePrefix}security_rule_affected_workflow`);
			return {
				stateColumns: state?.columns.map(({ name }) => name).sort(),
				affectedColumns: affected?.columns.map(({ name }) => name).sort(),
			};
		});
	}

	async function insertRows(context: TestMigrationContext) {
		const { escape, runQuery } = context;
		const workflowTable = escape.tableName('workflow_entity');
		await runQuery(
			`INSERT INTO ${workflowTable} (${['id', 'name', 'active', 'nodes', 'connections', 'createdAt', 'updatedAt', 'triggerCount', 'versionId'].map((name) => escape.columnName(name)).join(', ')}) VALUES (:id, :name, :active, :nodes, :connections, :createdAt, :updatedAt, :triggerCount, :versionId)`,
			{
				id: 'wf-1',
				name: 'Workflow 1',
				active: false,
				nodes: '[]',
				connections: '{}',
				createdAt: new Date(),
				updatedAt: new Date(),
				triggerCount: 0,
				versionId: 'version-1',
			},
		);
		await runQuery(
			`INSERT INTO ${escape.tableName('security_rule_state')} (${['ruleId', 'ranAt', 'scannedAt', 'decision'].map((name) => escape.columnName(name)).join(', ')}) VALUES (:ruleId, :ranAt, :scannedAt, :decision)`,
			{ ruleId: 'git-node-risk', ranAt: new Date(), scannedAt: new Date(), decision: 'kept' },
		);
		await runQuery(
			`INSERT INTO ${escape.tableName('security_rule_affected_workflow')} (${escape.columnName('ruleId')}, ${escape.columnName('workflowId')}) VALUES (:ruleId, :workflowId)`,
			{ ruleId: 'git-node-risk', workflowId: 'wf-1' },
		);
	}

	async function countAffectedRows(context: TestMigrationContext) {
		const [{ count }] = await context.runQuery<Array<{ count: number | string }>>(
			`SELECT COUNT(*) AS count FROM ${context.escape.tableName('security_rule_affected_workflow')}`,
		);
		return Number(count);
	}

	it('creates both tables, removes them on revert, and creates them again', async () => {
		expect(await getTables()).toEqual({ stateColumns: undefined, affectedColumns: undefined });

		await runSingleMigration(migration);

		const created = {
			stateColumns: [
				'createdAt',
				'decision',
				'overriddenAt',
				'overriddenById',
				'override',
				'ranAt',
				'ruleId',
				'scannedAt',
				'updatedAt',
			],
			affectedColumns: ['createdAt', 'ruleId', 'updatedAt', 'workflowId'],
		};
		expect(await getTables()).toEqual(created);

		await undoLastSingleMigration();
		expect(await getTables()).toEqual({ stateColumns: undefined, affectedColumns: undefined });

		await runSingleMigration(migration);
		expect(await getTables()).toEqual(created);
	});

	it('deletes the affected rows of a workflow with the workflow', async () => {
		await runSingleMigration(migration);

		await withContext(async (context) => {
			await insertRows(context);
			expect(await countAffectedRows(context)).toBe(1);

			await context.runQuery(
				`DELETE FROM ${context.escape.tableName('workflow_entity')} WHERE ${context.escape.columnName('id')} = :id`,
				{ id: 'wf-1' },
			);

			expect(await countAffectedRows(context)).toBe(0);
		});
	});

	it('refuses a decision outside the allowed values', async () => {
		await runSingleMigration(migration);

		await withContext(async ({ escape, runQuery }) => {
			await expect(
				runQuery(
					`INSERT INTO ${escape.tableName('security_rule_state')} (${['ruleId', 'ranAt', 'scannedAt', 'decision'].map((name) => escape.columnName(name)).join(', ')}) VALUES (:ruleId, :ranAt, :scannedAt, :decision)`,
					{ ruleId: 'rule', ranAt: new Date(), scannedAt: new Date(), decision: 'maybe' },
				),
			).rejects.toThrow();
		});
	});
});
