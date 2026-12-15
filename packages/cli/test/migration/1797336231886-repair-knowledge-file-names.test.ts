import {
	createTestMigrationContext,
	initDbUpToMigration,
	runSingleMigration,
	type TestMigrationContext,
} from '@n8n/backend-test-utils';
import { DbConnection } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { generateNanoId } from '@n8n/utils/generate-nano-id';
import { randomUUID } from 'node:crypto';

const MIGRATION_NAME = 'RepairKnowledgeFileNames1797336231886';
const PROJECT_ID = generateNanoId();
const COLLECTION_ID = generateNanoId();
const AGENT_ID = generateNanoId();
const IDENTITY_ID = randomUUID();

type Row = { id: string; name: string };

/** The name as the upload stored it before the fix. */
const garble = (name: string) => Buffer.from(name, 'utf8').toString('latin1');

describe('RepairKnowledgeFileNames migration', () => {
	let dataSource: DataSource;

	async function withContext<T>(run: (context: TestMigrationContext) => Promise<T>): Promise<T> {
		const context = createTestMigrationContext(dataSource);
		try {
			return await run(context);
		} finally {
			await context.queryRunner.release();
		}
	}

	async function seedOwners(): Promise<void> {
		await withContext(async ({ escape, runQuery }) => {
			const now = new Date();
			await runQuery(
				`INSERT INTO ${escape.tableName('project')} ("id", "name", "type", "customTelemetryTags", "createdAt", "updatedAt") VALUES (:id, :name, :type, :tags, :now, :now)`,
				{ id: PROJECT_ID, name: 'Test Project', type: 'team', tags: '[]', now },
			);
			await runQuery(
				`INSERT INTO ${escape.tableName('knowledge_collection')} ("id", "name", "slug", "kind", "projectId", "createdAt", "updatedAt") VALUES (:id, :name, :slug, :kind, :projectId, :now, :now)`,
				{
					id: COLLECTION_ID,
					name: 'Policies',
					slug: 'policies',
					kind: 'shared',
					projectId: PROJECT_ID,
					now,
				},
			);
			// Each agent has its own identity user.
			await runQuery(`INSERT INTO ${escape.tableName('user')} ("id") VALUES (:id)`, {
				id: IDENTITY_ID,
			});
			await runQuery(
				`INSERT INTO ${escape.tableName('agents')} ("id", "name", "projectId", "identityId", "integrations", "tools", "skills") VALUES (:id, 'Test Agent', :projectId, :identityId, '[]', '{}', '{}')`,
				{ id: AGENT_ID, projectId: PROJECT_ID, identityId: IDENTITY_ID },
			);
		});
	}

	async function insertCollectionFile(name: string): Promise<string> {
		const id = generateNanoId();
		await withContext(async ({ escape, runQuery }) => {
			const now = new Date();
			await runQuery(
				`INSERT INTO ${escape.tableName('knowledge_file')} ("id", "knowledgeCollectionId", "name", "storedAt", "storageKey", "mimeType", "fileSizeBytes", "createdAt", "updatedAt") VALUES (:id, :collectionId, :name, 'db', :storageKey, 'text/markdown', 5, :now, :now)`,
				{ id, collectionId: COLLECTION_ID, name, storageKey: randomUUID(), now },
			);
		});
		return id;
	}

	async function insertAgentFile(fileName: string): Promise<string> {
		const id = generateNanoId();
		await withContext(async ({ escape, runQuery }) => {
			const now = new Date();
			await runQuery(
				`INSERT INTO ${escape.tableName('agent_files')} ("id", "agentId", "storedAt", "storageKey", "fileName", "mimeType", "fileSizeBytes", "createdAt", "updatedAt") VALUES (:id, :agentId, 'db', :storageKey, :fileName, 'text/markdown', 5, :now, :now)`,
				{ id, agentId: AGENT_ID, fileName, storageKey: randomUUID(), now },
			);
		});
		return id;
	}

	async function collectionFileNames(): Promise<Record<string, string>> {
		return await withContext(async ({ escape, runQuery }) => {
			const rows = await runQuery<Row[]>(
				`SELECT "id" AS id, "name" AS name FROM ${escape.tableName('knowledge_file')}`,
			);
			return Object.fromEntries(rows.map((row) => [row.id, row.name]));
		});
	}

	async function agentFileNames(): Promise<Record<string, string>> {
		return await withContext(async ({ escape, runQuery }) => {
			const rows = await runQuery<Row[]>(
				`SELECT "id" AS id, "fileName" AS name FROM ${escape.tableName('agent_files')}`,
			);
			return Object.fromEntries(rows.map((row) => [row.id, row.name]));
		});
	}

	async function forgetMigrationRun(): Promise<void> {
		await withContext(async ({ escape, runQuery }) => {
			await runQuery(`DELETE FROM ${escape.tableName('migrations')} WHERE "name" = :name`, {
				name: MIGRATION_NAME,
			});
		});
	}

	beforeAll(async () => {
		await Container.get(DbConnection).init();
		dataSource = Container.get(DataSource);
	});

	beforeEach(async () => {
		await withContext(async ({ queryRunner }) => await queryRunner.clearDatabase());
		await initDbUpToMigration(MIGRATION_NAME);
		await seedOwners();
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	it('repairs garbled names and keeps names that were stored correctly', async () => {
		const swedishFileId = await insertCollectionFile(garble('Återbetalningspolicy.md'));
		const chineseFileId = await insertCollectionFile(garble('退款政策.md'));
		const asciiFileId = await insertCollectionFile('refund-policy.md');
		const latin1FileId = await insertCollectionFile('café.md');
		const swedishAgentFileId = await insertAgentFile(garble('Återbetalningspolicy.md'));
		const asciiAgentFileId = await insertAgentFile('refund-policy.md');

		await runSingleMigration(MIGRATION_NAME);

		expect(await collectionFileNames()).toEqual({
			[swedishFileId]: 'Återbetalningspolicy.md',
			[chineseFileId]: '退款政策.md',
			[asciiFileId]: 'refund-policy.md',
			[latin1FileId]: 'café.md',
		});
		expect(await agentFileNames()).toEqual({
			[swedishAgentFileId]: 'Återbetalningspolicy.md',
			[asciiAgentFileId]: 'refund-policy.md',
		});
	});

	it('keeps a garbled name when its owner already has the repaired name', async () => {
		const garbledFileId = await insertCollectionFile(garble('Återbetalningspolicy.md'));
		const correctFileId = await insertCollectionFile('Återbetalningspolicy.md');
		const garbledAgentFileId = await insertAgentFile(garble('退款政策.md'));
		const correctAgentFileId = await insertAgentFile('退款政策.md');

		await runSingleMigration(MIGRATION_NAME);

		expect(await collectionFileNames()).toEqual({
			[garbledFileId]: garble('Återbetalningspolicy.md'),
			[correctFileId]: 'Återbetalningspolicy.md',
		});
		expect(await agentFileNames()).toEqual({
			[garbledAgentFileId]: garble('退款政策.md'),
			[correctAgentFileId]: '退款政策.md',
		});
	});

	it('changes nothing when it runs a second time', async () => {
		await insertCollectionFile(garble('Återbetalningspolicy.md'));
		await insertCollectionFile(garble('退款政策.md'));
		await insertAgentFile(garble('Återbetalningspolicy.md'));

		await runSingleMigration(MIGRATION_NAME);
		const collectionNamesAfterFirstRun = await collectionFileNames();
		const agentNamesAfterFirstRun = await agentFileNames();

		await forgetMigrationRun();
		await runSingleMigration(MIGRATION_NAME);

		expect(await collectionFileNames()).toEqual(collectionNamesAfterFirstRun);
		expect(await agentFileNames()).toEqual(agentNamesAfterFirstRun);
	});
});
