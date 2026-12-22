import {
	createTestMigrationContext,
	initDbUpToMigration,
	runSingleMigration,
	undoLastSingleMigration,
} from '@n8n/backend-test-utils';
import { DbConnection } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

const MIGRATION_NAME = 'AddPublishedProjectIdToWorkflowPublishedVersion1797932540133';

const PROJECT_A = 'project-a';
const PROJECT_B = 'project-b';

type Role = 'workflow:owner' | 'workflow:editor';

describe('AddPublishedProjectIdToWorkflowPublishedVersion Migration', () => {
	let dataSource: DataSource;

	beforeAll(async () => {
		const dbConnection = Container.get(DbConnection);
		await dbConnection.init();
		dataSource = Container.get(DataSource);
	});

	beforeEach(async () => {
		const context = createTestMigrationContext(dataSource);
		await context.queryRunner.clearDatabase();
		await context.queryRunner.release();
		await initDbUpToMigration(MIGRATION_NAME);
		await insertProject(PROJECT_A);
		await insertProject(PROJECT_B);
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	async function runQuery(sql: string, parameters?: Record<string, unknown>): Promise<void> {
		const context = createTestMigrationContext(dataSource);
		try {
			await context.runQuery(sql, parameters);
		} finally {
			await context.queryRunner.release();
		}
	}

	async function insertProject(id: string): Promise<void> {
		const context = createTestMigrationContext(dataSource);
		const now = new Date();
		await runQuery(
			`INSERT INTO ${context.escape.tableName('project')} ("id", "name", "type", "createdAt", "updatedAt")
			 VALUES (:id, :id, 'team', :now, :now)`,
			{ id, now },
		);
		await context.queryRunner.release();
	}

	async function insertPublishedWorkflow(workflowId: string, shares: Array<[string, Role]>) {
		const context = createTestMigrationContext(dataSource);
		const versionId = `${workflowId}-version`;
		const now = new Date();
		await runQuery(
			`INSERT INTO ${context.escape.tableName('workflow_entity')}
			   ("id", "name", "active", "nodes", "connections", "versionId", "createdAt", "updatedAt")
			 VALUES (:workflowId, :workflowId, false, '[]', '{}', :versionId, :now, :now)`,
			{ workflowId, versionId, now },
		);
		await runQuery(
			`INSERT INTO ${context.escape.tableName('workflow_history')}
			   ("versionId", "workflowId", "authors", "nodes", "connections", "createdAt", "updatedAt")
			 VALUES (:versionId, :workflowId, 'test', '[]', '{}', :now, :now)`,
			{ workflowId, versionId, now },
		);
		await runQuery(
			`INSERT INTO ${context.escape.tableName('workflow_published_version')}
			   ("workflowId", "publishedVersionId", "createdAt", "updatedAt")
			 VALUES (:workflowId, :versionId, :now, :now)`,
			{ workflowId, versionId, now },
		);
		for (const [projectId, role] of shares) {
			await runQuery(
				`INSERT INTO ${context.escape.tableName('shared_workflow')}
				   ("workflowId", "projectId", "role", "createdAt", "updatedAt")
				 VALUES (:workflowId, :projectId, :role, :now, :now)`,
				{ workflowId, projectId, role, now },
			);
		}
		await context.queryRunner.release();
	}

	async function publishedProjects(): Promise<Record<string, string | null>> {
		const context = createTestMigrationContext(dataSource);
		const rows = (await context.queryRunner.query(
			`SELECT "workflowId", "publishedProjectId" FROM ${context.escape.tableName('workflow_published_version')}`,
		)) as Array<{ workflowId: string; publishedProjectId: string | null }>;
		await context.queryRunner.release();
		return Object.fromEntries(rows.map((row) => [row.workflowId, row.publishedProjectId]));
	}

	async function columnNames(): Promise<string[]> {
		const context = createTestMigrationContext(dataSource);
		const table = 'workflow_published_version';
		const rows = context.isSqlite
			? ((await context.queryRunner.query(
					`PRAGMA table_info(${context.escape.tableName(table)})`,
				)) as Array<{ name: string }>)
			: (
					(await context.queryRunner.query(
						'SELECT column_name FROM information_schema.columns WHERE table_name = $1',
						[`${context.tablePrefix}${table}`],
					)) as Array<{ column_name: string }>
				).map((row) => ({ name: row.column_name }));
		await context.queryRunner.release();
		return rows.map((row) => row.name);
	}

	test('backfills the owner project of each mapping row', async () => {
		await insertPublishedWorkflow('wf-in-a', [[PROJECT_A, 'workflow:owner']]);
		await insertPublishedWorkflow('wf-in-b', [[PROJECT_B, 'workflow:owner']]);

		await runSingleMigration(MIGRATION_NAME);

		expect(await publishedProjects()).toEqual({ 'wf-in-a': PROJECT_A, 'wf-in-b': PROJECT_B });
	});

	test('leaves the column empty for a workflow with no owner row', async () => {
		await insertPublishedWorkflow('wf-no-owner', []);

		await runSingleMigration(MIGRATION_NAME);

		expect(await publishedProjects()).toEqual({ 'wf-no-owner': null });
	});

	test('takes the lowest project id for a workflow with two owner rows', async () => {
		await insertPublishedWorkflow('wf-two-owners', [
			[PROJECT_B, 'workflow:owner'],
			[PROJECT_A, 'workflow:owner'],
		]);

		await runSingleMigration(MIGRATION_NAME);

		expect(await publishedProjects()).toEqual({ 'wf-two-owners': PROJECT_A });
	});

	test('ignores a share row that is not the owner', async () => {
		await insertPublishedWorkflow('wf-shared', [
			[PROJECT_A, 'workflow:editor'],
			[PROJECT_B, 'workflow:owner'],
		]);

		await runSingleMigration(MIGRATION_NAME);

		expect(await publishedProjects()).toEqual({ 'wf-shared': PROJECT_B });
	});

	test('down removes the column', async () => {
		await runSingleMigration(MIGRATION_NAME);

		await undoLastSingleMigration();

		expect(await columnNames()).not.toContain('publishedProjectId');
	});

	async function deletePublishedHistoryRow(workflowId: string): Promise<void> {
		const context = createTestMigrationContext(dataSource);
		await runQuery(
			`DELETE FROM ${context.escape.tableName('workflow_history')} WHERE "versionId" = :versionId`,
			{ versionId: `${workflowId}-version` },
		);
		await context.queryRunner.release();
	}

	test('up keeps refusing to delete the history row of a mapping row', async () => {
		await insertPublishedWorkflow('wf-published', [[PROJECT_A, 'workflow:owner']]);

		await runSingleMigration(MIGRATION_NAME);

		await expect(deletePublishedHistoryRow('wf-published')).rejects.toThrow();
	});

	test('down keeps refusing to delete the history row of a mapping row', async () => {
		await insertPublishedWorkflow('wf-published', [[PROJECT_A, 'workflow:owner']]);
		await runSingleMigration(MIGRATION_NAME);

		await undoLastSingleMigration();

		await expect(deletePublishedHistoryRow('wf-published')).rejects.toThrow();
	});
});
