import {
	createTestMigrationContext,
	initDbUpToMigration,
	runSingleMigration,
	type TestMigrationContext,
	undoLastSingleMigration,
} from '@n8n/backend-test-utils';
import { DbConnection } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource, type TableColumn } from '@n8n/typeorm';

const MIGRATION_NAME = 'AddFromUserRequestToWorkflowPublicationRetryState1797262864209';

describe('AddFromUserRequestToWorkflowPublicationRetryState Migration', () => {
	let dataSource: DataSource;

	async function withContext<T>(fn: (context: TestMigrationContext) => Promise<T>): Promise<T> {
		const context = createTestMigrationContext(dataSource);
		try {
			return await fn(context);
		} finally {
			await context.queryRunner.release();
		}
	}

	async function insertNote(context: TestMigrationContext): Promise<void> {
		const table = (name: string) => context.escape.tableName(name);

		await context.runQuery(
			`INSERT INTO ${table('workflow_entity')}
			   ("id", "name", "active", "nodes", "connections", "versionId", "createdAt", "updatedAt")
			 VALUES ('wf-1', 'wf-1', true, '[]', '{}', 'v-1', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
		);
		await context.runQuery(
			`INSERT INTO ${table('workflow_publication_retry_state')}
			   ("workflowId", "targetVersionId", "retryDelaySeconds", "createdAt", "updatedAt")
			 VALUES ('wf-1', 'v-1', 60, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
		);
	}

	async function readNotes() {
		return await withContext(async (context) => {
			const rows = await context.runQuery<
				Array<{
					workflowId: string;
					targetVersionId: string;
					retryDelaySeconds: number;
					fromUserRequest?: boolean | number;
				}>
			>(`SELECT * FROM ${context.escape.tableName('workflow_publication_retry_state')}`);
			return rows.map(({ fromUserRequest, ...row }) => ({
				...row,
				...(fromUserRequest !== undefined && { fromUserRequest: Boolean(fromUserRequest) }),
			}));
		});
	}

	async function readColumn(): Promise<TableColumn | undefined> {
		return await withContext(async (context) => {
			const table = await context.queryRunner.getTable(
				`${context.tablePrefix}workflow_publication_retry_state`,
			);
			return table?.findColumnByName('fromUserRequest');
		});
	}

	beforeAll(async () => {
		await Container.get(DbConnection).init();
		dataSource = Container.get(DataSource);
	});

	beforeEach(async () => {
		await withContext(async (context) => await context.queryRunner.clearDatabase());
		await initDbUpToMigration(MIGRATION_NAME);
		await withContext(insertNote);
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	it('adds a non-null column that marks existing notes as not from a user request', async () => {
		await runSingleMigration(MIGRATION_NAME);

		const column = await readColumn();
		expect(column?.isNullable).toBe(false);
		expect(column?.type).toBe('boolean');
		expect(await readNotes()).toEqual([
			expect.objectContaining({
				workflowId: 'wf-1',
				targetVersionId: 'v-1',
				retryDelaySeconds: 60,
				fromUserRequest: false,
			}),
		]);
	});

	it('drops the column on rollback and keeps the notes', async () => {
		await runSingleMigration(MIGRATION_NAME);

		await undoLastSingleMigration();

		expect(await readColumn()).toBeUndefined();
		expect(await readNotes()).toEqual([
			expect.objectContaining({ workflowId: 'wf-1', targetVersionId: 'v-1' }),
		]);

		await runSingleMigration(MIGRATION_NAME);
		expect(await readColumn()).toBeDefined();
	});
});
