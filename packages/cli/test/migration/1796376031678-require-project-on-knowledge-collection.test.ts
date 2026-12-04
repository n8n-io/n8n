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

const migration = 'RequireProjectOnKnowledgeCollection1796376031678';

type Row = Record<string, string | number | boolean | null>;

interface AgentRows {
	agentId: string;
	personalProjectId: string;
}

interface CollectionRows {
	collectionId: string;
	fileId: string;
	storeId: string;
}

const newSlug = () => `kc-${generateNanoId()}`;

const notNullError = /NOT NULL constraint failed|violates not-null constraint/;

describe('RequireProjectOnKnowledgeCollection migration', () => {
	let dataSource: DataSource;

	beforeAll(async () => {
		await Container.get(DbConnection).init();
		dataSource = Container.get(DataSource);
	});

	beforeEach(async () => {
		await withContext(async ({ queryRunner }) => await queryRunner.clearDatabase());
		await initDbUpToMigration(migration);
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	async function withContext<T>(run: (context: TestMigrationContext) => Promise<T>): Promise<T> {
		const context = createTestMigrationContext(dataSource);
		try {
			return await run(context);
		} finally {
			await context.queryRunner.release();
		}
	}

	const insertRow = async (context: TestMigrationContext, tableName: string, values: Row) => {
		const columns = Object.keys(values);
		await context.runQuery(
			`INSERT INTO ${context.escape.tableName(tableName)}
			 (${columns.map((name) => context.escape.columnName(name)).join(', ')})
			 VALUES (${columns.map((name) => `:${name}`).join(', ')})`,
			values,
		);
	};

	const countRows = async (
		context: TestMigrationContext,
		tableName: string,
		column: string,
		value: string,
	) => {
		const rows = await context.runQuery<Array<{ count: number | string }>>(
			`SELECT COUNT(*) AS ${context.escape.columnName('count')} FROM ${context.escape.tableName(tableName)}
			 WHERE ${context.escape.columnName(column)} = :value`,
			{ value },
		);
		return Number(rows[0].count);
	};

	const insertProject = async (
		context: TestMigrationContext,
		type: 'team' | 'personal',
		creatorId: string | null = null,
	) => {
		const id = randomUUID();
		await insertRow(context, 'project', { id, name: `${type} project`, type, creatorId });
		return id;
	};

	/** The service account gets a personal project, as `ServiceAccountService.create` makes one. */
	const insertAgent = async (
		context: TestMigrationContext,
		projectId: string,
		{ withPersonalProject = true } = {},
	): Promise<AgentRows> => {
		const agentId = randomUUID();
		const identityId = randomUUID();
		// Roles go in as parameters: the Postgres helper reads `:word` in a literal as one.
		await insertRow(context, 'user', { id: identityId, kind: 'service', roleSlug: 'global:agent' });
		await insertRow(context, 'agents', {
			id: agentId,
			name: 'Knowledge agent',
			projectId,
			identityId,
		});
		const personalProjectId = withPersonalProject
			? await insertProject(context, 'personal', identityId)
			: '';
		return { agentId, personalProjectId };
	};

	const insertCollection = async (context: TestMigrationContext, values: Row) => {
		const id = generateNanoId();
		await insertRow(context, 'knowledge_collection', {
			id,
			name: `Handbook ${id}`,
			slug: newSlug(),
			...values,
		});
		return id;
	};

	const insertSharedCollection = async (
		context: TestMigrationContext,
		projectId: string,
		values: Row = {},
	) => await insertCollection(context, { kind: 'shared', projectId, ...values });

	const insertPrivateCollection = async (
		context: TestMigrationContext,
		agentId: string,
		values: Row = {},
	) => await insertCollection(context, { kind: 'agent', agentId, ...values });

	/** One row in each dependent table. A private collection of the old shape has no owner row. */
	const insertDependentRows = async (
		context: TestMigrationContext,
		collectionId: string,
		projectId: string,
		agentId: string,
		{ withOwnerRow = true } = {},
	): Promise<CollectionRows> => {
		if (withOwnerRow) {
			await insertRow(context, 'shared_knowledge_collection', {
				knowledgeCollectionId: collectionId,
				projectId,
				role: 'knowledgeCollection:owner',
			});
		}
		const fileId = generateNanoId();
		await insertRow(context, 'knowledge_file', {
			id: fileId,
			knowledgeCollectionId: collectionId,
			name: 'leave-policy.pdf',
			storageKey: `knowledge/${fileId}`,
			mimeType: 'application/pdf',
			fileSizeBytes: 1024,
		});
		const storeId = generateNanoId();
		await insertRow(context, 'knowledge_vector_store', {
			id: storeId,
			knowledgeCollectionId: collectionId,
			name: 'policies',
			description: 'Search when the user asks about a policy',
			provider: 'pinecone',
			embeddingModel: 'openai/text-embedding-3-small',
			config: JSON.stringify({ indexName: 'policies' }),
		});
		await insertRow(context, 'agent_knowledge_dependency', {
			agentId,
			knowledgeCollectionId: collectionId,
		});
		return { collectionId, fileId, storeId };
	};

	const readRowCounts = async (context: TestMigrationContext, rows: CollectionRows) => ({
		collection: await countRows(context, 'knowledge_collection', 'id', rows.collectionId),
		share: await countRows(
			context,
			'shared_knowledge_collection',
			'knowledgeCollectionId',
			rows.collectionId,
		),
		file: await countRows(context, 'knowledge_file', 'id', rows.fileId),
		store: await countRows(context, 'knowledge_vector_store', 'id', rows.storeId),
		dependency: await countRows(
			context,
			'agent_knowledge_dependency',
			'knowledgeCollectionId',
			rows.collectionId,
		),
	});

	const allRows = { collection: 1, share: 1, file: 1, store: 1, dependency: 1 };
	const noRows = { collection: 0, share: 0, file: 0, store: 0, dependency: 0 };

	const expectCollectionRows = async (
		context: TestMigrationContext,
		rows: CollectionRows,
		count: 0 | 1,
	) => {
		expect(await readRowCounts(context, rows)).toEqual(count === 1 ? allRows : noRows);
	};

	const readColumn = async (
		context: TestMigrationContext,
		column: string,
		collectionId: string,
	) => {
		const [{ value }] = await context.runQuery<Array<{ value: string | null }>>(
			`SELECT ${context.escape.columnName(column)} AS ${context.escape.columnName('value')}
			 FROM ${context.escape.tableName('knowledge_collection')} WHERE ${context.escape.columnName('id')} = :id`,
			{ id: collectionId },
		);
		return value;
	};

	const readOwner = async (context: TestMigrationContext, collectionId: string) => {
		const projectId = await readColumn(context, 'projectId', collectionId);
		const ownerRows = await context.runQuery<Array<{ projectId: string }>>(
			`SELECT ${context.escape.columnName('projectId')} AS ${context.escape.columnName('projectId')}
			 FROM ${context.escape.tableName('shared_knowledge_collection')}
			 WHERE ${context.escape.columnName('knowledgeCollectionId')} = :id AND ${context.escape.columnName('role')} = :role`,
			{ id: collectionId, role: 'knowledgeCollection:owner' },
		);
		return { projectId, ownerRows };
	};

	const expectNoDanglingForeignKey = async (context: TestMigrationContext) => {
		if (context.isSqlite) {
			expect(await context.runQuery('PRAGMA foreign_key_check')).toEqual([]);
		}
	};

	const readProjectIdColumn = async ({ queryRunner, tablePrefix }: TestMigrationContext) => {
		const table = await queryRunner.getTable(`${tablePrefix}knowledge_collection`);
		return table?.findColumnByName('projectId');
	};

	/** A team project, an agent in it, and a shared collection of the project with its rows. */
	const insertGraph = async (context: TestMigrationContext) => {
		const teamProjectId = await insertProject(context, 'team');
		const agent = await insertAgent(context, teamProjectId);
		const sharedCollectionId = await insertSharedCollection(context, teamProjectId);
		const shared = await insertDependentRows(
			context,
			sharedCollectionId,
			teamProjectId,
			agent.agentId,
		);
		return { teamProjectId, agent, shared };
	};

	describe('up', () => {
		it('keeps a shared collection with its file, store, share and dependency rows', async () => {
			const { shared } = await withContext(insertGraph);

			await runSingleMigration(migration);

			await withContext(async (context) => {
				await expectCollectionRows(context, shared, 1);
				await expectNoDanglingForeignKey(context);
			});
		});

		it('gives a private collection without a project the personal project of its agent and an owner row', async () => {
			const { agent, privateRows } = await withContext(async (context) => {
				const graph = await insertGraph(context);
				const privateCollectionId = await insertPrivateCollection(context, graph.agent.agentId);
				const privateRows = await insertDependentRows(
					context,
					privateCollectionId,
					graph.agent.personalProjectId,
					graph.agent.agentId,
					{ withOwnerRow: false },
				);
				return { ...graph, privateRows };
			});

			await runSingleMigration(migration);

			await withContext(async (context) => {
				expect(await readOwner(context, privateRows.collectionId)).toEqual({
					projectId: agent.personalProjectId,
					ownerRows: [{ projectId: agent.personalProjectId }],
				});
				await expectCollectionRows(context, privateRows, 1);
				await expectNoDanglingForeignKey(context);
			});
		});

		it('keeps the one owner row of a private collection that has one', async () => {
			const { agent, privateRows } = await withContext(async (context) => {
				const graph = await insertGraph(context);
				const privateCollectionId = await insertPrivateCollection(context, graph.agent.agentId);
				const privateRows = await insertDependentRows(
					context,
					privateCollectionId,
					graph.agent.personalProjectId,
					graph.agent.agentId,
				);
				return { ...graph, privateRows };
			});

			await runSingleMigration(migration);

			await withContext(async (context) => {
				expect(await readOwner(context, privateRows.collectionId)).toEqual({
					projectId: agent.personalProjectId,
					ownerRows: [{ projectId: agent.personalProjectId }],
				});
			});
		});

		it('renames a private collection whose name is taken in the personal project of its agent', async () => {
			const { agent, privateCollectionId, sharedInPersonalProjectId } = await withContext(
				async (context) => {
					const { agent } = await insertGraph(context);
					const sharedInPersonalProjectId = await insertSharedCollection(
						context,
						agent.personalProjectId,
						{ name: 'Handbook' },
					);
					const privateCollectionId = await insertPrivateCollection(context, agent.agentId, {
						name: 'Handbook',
					});
					return { agent, privateCollectionId, sharedInPersonalProjectId };
				},
			);

			await runSingleMigration(migration);

			await withContext(async (context) => {
				expect(await readColumn(context, 'name', privateCollectionId)).toBe(
					`agent-${agent.agentId}`,
				);
				expect(await readColumn(context, 'name', sharedInPersonalProjectId)).toBe('Handbook');
				expect(await readOwner(context, privateCollectionId)).toEqual({
					projectId: agent.personalProjectId,
					ownerRows: [{ projectId: agent.personalProjectId }],
				});
			});
		});

		it('deletes a private collection whose name is taken under both names', async () => {
			const { privateCollectionId } = await withContext(async (context) => {
				const { agent } = await insertGraph(context);
				await insertSharedCollection(context, agent.personalProjectId, { name: 'Handbook' });
				await insertSharedCollection(context, agent.personalProjectId, {
					name: `agent-${agent.agentId}`,
				});
				const privateCollectionId = await insertPrivateCollection(context, agent.agentId, {
					name: 'Handbook',
				});
				return { privateCollectionId };
			});

			await runSingleMigration(migration);

			await withContext(async (context) => {
				expect(await countRows(context, 'knowledge_collection', 'id', privateCollectionId)).toBe(0);
				await expectNoDanglingForeignKey(context);
			});
		});

		it('deletes a private collection whose agent has no personal project, with its rows', async () => {
			const { orphanAgent, shared, privateRows } = await withContext(async (context) => {
				const graph = await insertGraph(context);
				const orphanAgent = await insertAgent(context, graph.teamProjectId, {
					withPersonalProject: false,
				});
				const privateCollectionId = await insertPrivateCollection(context, orphanAgent.agentId);
				const privateRows = await insertDependentRows(
					context,
					privateCollectionId,
					graph.teamProjectId,
					orphanAgent.agentId,
					{ withOwnerRow: false },
				);
				return { ...graph, orphanAgent, privateRows };
			});

			await runSingleMigration(migration);

			await withContext(async (context) => {
				await expectCollectionRows(context, privateRows, 0);
				await expectCollectionRows(context, shared, 1);
				expect(await countRows(context, 'agents', 'id', orphanAgent.agentId)).toBe(1);
				await expectNoDanglingForeignKey(context);
			});
		});

		it('makes projectId NOT NULL and keeps its comment current', async () => {
			await runSingleMigration(migration);

			await withContext(async (context) => {
				const column = await readProjectIdColumn(context);
				expect(column?.isNullable).toBe(false);
				if (context.isPostgres) {
					expect(column?.comment).toBe(
						'Home project of a shared collection. For a private collection, the personal project of the service account of its agent',
					);
				}
			});
		});

		describe('with the new schema', () => {
			beforeEach(async () => {
				await runSingleMigration(migration);
			});

			it('accepts a private collection in the personal project of the service account of its agent', async () => {
				await withContext(async (context) => {
					const { agent } = await insertGraph(context);

					const collectionId = await insertPrivateCollection(context, agent.agentId, {
						projectId: agent.personalProjectId,
					});
					const rows = await insertDependentRows(
						context,
						collectionId,
						agent.personalProjectId,
						agent.agentId,
					);

					await expectCollectionRows(context, rows, 1);
				});
			});

			it('rejects a collection without a project', async () => {
				await withContext(async (context) => {
					const { agent } = await insertGraph(context);

					await expect(insertCollection(context, { kind: 'shared' })).rejects.toThrow(notNullError);
					await expect(insertPrivateCollection(context, agent.agentId)).rejects.toThrow(
						notNullError,
					);
				});
			});

			// Each case breaks one part of CHK_knowledge_collection_owner. The project and
			// the agent exist, so no foreign key rejects the row first.
			it.each<[string, (owners: { projectId: string; agentId: string }) => Row]>([
				[
					'a shared collection that an agent owns',
					({ projectId, agentId }) => ({ kind: 'shared', projectId, agentId }),
				],
				['an agent collection without an agent', ({ projectId }) => ({ kind: 'agent', projectId })],
				[
					'a global private collection',
					({ projectId, agentId }) => ({ kind: 'agent', projectId, agentId, isGlobal: true }),
				],
			])('rejects %s', async (_, collectionColumns) => {
				await withContext(async (context) => {
					const { agent } = await insertGraph(context);

					await expect(
						insertCollection(
							context,
							collectionColumns({ projectId: agent.personalProjectId, agentId: agent.agentId }),
						),
					).rejects.toThrow(`CHK_${context.tablePrefix}knowledge_collection_owner`);
				});
			});

			it('accepts a global shared collection', async () => {
				await withContext(async (context) => {
					const { teamProjectId } = await insertGraph(context);

					const id = await insertSharedCollection(context, teamProjectId, { isGlobal: true });

					expect(await countRows(context, 'knowledge_collection', 'id', id)).toBe(1);
				});
			});

			it('keeps one private collection for each agent and the slug unique', async () => {
				await withContext(async (context) => {
					const { agent } = await insertGraph(context);
					const slug = newSlug();
					await insertPrivateCollection(context, agent.agentId, {
						projectId: agent.personalProjectId,
						slug,
					});

					await expect(
						insertPrivateCollection(context, agent.agentId, { projectId: agent.personalProjectId }),
					).rejects.toThrow();
					await expect(
						insertSharedCollection(context, agent.personalProjectId, { slug }),
					).rejects.toThrow();
				});
			});

			it('deletes a private collection with its agent and with its project', async () => {
				await withContext(async (context) => {
					const { agent, teamProjectId } = await insertGraph(context);
					const otherAgent = await insertAgent(context, teamProjectId);
					const withAgent = await insertPrivateCollection(context, agent.agentId, {
						projectId: agent.personalProjectId,
					});
					const withProject = await insertPrivateCollection(context, otherAgent.agentId, {
						projectId: otherAgent.personalProjectId,
					});

					await context.runQuery(
						`DELETE FROM ${context.escape.tableName('agents')} WHERE ${context.escape.columnName('id')} = :id`,
						{ id: agent.agentId },
					);
					await context.runQuery(
						`DELETE FROM ${context.escape.tableName('project')} WHERE ${context.escape.columnName('id')} = :id`,
						{ id: otherAgent.personalProjectId },
					);

					expect(await countRows(context, 'knowledge_collection', 'id', withAgent)).toBe(0);
					expect(await countRows(context, 'knowledge_collection', 'id', withProject)).toBe(0);
				});
			});
		});
	});

	describe('down', () => {
		const insertPrivateCollectionWithRows = async (context: TestMigrationContext) => {
			const { agent } = await insertGraph(context);
			const collectionId = await insertPrivateCollection(context, agent.agentId, {
				projectId: agent.personalProjectId,
			});
			const rows = await insertDependentRows(
				context,
				collectionId,
				agent.personalProjectId,
				agent.agentId,
			);
			return { agent, rows };
		};

		it('returns a private collection to the shape before the migration and restores the old owner rule', async () => {
			const { shared } = await withContext(insertGraph);
			await runSingleMigration(migration);
			const { rows: privateRows } = await withContext(insertPrivateCollectionWithRows);

			await undoLastSingleMigration();

			await withContext(async (context) => {
				expect(await readOwner(context, privateRows.collectionId)).toEqual({
					projectId: null,
					ownerRows: [],
				});
				expect(await readRowCounts(context, privateRows)).toEqual({ ...allRows, share: 0 });
				await expectCollectionRows(context, shared, 1);
				await expectNoDanglingForeignKey(context);

				const column = await readProjectIdColumn(context);
				expect(column?.isNullable).toBe(true);
				if (context.isPostgres) {
					expect(column?.comment).toBe(
						'Home project of a shared collection. NULL for an agent collection',
					);
				}

				const { agent } = await insertGraph(context);
				await expect(
					insertPrivateCollection(context, agent.agentId, { projectId: agent.personalProjectId }),
				).rejects.toThrow(`CHK_${context.tablePrefix}knowledge_collection_owner`);
				await expect(insertPrivateCollection(context, agent.agentId)).resolves.not.toThrow();
			});
		});

		it('gives a private collection its project and owner row back when up runs again', async () => {
			const { shared } = await withContext(insertGraph);
			await runSingleMigration(migration);
			const { agent, rows: privateRows } = await withContext(insertPrivateCollectionWithRows);
			await undoLastSingleMigration();

			await runSingleMigration(migration);

			await withContext(async (context) => {
				expect(await readOwner(context, privateRows.collectionId)).toEqual({
					projectId: agent.personalProjectId,
					ownerRows: [{ projectId: agent.personalProjectId }],
				});
				await expectCollectionRows(context, privateRows, 1);
				await expectCollectionRows(context, shared, 1);
				expect((await readProjectIdColumn(context))?.isNullable).toBe(false);
				await expectNoDanglingForeignKey(context);
			});
		});
	});
});
