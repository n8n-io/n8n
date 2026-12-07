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

const MIGRATION_NAME = 'AddStartedByToExecutionEntity1796298190231';
const COLUMNS = ['startedByAgentId', 'startedByUserId'];

interface SqliteColumnInfo {
	name: string;
	notnull: number;
}

interface PgColumnInfo {
	column_name: string;
	is_nullable: string;
}

describe('AddStartedByToExecutionEntity Migration', () => {
	let dataSource: DataSource;

	beforeAll(async () => {
		await Container.get(DbConnection).init();
		dataSource = Container.get(DataSource);
	});

	// Each test starts from a clean database, migrated up to this migration.
	beforeEach(async () => {
		const context = createTestMigrationContext(dataSource);
		await context.queryRunner.clearDatabase();
		await context.queryRunner.release();
		await initDbUpToMigration(MIGRATION_NAME);
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	async function isNullable(context: TestMigrationContext, column: string) {
		if (context.isSqlite) {
			const rows = (await context.queryRunner.query(
				`PRAGMA table_info(${context.escape.tableName('execution_entity')})`,
			)) as SqliteColumnInfo[];
			const row = rows.find((r) => r.name === column);
			return row && row.notnull === 0;
		}
		const rows = (await context.queryRunner.query(
			'SELECT column_name, is_nullable FROM information_schema.columns WHERE table_name = $1 AND column_name = $2',
			[`${context.tablePrefix}execution_entity`, column],
		)) as PgColumnInfo[];
		return rows[0] && rows[0].is_nullable === 'YES';
	}

	it('adds both columns as nullable', async () => {
		await runSingleMigration(MIGRATION_NAME);

		const context = createTestMigrationContext(dataSource);
		try {
			for (const column of COLUMNS) {
				expect(await isNullable(context, column)).toBe(true);
			}
		} finally {
			await context.queryRunner.release();
		}
	});

	it('removes both columns on rollback and can be reapplied', async () => {
		await runSingleMigration(MIGRATION_NAME);
		await undoLastSingleMigration();

		let context = createTestMigrationContext(dataSource);
		try {
			for (const column of COLUMNS) {
				expect(await isNullable(context, column)).toBeFalsy();
			}
		} finally {
			await context.queryRunner.release();
		}

		await runSingleMigration(MIGRATION_NAME);

		context = createTestMigrationContext(dataSource);
		try {
			for (const column of COLUMNS) {
				expect(await isNullable(context, column)).toBe(true);
			}
		} finally {
			await context.queryRunner.release();
		}
	});
});
