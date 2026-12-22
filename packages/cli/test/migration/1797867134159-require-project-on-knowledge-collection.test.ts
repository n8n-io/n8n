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
import { generateNanoId } from '@n8n/utils/generate-nano-id';
import { randomUUID } from 'node:crypto';

const MIGRATION = 'RequireProjectOnKnowledgeCollection1797867134159';

type Row = Record<string, string | boolean | null>;

describe('RequireProjectOnKnowledgeCollection migration', () => {
	let dataSource: DataSource;
	const projectId = randomUUID();
	const agentId = randomUUID();
	const sharedId = generateNanoId();

	const withContext = async <T>(run: (ctx: TestMigrationContext) => Promise<T>) => {
		const ctx = createTestMigrationContext(dataSource);
		try {
			return await run(ctx);
		} finally {
			await ctx.queryRunner.release();
		}
	};

	const insert = async (table: string, values: Row) =>
		await withContext(async (ctx) => {
			const columns = Object.keys(values);
			await ctx.runQuery(
				`INSERT INTO ${ctx.escape.tableName(table)} (${columns.map((name) => ctx.escape.columnName(name)).join(', ')}) VALUES (${columns.map((name) => `:${name}`).join(', ')})`,
				values,
			);
		});

	const insertCollection = async (values: Row) => {
		const id = generateNanoId();
		await insert('knowledge_collection', {
			id,
			name: `Collection ${id}`,
			slug: `kc-${id}`,
			kind: 'shared',
			projectId,
			agentId: null,
			isGlobal: false,
			...values,
		});
		return id;
	};

	const collectionIds = async () =>
		await withContext(async (ctx) => {
			const rows = await ctx.runQuery<Array<{ id: string }>>(
				`SELECT ${ctx.escape.columnName('id')} FROM ${ctx.escape.tableName('knowledge_collection')}`,
			);
			return rows.map(({ id }) => id).sort();
		});

	beforeAll(async () => {
		await Container.get(DbConnection).init();
		dataSource = Container.get(DataSource);
		await withContext(async (ctx) => await ctx.queryRunner.clearDatabase());
		await initDbUpToMigration(MIGRATION);

		const now = new Date().toISOString();
		await insert('project', {
			id: projectId,
			name: 'Project',
			type: 'team',
			createdAt: now,
			updatedAt: now,
		});
		const identityId = randomUUID();
		await insert('user', { id: identityId });
		await insert('agents', {
			id: agentId,
			identityId,
			name: 'Agent',
			projectId,
			integrations: '[]',
			tools: '{}',
			skills: '{}',
		});
		await insert('knowledge_collection', {
			id: sharedId,
			name: 'Shared',
			slug: `kc-${sharedId}`,
			kind: 'shared',
			projectId,
			isGlobal: false,
		});
		// The old check permits a private collection without a project.
		const withoutProjectId = generateNanoId();
		await insert('knowledge_collection', {
			id: withoutProjectId,
			name: 'Private',
			slug: `kc-${withoutProjectId}`,
			kind: 'agent',
			projectId: null,
			agentId,
			isGlobal: false,
		});
		await insert('shared_knowledge_collection', {
			knowledgeCollectionId: withoutProjectId,
			projectId,
			role: 'knowledgeCollection:owner',
		});
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	const shareRowCount = async () =>
		await withContext(async (ctx) => {
			const rows = await ctx.runQuery<unknown[]>(
				`SELECT 1 FROM ${ctx.escape.tableName('shared_knowledge_collection')}`,
			);
			return rows.length;
		});

	it('deletes collections without a project, requires a project, deletes private collections on down, and applies again', async () => {
		await runSingleMigration(MIGRATION);

		expect(await collectionIds()).toEqual([sharedId]);
		expect(await shareRowCount()).toBe(0);

		// Before the valid private collection: its unique `agentId` would also refuse these rows.
		await expect(insertCollection({ projectId: null })).rejects.toThrow();
		await expect(insertCollection({ kind: 'agent', agentId: null, projectId })).rejects.toThrow();
		await expect(insertCollection({ kind: 'shared', agentId })).rejects.toThrow();
		await expect(insertCollection({ kind: 'agent', agentId, isGlobal: true })).rejects.toThrow();

		const privateId = await insertCollection({ kind: 'agent', agentId });
		expect(await collectionIds()).toEqual([sharedId, privateId].sort());

		await insert('shared_knowledge_collection', {
			knowledgeCollectionId: privateId,
			projectId,
			role: 'knowledgeCollection:owner',
		});

		await undoLastSingleMigration();

		expect(await collectionIds()).toEqual([sharedId]);
		expect(await shareRowCount()).toBe(0);
		// The old check forbids a project on a private collection.
		await expect(insertCollection({ kind: 'agent', agentId })).rejects.toThrow();

		await runSingleMigration(MIGRATION);

		await insertCollection({ kind: 'agent', agentId });
		await expect(insertCollection({ projectId: null })).rejects.toThrow();
	});
});
