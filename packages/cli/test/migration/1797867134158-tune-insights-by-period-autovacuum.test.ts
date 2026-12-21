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

const MIGRATION_NAME = 'TuneInsightsByPeriodAutovacuum1797867134158';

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
		await context.queryRunner.release();
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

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

	it('resets the storage options in down and sets them again in up on Postgres', async () => {
		if (!context.isPostgres) return;

		await context.queryRunner.release();
		await undoLastSingleMigration();
		context = createTestMigrationContext(dataSource);

		const reloptions = await selectReloptions();
		for (const option of STORAGE_OPTIONS) {
			expect(reloptions).not.toContain(option);
		}

		await context.queryRunner.release();
		await runSingleMigration(MIGRATION_NAME);
		context = createTestMigrationContext(dataSource);

		expect(await selectReloptions()).toEqual(expect.arrayContaining(STORAGE_OPTIONS));
	});
});
