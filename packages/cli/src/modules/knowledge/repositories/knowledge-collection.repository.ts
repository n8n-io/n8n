import {
	BaseRepository,
	isForeignKeyConstraintError,
	Project,
	TransactionRunner,
	type OperationContext,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { NotFoundError, UnexpectedError } from '@n8n/errors';
import { DataSource, In, Not, type EntityManager } from '@n8n/typeorm';
import { generateNanoId } from '@n8n/utils/generate-nano-id';

import {
	AgentKnowledgeDependency,
	KnowledgeCollection,
	KnowledgeFile,
	SharedKnowledgeCollection,
} from '../entities';

/** A shared collection with its home project and its totals. */
export interface KnowledgeCollectionSummary {
	collection: KnowledgeCollection;
	homeProject: Pick<Project, 'id' | 'name' | 'type'>;
	fileCount: number;
	totalFileSizeBytes: number;
}

/** Optional changes to a shared collection when it moves to another project. */
interface SharedCollectionTransferChanges {
	/** A new name for the collection. */
	name?: string;
	/** The "last updated" time to save. If it is not set, the current time is used. */
	updatedAt?: Date;
}

const AGENT_ID_BATCH_SIZE = 500;

class KnowledgeCollectionTable extends BaseRepository<KnowledgeCollection> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(KnowledgeCollection, dataSource.manager, transactionRunner);
	}
}

@Service()
export class KnowledgeCollectionRepository {
	private readonly table: KnowledgeCollectionTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new KnowledgeCollectionTable(dataSource, transactionRunner);
	}

	async existsByProjectIdAndName(
		projectId: string,
		name: string,
		ctx: OperationContext,
	): Promise<boolean> {
		return await this.table.managerFor(ctx).existsBy(KnowledgeCollection, { projectId, name });
	}

	/** A private collection is never returned, so the project routes do not show it. */
	async findSharedByIdAndProjectId(
		id: string,
		projectId: string,
		ctx: OperationContext,
	): Promise<KnowledgeCollection | null> {
		return await this.table
			.managerFor(ctx)
			.findOneBy(KnowledgeCollection, { id, projectId, kind: 'shared' });
	}

	/** The private collection of the agent, or null when the agent has none yet. */
	async findPrivateByAgentId(
		agentId: string,
		ctx: OperationContext,
	): Promise<KnowledgeCollection | null> {
		return await this.table.managerFor(ctx).findOneBy(KnowledgeCollection, {
			agentId,
			kind: 'agent',
		});
	}

	/** The id of the private collection of each agent that has one. */
	async findPrivateIdsByAgentIds(
		agentIds: string[],
		ctx: OperationContext,
	): Promise<Map<string, string>> {
		if (agentIds.length === 0) {
			return new Map();
		}

		const collections = await this.table.managerFor(ctx).find(KnowledgeCollection, {
			select: ['id', 'agentId'],
			where: { agentId: In(agentIds), kind: 'agent' },
		});
		const privateIds = new Map<string, string>();
		for (const { id, agentId } of collections) {
			if (agentId) {
				privateIds.set(agentId, id);
			}
		}
		return privateIds;
	}

	/** The ids of the agents that use the collection. */
	async findAgentIds(collectionId: string, ctx: OperationContext): Promise<string[]> {
		const dependencies = await this.table.managerFor(ctx).find(AgentKnowledgeDependency, {
			select: ['agentId'],
			where: { knowledgeCollectionId: collectionId },
		});

		return dependencies.map(({ agentId }) => agentId);
	}

	/** The ids of the agents that use any collection. */
	async findAgentIdsWithCollections(ctx: OperationContext): Promise<string[]> {
		const dependencies = await this.table.managerFor(ctx).find(AgentKnowledgeDependency, {
			select: ['agentId'],
		});

		return [...new Set(dependencies.map(({ agentId }) => agentId))];
	}

	/** The ids of the collections that the agent uses. */
	async findAgentCollectionIds(agentId: string, ctx: OperationContext): Promise<string[]> {
		const dependencies = await this.table.managerFor(ctx).find(AgentKnowledgeDependency, {
			select: ['knowledgeCollectionId'],
			where: { agentId },
		});

		return dependencies.map(({ knowledgeCollectionId }) => knowledgeCollectionId);
	}

	/** Whether the project owns at least one shared collection. */
	async existsSharedByProjectId(projectId: string, ctx: OperationContext): Promise<boolean> {
		return await this.table.managerFor(ctx).existsBy(KnowledgeCollection, {
			projectId,
			kind: 'shared',
		});
	}

	/** The number of shared collections that the project owns. */
	async countSharedByProjectId(projectId: string, ctx: OperationContext): Promise<number> {
		return await this.table.managerFor(ctx).countBy(KnowledgeCollection, {
			projectId,
			kind: 'shared',
		});
	}

	/** The shared collections that the project owns. */
	async findSharedByProjectId(
		projectId: string,
		ctx: OperationContext,
	): Promise<KnowledgeCollection[]> {
		return await this.table.managerFor(ctx).findBy(KnowledgeCollection, {
			projectId,
			kind: 'shared',
		});
	}

	/** Returns up to `limit` shared collections, sorted by id, after `afterId`. */
	async findSharedSnapshotPage(
		afterId: string | null,
		limit: number,
		ctx: OperationContext,
	): Promise<{ id: string; projectId: string }[]> {
		const query = this.table
			.managerFor(ctx)
			.createQueryBuilder(KnowledgeCollection, 'collection')
			.select(['collection.id', 'collection.projectId'])
			.where('collection.kind = :kind', { kind: 'shared' })
			.orderBy('collection.id', 'ASC')
			.limit(limit);

		if (afterId) {
			query.andWhere('collection.id > :afterId', { afterId });
		}

		const collections = await query.getMany();

		return collections.map(({ id, projectId }) => ({ id, projectId }));
	}

	/** The ids of the collections that each agent uses. An agent without collections is not in the map. */
	async findCollectionIdsByAgentIds(
		agentIds: string[],
		ctx: OperationContext,
	): Promise<Map<string, string[]>> {
		const collectionIdsByAgentId = new Map<string, string[]>();
		if (agentIds.length === 0) {
			return collectionIdsByAgentId;
		}

		const rows = await this.table
			.managerFor(ctx)
			.createQueryBuilder(AgentKnowledgeDependency, 'dependency')
			.select('dependency.agentId', 'agentId')
			.addSelect('dependency.knowledgeCollectionId', 'collectionId')
			.where('dependency.agentId IN (:...agentIds)', { agentIds })
			.getRawMany<{ agentId: string; collectionId: string }>();

		for (const { agentId, collectionId } of rows) {
			const collectionIds = collectionIdsByAgentId.get(agentId) ?? [];
			collectionIds.push(collectionId);
			collectionIdsByAgentId.set(agentId, collectionIds);
		}

		return collectionIdsByAgentId;
	}

	/** Returns whether the call added the link. `affected` counts an ignored duplicate as 0 on Postgres and SQLite. */
	async addAgent(collectionId: string, agentId: string, ctx: OperationContext): Promise<boolean> {
		try {
			return await this.table.runInTransaction(ctx, async (manager) => {
				const { queryRunner } = manager;
				// Always set inside a transaction. The check only narrows the type.
				if (queryRunner === undefined) throw new UnexpectedError('No query runner in transaction');

				const [sql, parameters] = manager
					.createQueryBuilder()
					.insert()
					.into(AgentKnowledgeDependency)
					.values({ agentId, knowledgeCollectionId: collectionId })
					.orIgnore()
					.getQueryAndParameters();
				const result = await queryRunner.query(sql, parameters, true);
				return (result.affected ?? 0) > 0;
			});
		} catch (error) {
			// The agent or the collection was deleted after the caller's checks.
			if (isForeignKeyConstraintError(error)) {
				throw new NotFoundError('Agent or knowledge collection not found');
			}
			throw error;
		}
	}

	/** Returns whether the call removed the link. */
	async removeAgent(
		collectionId: string,
		agentId: string,
		ctx: OperationContext,
	): Promise<boolean> {
		const result = await this.table
			.managerFor(ctx)
			.delete(AgentKnowledgeDependency, { agentId, knowledgeCollectionId: collectionId });
		return (result.affected ?? 0) > 0;
	}

	async hasAny(): Promise<boolean> {
		return await this.table.managerFor({}).exists(KnowledgeCollection);
	}

	async existsBySlug(slug: string, ctx: OperationContext): Promise<boolean> {
		return await this.table.managerFor(ctx).existsBy(KnowledgeCollection, { slug });
	}

	/** Phase 1 rule: the agent has the collection and its project owns it. The link alone gives no access. */
	async findSearchableByAgent(
		agentId: string,
		projectId: string,
		ctx: OperationContext,
	): Promise<KnowledgeCollection[]> {
		return await this.searchableByAgentQuery(agentId, projectId, ctx)
			.orderBy('collection.name', 'ASC')
			.addOrderBy('collection.id', 'ASC')
			.getMany();
	}

	/** Same rule as `findSearchableByAgent`. */
	async hasSearchableByAgent(
		agentId: string,
		projectId: string,
		ctx: OperationContext,
	): Promise<boolean> {
		return await this.searchableByAgentQuery(agentId, projectId, ctx).getExists();
	}

	/** Same rule as `findSearchableByAgent`, as a count. */
	async countSearchableByAgent(
		agentId: string,
		projectId: string,
		ctx: OperationContext,
	): Promise<number> {
		return await this.searchableByAgentQuery(agentId, projectId, ctx).getCount();
	}

	/** Same rule as `findSearchableByAgent`, with at least one file. */
	async hasSearchableFileByAgent(
		agentId: string,
		projectId: string,
		ctx: OperationContext,
	): Promise<boolean> {
		return await this.searchableByAgentQuery(agentId, projectId, ctx)
			.innerJoin(KnowledgeFile, 'file', 'file.knowledgeCollectionId = collection.id')
			.getExists();
	}

	private searchableByAgentQuery(agentId: string, projectId: string, ctx: OperationContext) {
		return this.table
			.managerFor(ctx)
			.createQueryBuilder(KnowledgeCollection, 'collection')
			.innerJoin(
				AgentKnowledgeDependency,
				'dependency',
				'dependency.knowledgeCollectionId = collection.id AND dependency.agentId = :agentId',
				{ agentId },
			)
			.where('collection.kind = :kind', { kind: 'shared' })
			.andWhere('collection.projectId = :projectId', { projectId });
	}

	/**
	 * Inserts a shared collection and the owner row of its home project, in one
	 * transaction: a shared collection has exactly one owner row.
	 */
	async insertShared(
		collection: Pick<KnowledgeCollection, 'name' | 'description' | 'slug' | 'createdById'> & {
			projectId: string;
		},
		ctx: OperationContext,
	): Promise<KnowledgeCollection> {
		return await this.table.runInTransaction(ctx, async (manager) => {
			const saved = await manager.save(
				KnowledgeCollection,
				manager.create(KnowledgeCollection, { ...collection, kind: 'shared' }),
			);

			await manager.insert(SharedKnowledgeCollection, {
				knowledgeCollectionId: saved.id,
				projectId: collection.projectId,
				role: 'knowledgeCollection:owner',
			});

			return saved;
		});
	}

	/**
	 * Inserts the private collection of an agent and the owner row of its home
	 * project, in one transaction. When a unique index refuses the collection,
	 * nothing is inserted and no error occurs: the agent already has a private
	 * collection, or another collection has the slug or the name. Read the
	 * collection after the call to know which.
	 */
	async insertPrivateOrIgnore(
		collection: Pick<KnowledgeCollection, 'name' | 'slug' | 'createdById'> & {
			projectId: string;
			agentId: string;
		},
		ctx: OperationContext,
	): Promise<void> {
		await this.table.runInTransaction(ctx, async (manager) => {
			const { queryRunner } = manager;
			// Always set inside a transaction. The check only narrows the type.
			if (queryRunner === undefined) throw new UnexpectedError('No query runner in transaction');

			const id = generateNanoId();
			const [sql, parameters] = manager
				.createQueryBuilder()
				.insert()
				.into(KnowledgeCollection)
				.values({ ...collection, id, kind: 'agent', isGlobal: false })
				.orIgnore()
				.getQueryAndParameters();
			const result = await queryRunner.query(sql, parameters, true);
			if ((result.affected ?? 0) === 0) {
				return;
			}

			await manager.insert(SharedKnowledgeCollection, {
				knowledgeCollectionId: id,
				projectId: collection.projectId,
				role: 'knowledgeCollection:owner',
			});
		});
	}

	async findSharedSummaryById(
		id: string,
		ctx: OperationContext,
	): Promise<KnowledgeCollectionSummary | null> {
		const manager = this.table.managerFor(ctx);
		const collection = await manager.findOneBy(KnowledgeCollection, { id, kind: 'shared' });

		if (!collection) {
			return null;
		}

		const [summary] = await this.summarize([collection], ctx);
		return summary ?? null;
	}

	/**
	 * Returns the kind=shared collections that the projects can use, newest first.
	 * It reads through the share rows, so a collection shared with a project
	 * shows up for it too, once.
	 */
	async findSharedSummaries(
		projectIds: string[] | 'all',
		ctx: OperationContext,
	): Promise<KnowledgeCollectionSummary[]> {
		if (projectIds !== 'all' && projectIds.length === 0) {
			return [];
		}

		const manager = this.table.managerFor(ctx);
		const query = manager
			.createQueryBuilder(KnowledgeCollection, 'collection')
			.innerJoin(SharedKnowledgeCollection, 'share', 'share.knowledgeCollectionId = collection.id')
			.where('collection.kind = :kind', { kind: 'shared' })
			.orderBy('collection.createdAt', 'DESC')
			.addOrderBy('collection.id', 'DESC');

		if (projectIds !== 'all') {
			query.andWhere('share.projectId IN (:...projectIds)', { projectIds });
		}

		const collections = await query.getMany();
		return await this.summarize(collections, ctx);
	}

	/** Whether another collection of the project, not `exceptCollectionId`, uses the name. */
	async isNameTakenInProject(
		projectId: string,
		name: string,
		exceptCollectionId: string,
		ctx: OperationContext,
	): Promise<boolean> {
		return await this.table
			.managerFor(ctx)
			.existsBy(KnowledgeCollection, { projectId, name, id: Not(exceptCollectionId) });
	}

	async updateNameAndDescription(
		id: string,
		changes: Partial<Pick<KnowledgeCollection, 'name' | 'description'>>,
		ctx: OperationContext,
	): Promise<void> {
		// `update` skips the entity hooks, so the update time is set here.
		await this.table
			.managerFor(ctx)
			.update(KnowledgeCollection, { id, kind: 'shared' }, { ...changes, updatedAt: new Date() });
	}

	/**
	 * Returns false when the project has no shared collection with this id. On PostgreSQL,
	 * it also locks the collection until the transaction ends, so an upload or a new agent
	 * link to it waits. SQLite runs one write transaction at a time, so it needs no lock.
	 * Call it inside a transaction.
	 */
	async lockSharedInProject(
		id: string,
		projectId: string,
		ctx: OperationContext,
	): Promise<boolean> {
		return await this.lockInProject(id, projectId, 'shared', ctx);
	}

	/** Same as `lockSharedInProject`, for a collection of the given kind. */
	async lockInProject(
		id: string,
		projectId: string,
		kind: KnowledgeCollection['kind'],
		ctx: OperationContext,
	): Promise<boolean> {
		const manager = this.table.managerFor(ctx);
		const isPostgres = manager.connection.options.type === 'postgres';
		const collection = await manager.findOne(KnowledgeCollection, {
			select: { id: true },
			where: { id, projectId, kind },
			lock: isPostgres ? { mode: 'pessimistic_write' } : undefined,
		});

		return collection !== null;
	}

	/**
	 * Gives the shared collection to the destination project: its `projectId` and a
	 * new owner row, which replaces every share row, as a workflow move does. Call it
	 * inside a transaction. A destination collection with the same name fails the
	 * unique index.
	 */
	async transferShared(
		id: string,
		destinationProjectId: string,
		ctx: OperationContext,
		{ name, updatedAt = new Date() }: SharedCollectionTransferChanges = {},
	) {
		const manager = this.table.managerFor(ctx);

		// `update` skips the entity hooks, so the update time is set here.
		await manager.update(
			KnowledgeCollection,
			{ id, kind: 'shared' },
			// TypeORM skips a value that is `undefined`, so without `name` the name stays.
			{ projectId: destinationProjectId, updatedAt, name },
		);
		await manager.delete(SharedKnowledgeCollection, { knowledgeCollectionId: id });
		await manager.insert(SharedKnowledgeCollection, {
			knowledgeCollectionId: id,
			projectId: destinationProjectId,
			role: 'knowledgeCollection:owner',
		});
	}

	async removeAgents(collectionId: string, agentIds: string[], ctx: OperationContext) {
		const manager = this.table.managerFor(ctx);

		// In batches: SQLite limits the number of bound parameters.
		for (let start = 0; start < agentIds.length; start += AGENT_ID_BATCH_SIZE) {
			await manager.delete(AgentKnowledgeDependency, {
				knowledgeCollectionId: collectionId,
				agentId: In(agentIds.slice(start, start + AGENT_ID_BATCH_SIZE)),
			});
		}
	}

	/**
	 * Deletes nothing when the project has no shared collection with this id.
	 * The database cascade deletes the file, vector store, share and agent link rows too.
	 */
	async deleteSharedInProject(id: string, projectId: string, ctx: OperationContext): Promise<void> {
		await this.table.managerFor(ctx).delete(KnowledgeCollection, { id, projectId, kind: 'shared' });
	}

	/** The database cascade deletes the file, vector store and share rows too. */
	async deletePrivateCollection(id: string, ctx: OperationContext): Promise<void> {
		await this.table.managerFor(ctx).delete(KnowledgeCollection, { id, kind: 'agent' });
	}

	/** Adds the home project and the totals to each collection. */
	private async summarize(
		collections: KnowledgeCollection[],
		ctx: OperationContext,
	): Promise<KnowledgeCollectionSummary[]> {
		const manager = this.table.managerFor(ctx);
		const collectionIds = collections.map((collection) => collection.id);
		const projectIds = [...new Set(collections.map((collection) => collection.projectId))];

		if (projectIds.length === 0) {
			return [];
		}

		// The two reads do not depend on each other.
		const [homeProjects, fileTotals] = await Promise.all([
			this.findHomeProjects(projectIds, manager),
			this.findFileTotals(collectionIds, ctx),
		]);

		return collections.flatMap((collection) => {
			const homeProject = homeProjects.get(collection.projectId);

			if (!homeProject) {
				return [];
			}

			const files = fileTotals.get(collection.id);

			return [
				{
					collection,
					homeProject,
					fileCount: files?.fileCount ?? 0,
					totalFileSizeBytes: files?.totalFileSizeBytes ?? 0,
				},
			];
		});
	}

	private async findHomeProjects(
		projectIds: string[],
		manager: EntityManager,
	): Promise<Map<string, KnowledgeCollectionSummary['homeProject']>> {
		const projects = await manager.find(Project, {
			select: { id: true, name: true, type: true },
			where: { id: In(projectIds) },
		});

		return new Map(projects.map(({ id, name, type }) => [id, { id, name, type }]));
	}

	/**
	 * The file count and total size of each collection. A collection
	 * without files is not in the map.
	 */
	async findFileTotals(
		collectionIds: string[],
		ctx: OperationContext,
	): Promise<Map<string, { fileCount: number; totalFileSizeBytes: number }>> {
		if (collectionIds.length === 0) {
			return new Map();
		}

		const rows = await this.table
			.managerFor(ctx)
			.createQueryBuilder(KnowledgeFile, 'file')
			.select('file.knowledgeCollectionId', 'collectionId')
			.addSelect('COUNT(*)', 'fileCount')
			.addSelect('COALESCE(SUM(file.fileSizeBytes), 0)', 'totalFileSizeBytes')
			.where('file.knowledgeCollectionId IN (:...collectionIds)', { collectionIds })
			.groupBy('file.knowledgeCollectionId')
			.getRawMany<{
				collectionId: string;
				fileCount: number | string;
				totalFileSizeBytes: number | string;
			}>();

		// PostgreSQL returns COUNT and SUM as strings.
		return new Map(
			rows.map((row) => [
				row.collectionId,
				{ fileCount: Number(row.fileCount), totalFileSizeBytes: Number(row.totalFileSizeBytes) },
			]),
		);
	}
}
