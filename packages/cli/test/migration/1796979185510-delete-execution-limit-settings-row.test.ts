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

const MIGRATION_NAME = 'DeleteExecutionLimitSettingsRow1796979185510';
const SETTINGS_KEY = 'features.executionLimits';
const OTHER_SETTINGS_KEY = 'features.other';

type SettingsRow = { value: unknown; loadOnStartup: boolean };

describe('DeleteExecutionLimitSettingsRow migration', () => {
	let dataSource: DataSource;

	async function withContext<T>(run: (context: TestMigrationContext) => Promise<T>): Promise<T> {
		const context = createTestMigrationContext(dataSource);
		try {
			return await run(context);
		} finally {
			await context.queryRunner.release();
		}
	}

	async function insertSettings(key: string, value: string): Promise<void> {
		await withContext(async ({ escape, runQuery }) => {
			await runQuery(
				`INSERT INTO ${escape.tableName('settings')} (${escape.columnName('key')}, ${escape.columnName('value')}, ${escape.columnName('loadOnStartup')}) VALUES (:key, :value, :loadOnStartup)`,
				{ key, value, loadOnStartup: false },
			);
		});
	}

	async function readSettings(key: string): Promise<SettingsRow | null> {
		return await withContext(async ({ escape, runQuery }) => {
			const rows = await runQuery<Array<{ value: string; loadOnStartup: boolean | number }>>(
				`SELECT ${escape.columnName('value')} AS value, ${escape.columnName('loadOnStartup')} AS ${escape.columnName('loadOnStartup')} FROM ${escape.tableName('settings')} WHERE ${escape.columnName('key')} = :key`,
				{ key },
			);
			if (rows.length === 0) return null;
			return {
				value: jsonParse<unknown>(rows[0].value),
				loadOnStartup: Boolean(rows[0].loadOnStartup),
			};
		});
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

	it('deletes the execution limit row and keeps the other settings rows', async () => {
		await insertSettings(SETTINGS_KEY, JSON.stringify({ defaultProjectMaxExecutions: 10 }));
		await insertSettings(OTHER_SETTINGS_KEY, JSON.stringify({ enabled: true }));

		await runSingleMigration(MIGRATION_NAME);

		expect(await readSettings(SETTINGS_KEY)).toBeNull();
		expect(await readSettings(OTHER_SETTINGS_KEY)).toEqual({
			value: { enabled: true },
			loadOnStartup: false,
		});
	});

	it('migrates an instance with no execution limit row', async () => {
		await runSingleMigration(MIGRATION_NAME);

		expect(await readSettings(SETTINGS_KEY)).toBeNull();
	});

	it('adds an empty row on revert, and deletes it again on the next run', async () => {
		await insertSettings(SETTINGS_KEY, JSON.stringify({ defaultProjectMaxExecutions: 10 }));
		await runSingleMigration(MIGRATION_NAME);

		await undoLastSingleMigration();

		expect(await readSettings(SETTINGS_KEY)).toEqual({ value: {}, loadOnStartup: false });

		await runSingleMigration(MIGRATION_NAME);

		expect(await readSettings(SETTINGS_KEY)).toBeNull();
	});

	it('keeps an existing row on revert', async () => {
		await runSingleMigration(MIGRATION_NAME);
		await insertSettings(SETTINGS_KEY, JSON.stringify({ x: 1 }));

		await undoLastSingleMigration();

		expect(await readSettings(SETTINGS_KEY)).toEqual({ value: { x: 1 }, loadOnStartup: false });
	});
});
