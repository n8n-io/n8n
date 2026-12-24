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

const MIGRATION_NAME = 'RepairKnowledgeFileNames1797414509393';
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

	async function insertRow(table: string, row: Record<string, unknown>): Promise<void> {
		await withContext(async ({ escape, runQuery }) => {
			const columns = Object.keys(row);
			await runQuery(
				`INSERT INTO ${escape.tableName(table)} (${columns.map(escape.columnName).join(', ')}) VALUES (${columns.map((column) => `:${column}`).join(', ')})`,
				row,
			);
		});
	}

	async function seedOwners(): Promise<void> {
		const now = new Date();
		await insertRow('project', {
			id: PROJECT_ID,
			name: 'Test Project',
			type: 'team',
			customTelemetryTags: '[]',
			createdAt: now,
			updatedAt: now,
		});
		await insertRow('knowledge_collection', {
			id: COLLECTION_ID,
			name: 'Policies',
			slug: 'policies',
			kind: 'shared',
			projectId: PROJECT_ID,
			createdAt: now,
			updatedAt: now,
		});
		// Each agent has its own identity user.
		await insertRow('user', { id: IDENTITY_ID });
		await insertRow('agents', {
			id: AGENT_ID,
			name: 'Test Agent',
			projectId: PROJECT_ID,
			identityId: IDENTITY_ID,
			integrations: '[]',
			tools: '{}',
			skills: '{}',
		});
	}

	async function insertCollectionFile(name: string): Promise<string> {
		const id = generateNanoId();
		const now = new Date();
		await insertRow('knowledge_file', {
			id,
			knowledgeCollectionId: COLLECTION_ID,
			name,
			storedAt: 'db',
			storageKey: randomUUID(),
			mimeType: 'text/markdown',
			fileSizeBytes: 5,
			createdAt: now,
			updatedAt: now,
		});
		return id;
	}

	async function insertAgentFile(fileName: string): Promise<string> {
		const id = generateNanoId();
		const now = new Date();
		await insertRow('agent_files', {
			id,
			agentId: AGENT_ID,
			storedAt: 'db',
			storageKey: randomUUID(),
			fileName,
			mimeType: 'text/markdown',
			fileSizeBytes: 5,
			createdAt: now,
			updatedAt: now,
		});
		return id;
	}

	async function fileNames(table: string, nameColumn: string): Promise<Record<string, string>> {
		return await withContext(async ({ escape, runQuery }) => {
			const rows = await runQuery<Row[]>(
				`SELECT ${escape.columnName('id')} AS id, ${escape.columnName(nameColumn)} AS name FROM ${escape.tableName(table)}`,
			);
			return Object.fromEntries(rows.map((row) => [row.id, row.name]));
		});
	}

	const collectionFileNames = async () => await fileNames('knowledge_file', 'name');
	const agentFileNames = async () => await fileNames('agent_files', 'fileName');

	async function forgetMigrationRun(): Promise<void> {
		await withContext(async ({ escape, runQuery }) => {
			await runQuery(
				`DELETE FROM ${escape.tableName('migrations')} WHERE ${escape.columnName('name')} = :name`,
				{ name: MIGRATION_NAME },
			);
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
