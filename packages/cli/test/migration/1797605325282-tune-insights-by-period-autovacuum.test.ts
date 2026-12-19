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

const MIGRATION_NAME = 'TuneInsightsByPeriodAutovacuum1797605325282';

const STORAGE_OPTIONS = [
	'fillfactor=90',
	'autovacuum_vacuum_scale_factor=0.0',
	'autovacuum_vacuum_threshold=1000',
];

describe('TuneInsightsByPeriodAutovacuum Migration', () => {
	let dataSource: DataSource;
	let context: TestMigrationContext;

	beforeAll(async () => {
		const dbConnection = Container.get(DbConnection);
		await dbConnection.init();
		dataSource = Container.get(DataSource);

		const setup = createTestMigrationContext(dataSource);
		await setup.queryRunner.clearDatabase();
		await setup.queryRunner.release();

		await initDbUpToMigration(MIGRATION_NAME);
		await runSingleMigration(MIGRATION_NAME);
	});

	beforeEach(() => {
		context = createTestMigrationContext(dataSource);
	});

	afterEach(async () => {
		await context
			.runQuery(`DELETE FROM ${context.escape.tableName('insights_by_period')}`)
			.catch(() => {});
		await context
			.runQuery(`DELETE FROM ${context.escape.tableName('insights_metadata')}`)
			.catch(() => {});
		await context
			.runQuery(`DELETE FROM ${context.escape.tableName('workflow_entity')}`)
			.catch(() => {});
		await context.runQuery(`DELETE FROM ${context.escape.tableName('project')}`).catch(() => {});
		await context.queryRunner.release();
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	const column = (name: string) => context.escape.columnName(name);

	async function insertRow(tableName: string, row: Record<string, unknown>) {
		const keys = Object.keys(row);
		await context.runQuery(
			`INSERT INTO ${context.escape.tableName(tableName)} (${keys.map(column).join(', ')}) VALUES (${keys.map((key) => `:${key}`).join(', ')})`,
			row,
		);
	}

	async function insertParentRows() {
		const now = '2026-11-19 10:00:00.000';
		await insertRow('project', {
			id: 'project-1',
			name: 'Project 1',
			type: 'personal',
			createdAt: now,
			updatedAt: now,
		});
		await insertRow('workflow_entity', {
			id: 'wf-1',
			name: 'Workflow 1',
			active: false,
			createdAt: now,
			updatedAt: now,
			nodes: '[]',
			connections: '{}',
			versionId: 'version-1',
			settings: '{}',
		});
		await insertRow('insights_metadata', {
			workflowId: 'wf-1',
			projectId: 'project-1',
			workflowName: 'Workflow 1',
			projectName: 'Project 1',
		});
	}

	async function selectMetaId() {
		const rows = await context.runQuery<Array<{ metaId: number }>>(
			`SELECT ${column('metaId')} AS "metaId" FROM ${context.escape.tableName('insights_metadata')} WHERE ${column('workflowId')} = :workflowId`,
			{ workflowId: 'wf-1' },
		);
		return rows[0].metaId;
	}

	async function insertPeriodRow() {
		const metaId = await selectMetaId();
		await insertRow('insights_by_period', {
			metaId,
			type: 2,
			periodUnit: 0,
			periodStart: '2025-06-01 23:00:00',
			value: 1,
		});
		return metaId;
	}

	async function countPeriodRows(metaId: number) {
		const [{ count }] = await context.runQuery<Array<{ count: string | number }>>(
			`SELECT COUNT(*) AS "count" FROM ${context.escape.tableName('insights_by_period')} WHERE ${column('metaId')} = :metaId`,
			{ metaId },
		);
		return Number(count);
	}

	async function selectReloptions() {
		const [{ reloptions }] = await context.runQuery<Array<{ reloptions: string[] | null }>>(
			`SELECT reloptions FROM pg_class WHERE oid = to_regclass('${context.escape.tableName('insights_by_period')}')`,
		);
		return reloptions ?? [];
	}

	it('sets the storage options of insights_by_period on Postgres', async () => {
		if (!context.isPostgres) return;

		expect(await selectReloptions()).toEqual(expect.arrayContaining(STORAGE_OPTIONS));
	});

	it('keeps the seeded period row across down and up on SQLite', async () => {
		if (!context.isSqlite) return;

		await insertParentRows();
		const metaId = await insertPeriodRow();
		await context.queryRunner.release();

		await undoLastSingleMigration();
		context = createTestMigrationContext(dataSource);

		expect(await countPeriodRows(metaId)).toBe(1);

		await context.queryRunner.release();
		await runSingleMigration(MIGRATION_NAME);
		context = createTestMigrationContext(dataSource);

		expect(await countPeriodRows(metaId)).toBe(1);
	});

	it('resets the storage options in down and sets them again in up on Postgres', async () => {
		if (!context.isPostgres) return;

		await insertParentRows();
		const metaId = await insertPeriodRow();
		await context.queryRunner.release();

		await undoLastSingleMigration();
		context = createTestMigrationContext(dataSource);

		const reloptions = await selectReloptions();
		for (const option of STORAGE_OPTIONS) {
			expect(reloptions).not.toContain(option);
		}
		expect(await countPeriodRows(metaId)).toBe(1);

		await context.queryRunner.release();
		await runSingleMigration(MIGRATION_NAME);
		context = createTestMigrationContext(dataSource);

		expect(await selectReloptions()).toEqual(expect.arrayContaining(STORAGE_OPTIONS));
		expect(await countPeriodRows(metaId)).toBe(1);
	});
});
