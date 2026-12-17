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

const MIGRATION_NAME = 'BackfillIsMcpVersionInWorkflowHistory1797501257836';
const ADD_COLUMN_MIGRATION_NAME = 'AddIsMcpVersionToWorkflowHistory1797501257536';

// More than two chunks of 500, so the loop crosses two chunk borders.
const UNTOUCHED_MCP_VERSION_COUNT = 1_201;

// Above the byte budget of one chunk, so the chunk holds this version alone.
const LARGE_NODES = JSON.stringify('x'.repeat(33 * 1024 * 1024));

const SAVED_AT = '2026-01-01 10:00:00.000';
const WRITTEN_LATER_AT = '2026-01-01 10:00:02.000';

describe('BackfillIsMcpVersionInWorkflowHistory Migration', () => {
	let dataSource: DataSource;
	let context: TestMigrationContext;

	const workflowId = randomUUID().slice(0, 16);
	const untouchedMcpVersions = Array.from({ length: UNTOUCHED_MCP_VERSION_COUNT }, () =>
		randomUUID(),
	);
	const humanVersion = randomUUID();
	const mcpInsideAuthorsVersion = randomUUID();
	const mcpWrittenLaterVersion = randomUUID();
	const largeMcpVersion = randomUUID();

	const table = (name: string) => context.escape.tableName(name);
	const column = (name: string) => context.escape.columnName(name);

	async function insertVersion(
		versionId: string,
		authors: string,
		updatedAt: string = SAVED_AT,
		nodes = '[]',
	): Promise<void> {
		await context.runQuery(
			`INSERT INTO ${table('workflow_history')} (${column('versionId')}, ${column('workflowId')}, nodes, connections, authors, ${column('createdAt')}, ${column('updatedAt')})
			 VALUES (:versionId, :workflowId, :nodes, '{}', :authors, :createdAt, :updatedAt)`,
			{ versionId, workflowId, nodes, authors, createdAt: SAVED_AT, updatedAt },
		);
	}

	async function flaggedVersionIds(): Promise<string[]> {
		const rows = await context.runQuery<Array<{ versionId: string }>>(
			`SELECT ${column('versionId')} AS ${column('versionId')} FROM ${table('workflow_history')} WHERE ${column('isMcpVersion')} = TRUE`,
		);
		return rows.map((row) => row.versionId).sort();
	}

	beforeAll(async () => {
		await Container.get(DbConnection).init();
		dataSource = Container.get(DataSource);

		const setup = createTestMigrationContext(dataSource);
		await setup.queryRunner.clearDatabase();
		await setup.queryRunner.release();

		await initDbUpToMigration(MIGRATION_NAME);

		context = createTestMigrationContext(dataSource);

		await context.runQuery(
			`INSERT INTO ${table('workflow_entity')} (id, name, nodes, connections, active, ${column('versionId')}, ${column('createdAt')}, ${column('updatedAt')})
			 VALUES (:id, :id, '[]', '{}', false, :versionId, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
			{ id: workflowId, versionId: humanVersion },
		);
		for (const versionId of untouchedMcpVersions) {
			await insertVersion(versionId, 'Alice (via MCP)');
		}
		await insertVersion(humanVersion, 'Alice');
		await insertVersion(mcpInsideAuthorsVersion, 'Alice (via MCP) and Bob');
		await insertVersion(mcpWrittenLaterVersion, 'Alice (via MCP)', WRITTEN_LATER_AT);
		await insertVersion(largeMcpVersion, 'Alice (via MCP)', SAVED_AT, LARGE_NODES);

		// Release the connection: on SQLite the migration waits for its write lock.
		await context.queryRunner.release();

		await runSingleMigration(MIGRATION_NAME);

		context = createTestMigrationContext(dataSource);
	});

	afterAll(async () => {
		await context.queryRunner.release();
		await Container.get(DbConnection).close();
	});

	it('flags exactly the MCP versions with no write after their insert', async () => {
		expect(await flaggedVersionIds()).toEqual([...untouchedMcpVersions, largeMcpVersion].sort());
	});

	it('leaves a version renamed between a revert of both migrations and a new upgrade unflagged', async () => {
		const [renamedVersion, ...stillUntouched] = untouchedMcpVersions;
		await context.queryRunner.release();
		await undoLastSingleMigration();
		await undoLastSingleMigration();
		context = createTestMigrationContext(dataSource);
		await context.runQuery(
			`UPDATE ${table('workflow_history')} SET name = 'Renamed by Alice', ${column('updatedAt')} = :updatedAt WHERE ${column('versionId')} = :versionId`,
			{ updatedAt: WRITTEN_LATER_AT, versionId: renamedVersion },
		);
		await context.queryRunner.release();

		await runSingleMigration(ADD_COLUMN_MIGRATION_NAME);
		await runSingleMigration(MIGRATION_NAME);
		context = createTestMigrationContext(dataSource);

		expect(await flaggedVersionIds()).toEqual([...stillUntouched, largeMcpVersion].sort());
	});

	it('clears the flag on a version renamed between a stopped run and a new run', async () => {
		const flaggedBefore = await flaggedVersionIds();
		const [renamedVersion, ...stillFlagged] = flaggedBefore;
		await context.queryRunner.release();
		await undoLastSingleMigration();
		context = createTestMigrationContext(dataSource);
		await context.runQuery(
			`UPDATE ${table('workflow_history')} SET ${column('isMcpVersion')} = TRUE WHERE authors LIKE '% (via MCP)' AND ${column('updatedAt')} <= ${column('createdAt')}`,
		);
		await context.runQuery(
			`UPDATE ${table('workflow_history')} SET name = 'Renamed by Alice', ${column('updatedAt')} = :updatedAt WHERE ${column('versionId')} = :versionId`,
			{ updatedAt: WRITTEN_LATER_AT, versionId: renamedVersion },
		);
		await context.queryRunner.release();

		await runSingleMigration(MIGRATION_NAME);
		context = createTestMigrationContext(dataSource);

		expect(await flaggedVersionIds()).toEqual(stillFlagged);
	});
});
