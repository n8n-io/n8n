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

const MIGRATION = 'RequireProjectOnKnowledgeCollection1798026468000';

type Row = Record<string, string | number | boolean | null>;

describe('RequireProjectOnKnowledgeCollection migration', () => {
	let dataSource: DataSource;
	const projectId = randomUUID();
	const agentId = randomUUID();
	const sharedId = generateNanoId();
	const privateId = generateNanoId();
	const fileId = generateNanoId();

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

	const insertCollection = async ({ id = generateNanoId(), ...values }: Row) => {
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

	const select = async (table: string, columns: string[]) =>
		await withContext(async (ctx) => {
			const names = columns.map((name) => ctx.escape.columnName(name)).join(', ');
			return await ctx.runQuery<Row[]>(`SELECT ${names} FROM ${ctx.escape.tableName(table)}`);
		});

	const expectRows = async (table: string, rows: Row[]) => {
		const actual = await select(table, Object.keys(rows[0]));
		expect(actual).toHaveLength(rows.length);
		expect(actual).toEqual(expect.arrayContaining(rows));
	};

	/** The rows that the migration keeps in both directions. */
	const expectKeptRows = async (privateProjectId: string | null) => {
		await expectRows('knowledge_collection', [
			{ id: sharedId, projectId },
			{ id: privateId, projectId: privateProjectId },
		]);
		await expectRows(
			'shared_knowledge_collection',
			[sharedId, privateId].map((knowledgeCollectionId) => ({
				knowledgeCollectionId,
				projectId,
				role: 'knowledgeCollection:owner',
			})),
		);
		await expectRows('knowledge_file', [{ id: fileId, knowledgeCollectionId: privateId }]);
	};

	const insertAgent = async (id: string) => {
		const identityId = randomUUID();
		await insert('user', { id: identityId });
		await insert('agents', {
			id,
			identityId,
			name: 'Agent',
			projectId,
			integrations: '[]',
			tools: '{}',
			skills: '{}',
		});
	};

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
		await insertAgent(agentId);
		const otherAgentId = randomUUID();
		await insertAgent(otherAgentId);

		await insertCollection({ id: sharedId });
		// The old check permits a private collection only without a project.
		await insertCollection({ id: privateId, kind: 'agent', projectId: null, agentId });
		for (const knowledgeCollectionId of [sharedId, privateId]) {
			await insert('shared_knowledge_collection', {
				knowledgeCollectionId,
				projectId,
				role: 'knowledgeCollection:owner',
			});
		}
		await insert('knowledge_file', {
			id: fileId,
			knowledgeCollectionId: privateId,
			name: 'file.txt',
			storageKey: 'key',
			mimeType: 'text/plain',
			fileSizeBytes: 1,
		});

		// Without an owner row, `up` cannot find the project and deletes the collection.
		const withoutOwnerId = await insertCollection({
			kind: 'agent',
			projectId: null,
			agentId: otherAgentId,
		});
		await insert('shared_knowledge_collection', {
			knowledgeCollectionId: withoutOwnerId,
			projectId,
			role: 'knowledgeCollection:user',
		});
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	it('requires a project, keeps collections with an owner row on up and down, and applies again', async () => {
		await runSingleMigration(MIGRATION);

		await expectKeptRows(projectId);

		// An agent without a private collection, so the unique `agentId` does not refuse these rows.
		const freeAgentId = randomUUID();
		await insertAgent(freeAgentId);
		await expect(insertCollection({ projectId: null })).rejects.toThrow();
		await expect(insertCollection({ kind: 'agent', agentId: null })).rejects.toThrow();
		await expect(insertCollection({ kind: 'shared', agentId: freeAgentId })).rejects.toThrow();
		await expect(
			insertCollection({ kind: 'agent', agentId: freeAgentId, isGlobal: true }),
		).rejects.toThrow();

		await undoLastSingleMigration();

		await expectKeptRows(null);
		// The old check forbids a project on a private collection.
		await expect(insertCollection({ kind: 'agent', agentId: freeAgentId })).rejects.toThrow();

		await runSingleMigration(MIGRATION);

		await expectKeptRows(projectId);
		await expect(insertCollection({ projectId: null })).rejects.toThrow();
		await insertCollection({ kind: 'agent', agentId: freeAgentId });
	});
});
