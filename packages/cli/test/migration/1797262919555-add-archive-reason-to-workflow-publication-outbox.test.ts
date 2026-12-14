import {
	createTestMigrationContext,
	initDbUpToMigration,
	runSingleMigration,
	undoLastSingleMigration,
} from '@n8n/backend-test-utils';
import { DbConnection } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

const MIGRATION_NAME = 'AddArchiveReasonToWorkflowPublicationOutbox1797262919555';

describe('AddArchiveReasonToWorkflowPublicationOutbox Migration', () => {
	let dataSource: DataSource;

	beforeAll(async () => {
		await Container.get(DbConnection).init();
		dataSource = Container.get(DataSource);
	});

	beforeEach(async () => {
		const context = createTestMigrationContext(dataSource);
		await context.queryRunner.clearDatabase();
		await context.queryRunner.release();
		await initDbUpToMigration(MIGRATION_NAME);
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	async function insertRecord(reason: string): Promise<void> {
		const context = createTestMigrationContext(dataSource);
		try {
			await context.runQuery(
				`INSERT INTO ${context.escape.tableName('workflow_publication_outbox')}
				   ("workflowId", "publishedVersionId", "status", "reason", "createdAt", "updatedAt")
				 VALUES ('workflow-1', 'version-1', 'pending', '${reason}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
			);
		} finally {
			await context.queryRunner.release();
		}
	}

	async function reasons(): Promise<string[]> {
		const context = createTestMigrationContext(dataSource);
		try {
			const rows = await context.runQuery<Array<{ reason: string }>>(
				`SELECT "reason" FROM ${context.escape.tableName('workflow_publication_outbox')}`,
			);
			return rows.map((row) => row.reason);
		} finally {
			await context.queryRunner.release();
		}
	}

	test('refuses the archive reason before the migration', async () => {
		await expect(insertRecord('archive')).rejects.toThrow();
	});

	test('accepts the archive reason after the migration', async () => {
		await runSingleMigration(MIGRATION_NAME);

		await insertRecord('archive');

		expect(await reasons()).toEqual(['archive']);
	});

	test('rewrites archive records to publish when reverted', async () => {
		await runSingleMigration(MIGRATION_NAME);
		await insertRecord('archive');

		await undoLastSingleMigration();

		expect(await reasons()).toEqual(['publish']);
	});
});
