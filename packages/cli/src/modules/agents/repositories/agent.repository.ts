import isEqual from 'lodash/isEqual';
import {
	DEFAULT_AGENTS_LIST_LIMIT,
	N8N_CHAT_INTEGRATION_TYPE,
	isCredentialAgentIntegration,
	isDraftIntegration,
	resolveAgentPersonalisation,
} from '@n8n/api-types';
import type {
	AgentIntegrationConfig,
	AgentPersonalisation,
	AgentListFilter,
	AgentsListSortBy,
	AgentVectorStoreProvider,
	ListAgentsOptions,
	StoredAgentConfig,
} from '@n8n/api-types';
import {
	AgentTagMapping,
	applyCustomFieldsFilter,
	BaseRepository,
	FolderRepository,
	chunkIds,
	escapeLike,
	isUniqueConstraintError,
	LIKE_ESCAPE_CLAUSE,
	ServiceAccountRepository,
	TransactionRunner,
	type OperationContext,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { ConflictError, UnexpectedError } from '@n8n/errors';
import { DataSource, In, IsNull, MoreThan, Not, type SelectQueryBuilder } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';
import type { QueryDeepPartialEntity } from '@n8n/typeorm/query-builder/QueryPartialEntity';

import { AgentKnowledgeDependency } from '@/modules/knowledge/entities';

import {
	Agent,
	isProjectAgent,
	type ProjectAgent,
	type ProjectScoped,
} from '../entities/agent.entity';
import { AgentBackgroundJob } from '../entities/agent-background-job.entity';
import { AgentTaskSnapshot } from '../entities/agent-task-snapshot.entity';
import type { AgentDefinitionMetadata } from '../utils/agent-definition';

export interface AgentListResult {
	count: number;
	data: ProjectAgent[];
}

export type AgentSummary = ProjectScoped<
	Pick<
		Agent,
		| 'id'
		| 'name'
		| 'projectId'
		| 'parentFolderId'
		| 'activeVersionId'
		| 'availableInMCP'
		| 'updatedAt'
	>
>;

/** Instance agents are code-defined and read-only, so project queries must not see them. */
const projectScope = 'project' as const;
const projectScopeSql = "agent.scope = 'project'";
/** The same filter for UPDATE builders, which have no `agent` alias. */
const projectScopeUpdateSql = "scope = 'project'";

export interface AgentVectorStoreCount {
	agentId: string;
	published: boolean;
	vectorStoreCount: number;
}

export interface PublishedAgentVectorStores {
	agentId: string;
	vectorStoreProviders: AgentVectorStoreProvider[];
}

/** In-memory twin of `AgentRepository.publishedN8nChatSql`: the published integrations carry n8n Chat. */
export function hasN8nChatChannel(integrations: Array<{ type: string }> | undefined): boolean {
	return (
		integrations?.some((integration) => integration.type === N8N_CHAT_INTEGRATION_TYPE) ?? false
	);
}

/** Integration and publication state for channel runtime decisions. */
export type AgentIntegrationState = Pick<Agent, 'integrations' | 'versionId' | 'activeVersionId'>;

export type AgentImportIdentity = Pick<Agent, 'id' | 'name' | 'projectId'>;

/** What the execution pages show of the agent that started a run. */
export type AgentNameAndProject = {
	id: string;
	name: string;
	projectId: string | null;
	personalisation: AgentPersonalisation;
};

export type AgentSummaryFilters = {
	parentFolderId?: string | null;
	query?: string;
	publishedOnly?: boolean;
	excludeAgentId?: string;
	limit?: number;
};

@Service()
export class AgentRepository extends BaseRepository<Agent> {
	constructor(
		dataSource: DataSource,
		private readonly transactions: TransactionRunner,
		private readonly folderRepository: FolderRepository,
		private readonly serviceAccountRepository: ServiceAccountRepository,
	) {
		super(Agent, dataSource.manager, transactions);
	}

	/** Locks the agent row until the transaction ends. Only PostgreSQL takes the lock. */
	async lockById(id: string, ctx: OperationContext): Promise<void> {
		const manager = this.managerFor(ctx);
		await manager.findOne(Agent, {
			where: { id },
			lock:
				manager.connection.options.type === 'postgres' ? { mode: 'pessimistic_write' } : undefined,
		});
	}

	async removeAfterApprovalCleanup(
		id: string,
		projectId: string,
		ctx: OperationContext = {},
	): Promise<void> {
		await this.transactions.run(ctx, async (ctx) => {
			const manager = this.managerFor(ctx);
			// SQLite needs a write before the read. Preserve the authored revision timestamp.
			await manager.update(
				Agent,
				{ id, projectId, scope: projectScope },
				{ updatedAt: () => '"updatedAt"' },
			);
			const agent = await manager.findOne(Agent, {
				where: { id, projectId, scope: projectScope },
				lock:
					manager.connection.options.type === 'postgres'
						? { mode: 'pessimistic_write' }
						: undefined,
			});
			if (!agent) return;
			if (
				agent.approvalWorkflowId ||
				(await manager.existsBy(AgentBackgroundJob, {
					parentAgentId: id,
					kind: 'approval',
					notifiedAt: IsNull(),
				}))
			)
				throw new ConflictError(
					'An Agent approval started during cleanup. Stop its session and retry deletion.',
				);
			// The row lock also serializes new job references with the final delete.
			await manager.remove(agent);
		});
	}

	/**
	 * Mark the cached runtimes of an agent stale on every process. The bump is
	 * not an edit of the agent, so it keeps `updatedAt`.
	 */
	async bumpRuntimeRevision(agentId: string, ctx: OperationContext = {}): Promise<void> {
		const manager = this.managerFor(ctx);
		const updatedAt = manager.connection.driver.escape('updatedAt');
		const runtimeRevision = manager.connection.driver.escape('runtimeRevision');
		await manager
			.createQueryBuilder()
			.update(Agent)
			.set({
				runtimeRevision: () => `${runtimeRevision} + 1`,
				updatedAt: () => updatedAt,
			})
			.where({ id: agentId })
			.execute();
	}

	/** The runtime revision of an agent, or null when the agent is gone. */
	async findRuntimeRevision(agentId: string, ctx: OperationContext = {}): Promise<number | null> {
		const row = await this.managerFor(ctx).findOne(Agent, {
			select: { id: true, runtimeRevision: true },
			where: { id: agentId },
		});
		return row?.runtimeRevision ?? null;
	}

	/**
	 * Insert-only create. `save()` on an entity whose id is already set is an
	 * upsert, so an id minted by the client that already names a row would
	 * update that row instead of colliding on the primary key.
	 */
	async insertNew(agent: Agent, ctx: OperationContext = {}): Promise<void> {
		// `schema` is a free-form JSON column, which QueryDeepPartialEntity
		// cannot express, so cast at this boundary.
		await this.managerFor(ctx).insert(Agent, agent as QueryDeepPartialEntity<Agent>);
	}

	/**
	 * Replaces the tag mappings of one agent with the given tag ids, in a
	 * single transaction: a delete followed by the inserts, so a failure
	 * leaves the previous mappings in place. An empty list clears the tags.
	 */
	async overwriteTagMappings(agentId: string, tagIds: string[], ctx: OperationContext = {}) {
		// Duplicates would collide on the composite primary key.
		const uniqueTagIds = [...new Set(tagIds)];
		return await this.runInTransaction(ctx, async (tx) => {
			await tx.delete(AgentTagMapping, { agentId });
			if (uniqueTagIds.length === 0) return;
			await tx.insert(
				AgentTagMapping,
				uniqueTagIds.map((tagId) => ({ agentId, tagId })),
			);
		});
	}

	async lockForEdit(id: string, ctx: OperationContext): Promise<Agent | null> {
		return await this.managerFor(ctx).findOne(Agent, {
			where: { id, scope: projectScope },
			...(this.manager.connection.options.type === 'postgres'
				? { lock: { mode: 'pessimistic_write' as const } }
				: {}),
		});
	}

	async lockForVersionCapture(id: string, ctx: OperationContext): Promise<Agent | null> {
		const manager = this.managerFor(ctx);
		const agent = await this.lockForEdit(id, ctx);

		if (agent && !agent.versionId) {
			agent.versionId = randomUUID();
			await manager.update(
				Agent,
				{ id },
				{ versionId: agent.versionId, updatedAt: agent.updatedAt },
			);
		}

		return agent;
	}

	async hasRevision(id: string, revision: number, ctx: OperationContext = {}): Promise<boolean> {
		return await this.managerFor(ctx).existsBy(Agent, { id, revision });
	}

	async findByProjectId(projectId: string, ctx: OperationContext = {}): Promise<ProjectAgent[]> {
		const agents = await this.managerFor(ctx).find(Agent, {
			where: { projectId, scope: projectScope },
			relations: { activeVersion: true },
			order: { updatedAt: 'DESC' },
		});
		return agents.filter(isProjectAgent);
	}

	async findForExport(
		agentIds: string[],
		projectIds: string[] | null,
		options: { includeActiveVersion: boolean },
	): Promise<ProjectAgent[]> {
		if (agentIds.length === 0 || projectIds?.length === 0) return [];
		// Keep both ID filters below the database parameter limit.
		const projectBatches = projectIds === null ? [null] : chunkIds([...new Set(projectIds)]);
		const agents: ProjectAgent[] = [];
		for (const ids of chunkIds([...new Set(agentIds)])) {
			for (const projects of projectBatches) {
				const found = await this.find({
					where: {
						id: In(ids),
						scope: 'project',
						...(projects === null ? {} : { projectId: In(projects) }),
					},
					relations: { activeVersion: options.includeActiveVersion },
				});
				agents.push(...found.filter(isProjectAgent));
			}
		}
		return agents.sort((left, right) => left.id.localeCompare(right.id));
	}

	async findIdsInProjectsForExport(
		projectIds: string[],
		{ includeArchived = false }: { includeArchived?: boolean } = {},
	): Promise<string[]> {
		const ids: string[] = [];
		const archivedFilter = includeArchived ? {} : { isArchived: false };
		for (const projects of chunkIds([...new Set(projectIds)])) {
			const agents = await this.find({
				select: ['id'],
				where: { projectId: In(projects), ...archivedFilter },
			});
			ids.push(...agents.map(({ id }) => id));
		}
		return ids.sort();
	}

	async findExistingIds(agentIds: string[]): Promise<Set<string>> {
		const ids = new Set<string>();
		for (const chunk of chunkIds(agentIds)) {
			const agents = await this.find({ select: ['id'], where: { id: In(chunk) } });
			for (const { id } of agents) ids.add(id);
		}
		return ids;
	}

	async findImportCandidates(
		projectId: string,
		sourceAgentIds: string[],
	): Promise<AgentImportIdentity[]> {
		const agents: AgentImportIdentity[] = [];
		for (const ids of chunkIds([...new Set(sourceAgentIds)])) {
			agents.push(
				...(await this.find({
					select: ['id', 'name', 'projectId'],
					where: { projectId, id: In(ids) },
				})),
			);
		}
		return agents;
	}

	async findImportIdOwners(agentIds: string[]): Promise<Array<Pick<Agent, 'id' | 'projectId'>>> {
		const agents: Array<Pick<Agent, 'id' | 'projectId'>> = [];
		for (const ids of chunkIds([...new Set(agentIds)])) {
			agents.push(...(await this.find({ select: ['id', 'projectId'], where: { id: In(ids) } })));
		}
		return agents;
	}

	/**
	 * Lean listing for search surfaces: selects only summary columns, skipping
	 * the JSON config columns and the activeVersion join, and pushes all
	 * filters and the limit into the query.
	 */
	async findSummariesByProjectIds(
		projectIds: string[] | null,
		options: AgentSummaryFilters = {},
	): Promise<AgentSummary[]> {
		if (projectIds?.length === 0) return [];

		const query = this.createQueryBuilder('agent')
			.select([
				'agent.id',
				'agent.name',
				'agent.projectId',
				'agent.activeVersionId',
				'agent.availableInMCP',
				'agent.updatedAt',
				'agent.parentFolderId',
			])
			.where(projectScopeSql)
			.andWhere('agent.isArchived = :isArchived', { isArchived: false })
			.orderBy('agent.updatedAt', 'DESC');

		if (projectIds !== null) {
			query.andWhere('agent.projectId IN (:...projectIds)', { projectIds });
		}
		if (options.query) {
			// `%` and `_` in the search match themselves, as in the skill search.
			query.andWhere(`LOWER(agent.name) LIKE :query ${LIKE_ESCAPE_CLAUSE}`, {
				query: `%${escapeLike(options.query.toLowerCase())}%`,
			});
		}

		if (options.parentFolderId === null) {
			query.andWhere('agent.parentFolderId IS NULL');
		} else if (options.parentFolderId !== undefined) {
			query.andWhere('agent.parentFolderId = :parentFolderId', {
				parentFolderId: options.parentFolderId,
			});
		}
		if (options.publishedOnly) {
			query.andWhere('agent.activeVersionId IS NOT NULL');
		}
		if (options.excludeAgentId) {
			query.andWhere('agent.id != :excludeAgentId', { excludeAgentId: options.excludeAgentId });
		}
		if (options.limit !== undefined) {
			query.take(options.limit);
		}

		return (await query.getMany()).filter(isProjectAgent);
	}

	async findByProjectIdsPaginated(
		projectIds: string[] | null,
		options: ListAgentsOptions,
		{
			withProject = false,
			usageCounts,
		}: { withProject?: boolean; usageCounts?: Map<string, number> } = {},
	): Promise<AgentListResult> {
		if (projectIds?.length === 0) return { count: 0, data: [] };

		const query = this.createQueryBuilder('agent').leftJoinAndSelect(
			'agent.activeVersion',
			'activeVersion',
		);

		query.leftJoinAndSelect('agent.tags', 'tags');

		// Cross-project consumers label each agent by its home project. Project-specific
		// lists do not read it, so they skip the extra join.
		if (withProject) {
			query.leftJoinAndSelect('agent.project', 'project');
		}

		query.where(projectScopeSql);
		if (projectIds !== null) {
			query.andWhere('agent.projectId IN (:...projectIds)', { projectIds });
		}
		await this.applyListFilters(query, options.filter);
		this.applySorting(query, options.sortBy, usageCounts);
		// `offset`/`limit` are the HTTP-agnostic names; TypeORM's `skip`/`take`
		// dedupe the joined tag rows. The default limit keeps a programmatic
		// caller that omits `limit` from querying unboundedly.
		query.skip(options.offset ?? 0).take(options.limit ?? DEFAULT_AGENTS_LIST_LIMIT);

		const [data, count] = await query.getManyAndCount();
		return { count, data: data.filter(isProjectAgent) };
	}

	/**
	 * The n8n Chat page list: agents reachable over n8n Chat in `reachableProjectIds`
	 * (any project when null), plus every agent in `ownedProjectIds` whether or
	 * not it is published to n8n Chat, so the owner can make it available.
	 */
	async findN8nChatListPaginated(
		reachableProjectIds: string[] | null,
		ownedProjectIds: string[],
		options: ListAgentsOptions,
		usageCounts?: Map<string, number>,
	): Promise<AgentListResult> {
		if (reachableProjectIds?.length === 0 && ownedProjectIds.length === 0) {
			return { count: 0, data: [] };
		}

		const query = this.createQueryBuilder('agent')
			.leftJoinAndSelect('agent.activeVersion', 'activeVersion')
			.leftJoinAndSelect('agent.project', 'project')
			.where(projectScopeSql);

		const published = this.publishedN8nChatSql();
		const reachableOrOwned: string[] = [];
		if (reachableProjectIds === null) reachableOrOwned.push(published);
		else if (reachableProjectIds.length > 0) {
			reachableOrOwned.push(`(agent.projectId IN (:...reachableProjectIds) AND ${published})`);
		}
		if (ownedProjectIds.length > 0)
			reachableOrOwned.push('agent.projectId IN (:...ownedProjectIds)');
		query.andWhere(`(${reachableOrOwned.join(' OR ')})`, {
			reachableProjectIds,
			ownedProjectIds,
			n8nChatType: N8N_CHAT_INTEGRATION_TYPE,
		});

		// `true` is the default page view: drop it so owned drafts stay in the list.
		// `false` still narrows the list to the agents not in n8n Chat yet.
		// n8n Chat never lists archived agents, so the request cannot include them.
		await this.applyListFilters(query, {
			...options.filter,
			availableInChat: options.filter?.availableInChat === false ? false : undefined,
			includeArchived: false,
		});
		this.applySorting(query, options.sortBy, usageCounts);
		// The default limit keeps a caller that omits `limit` from querying unboundedly.
		query.skip(options.offset ?? 0).take(options.limit ?? DEFAULT_AGENTS_LIST_LIMIT);

		const [data, count] = await query.getManyAndCount();
		return { count, data: data.filter(isProjectAgent) };
	}

	/**
	 * Adds the shared n8n Chat reachability predicate to an already-started
	 * `agent` query: the given projects (or any, when `projectIds` is null)
	 * and {@link applyFilters}'s `availableInChat` predicate. Callers add their
	 * own `where` first — this only appends `andWhere` clauses, so it never
	 * discards a condition a caller already set. Shared by
	 * `findChatReachableIds` and `findChatReachableById` so both stay in
	 * lockstep. {@link findN8nChatListPaginated} ORs the same predicate with
	 * the owned projects, so keep the two in step.
	 */
	private chatReachableQuery(
		query: SelectQueryBuilder<Agent>,
		projectIds: string[] | null,
	): SelectQueryBuilder<Agent> {
		query.andWhere(projectScopeSql);
		if (projectIds !== null) {
			query.andWhere('agent.projectId IN (:...projectIds)', { projectIds });
		}
		this.applyFilters(query, { availableInChat: true });
		return query;
	}

	/** Ids of the agents the user can reach over n8n Chat: published config carries the channel. */
	async findChatReachableIds(projectIds: string[] | null): Promise<string[]> {
		if (projectIds?.length === 0) return [];

		// `availableInChat` reads `activeVersion.schema`, so the join must exist
		// even though the select list drops it again.
		const query = this.createQueryBuilder('agent')
			.leftJoin('agent.activeVersion', 'activeVersion')
			.select(['agent.id']);

		const rows = await this.chatReachableQuery(query, projectIds).getMany();
		return rows.map((row) => row.id);
	}

	/**
	 * One agent reachable over n8n Chat: in one of the given projects (or any
	 * project, when `projectIds` is null) and its published config carries the
	 * channel. Loads `project` too — the chat page labels the agent with it.
	 */
	async findChatReachableById(
		id: string,
		projectIds: string[] | null,
	): Promise<ProjectAgent | null> {
		if (projectIds?.length === 0) return null;

		const query = this.createQueryBuilder('agent')
			.leftJoinAndSelect('agent.activeVersion', 'activeVersion')
			.leftJoinAndSelect('agent.project', 'project')
			.where('agent.id = :id', { id });

		return projectAgentOrNull(await this.chatReachableQuery(query, projectIds).getOne());
	}

	private async applyListFilters(
		query: SelectQueryBuilder<Agent>,
		filter: AgentListFilter | undefined,
	) {
		if (filter?.includeDescendants && filter.parentFolderId) {
			const folderIds = [
				filter.parentFolderId,
				...(await this.folderRepository.getAllFolderIdsInHierarchy(
					filter.parentFolderId,
					undefined,
					'agent',
				)),
			];
			query.andWhere('agent.parentFolderId IN (:...folderIds)', { folderIds });
			this.applyFilters(query, { ...filter, parentFolderId: undefined });
		} else {
			this.applyFilters(query, filter);
		}
	}

	private applyFilters(
		query: SelectQueryBuilder<Agent>,
		filter: AgentListFilter | undefined,
	): void {
		if (!filter?.includeArchived) {
			query.andWhere('agent.isArchived = :isArchived', { isArchived: false });
		}

		if (filter?.parentFolderId === null) {
			query.andWhere('agent.parentFolderId IS NULL');
		} else if (filter?.parentFolderId !== undefined) {
			query.andWhere('agent.parentFolderId = :parentFolderId', {
				parentFolderId: filter.parentFolderId,
			});
		}

		if (filter?.query) {
			query.andWhere('LOWER(agent.name) LIKE LOWER(:query)', { query: `%${filter.query}%` });
		}
		if (filter?.ids) {
			query.andWhere('agent.id IN (:...ids)', { ids: filter.ids });
		}
		if (filter?.tags && filter.tags.length > 0) {
			this.applyTagsFilter(query, filter.tags);
		}
		if (filter?.availableInMCP !== undefined) {
			query.andWhere('agent.availableInMCP = :availableInMCP', {
				availableInMCP: filter.availableInMCP,
			});
		}
		if (filter?.availableInChat !== undefined) {
			const carriesChannel = this.publishedN8nChatSql();
			query.andWhere(filter.availableInChat ? carriesChannel : `NOT (${carriesChannel})`, {
				n8nChatType: N8N_CHAT_INTEGRATION_TYPE,
			});
		}
		if (filter?.active !== undefined) {
			query.andWhere(
				filter.active ? 'agent.activeVersionId IS NOT NULL' : 'agent.activeVersionId IS NULL',
			);
		}
		if (filter?.projectId) {
			query.andWhere('agent.projectId = :filterProjectId', { filterProjectId: filter.projectId });
		}
		if (filter?.customFields) {
			applyCustomFieldsFilter(query, 'agent', 'agent.id', filter.customFields);
		}
	}

	/**
	 * Keeps only the agents that carry **all** the given tag ids. The mapping
	 * rows are grouped per agent and the distinct tag count must match, so a
	 * partial overlap drops the agent — the same semantics as the workflow
	 * list's tag filter.
	 */
	private applyTagsFilter(query: SelectQueryBuilder<Agent>, tagIds: string[]): void {
		// Duplicates would demand more distinct mappings than a tag pair can
		// hold, so count the deduped list.
		const uniqueTagIds = [...new Set(tagIds)];
		const subQuery = query
			.subQuery()
			.select('atm.agentId')
			.from(AgentTagMapping, 'atm')
			.where('atm.tagId IN (:...tagIds)', { tagIds: uniqueTagIds })
			.groupBy('atm.agentId')
			.having('COUNT(DISTINCT atm.tagId) = :tagCount', { tagCount: uniqueTagIds.length });

		query.andWhere(`agent.id IN (${subQuery.getQuery()})`).setParameters({
			tagIds: uniqueTagIds,
			tagCount: uniqueTagIds.length,
		});
	}

	// Reachability is a property of the **published** config, not the draft:
	// publish is what moves the channel live, and a draft edit must not change
	// what production chat serves (see `AgentRepository.isN8nChatPublished`).
	// So this reads `activeVersion.schema.integrations`, which also makes a
	// separate `activeVersionId IS NOT NULL` check unnecessary — an agent with
	// no active version has no snapshot to match.
	// The column is JSON, so the predicate walks the array with each dialect's
	// own functions and compares each entry's `type`. A text match over the
	// column would also hit the literal elsewhere in it, in a Telegram
	// allowlist entry of the same name for one. The match stays in SQL (not
	// filtered in memory, unlike `findByIntegrationCredential`) so `count` and
	// pagination stay correct. `COALESCE` keeps a missing or null `schema` out
	// of the JSON functions, which reject a non-array argument.
	// Binds `:n8nChatType`; callers set it.
	private publishedN8nChatSql(): string {
		const isPostgres = this.manager.connection.options.type === 'postgres';
		const publishedChannels = isPostgres
			? 'COALESCE("activeVersion"."schema"->\'integrations\', \'[]\'::json)'
			: 'COALESCE(json_extract("activeVersion"."schema", \'$.integrations\'), \'[]\')';
		return isPostgres
			? `EXISTS (SELECT 1 FROM json_array_elements(${publishedChannels}) AS integration ` +
					"WHERE integration->>'type' = :n8nChatType)"
			: `EXISTS (SELECT 1 FROM json_each(${publishedChannels}) AS integration ` +
					"WHERE json_extract(integration.value, '$.type') = :n8nChatType)";
	}

	private applySorting(
		query: SelectQueryBuilder<Agent>,
		sortBy?: AgentsListSortBy,
		usageCounts?: Map<string, number>,
	): void {
		const [field = 'updatedAt', direction = 'desc'] = sortBy?.split(':') ?? [];
		const sortDirection = direction.toLowerCase() === 'asc' ? 'ASC' : 'DESC';

		if (field === 'name') {
			query
				.addSelect('LOWER(agent.name)', 'agent_name_lower')
				.orderBy('agent_name_lower', sortDirection);
			return;
		}

		if (field === 'usage') {
			this.applyUsageSorting(query, usageCounts);
			return;
		}

		query.orderBy(`agent.${field}`, sortDirection);
	}

	/**
	 * Ranks by each agent's pre-counted n8n Chat thread usage, so the agents the
	 * chat user actually talks to rise to the top. Ties (including agents with
	 * no usage) fall back to `createdAt` DESC, then `id` DESC.
	 */
	private applyUsageSorting(
		query: SelectQueryBuilder<Agent>,
		usageCounts?: Map<string, number>,
	): void {
		if (!usageCounts || usageCounts.size === 0) {
			query.orderBy('agent.createdAt', 'DESC').addOrderBy('agent.id', 'DESC');
			return;
		}

		const agentIds = [...usageCounts.keys()];
		const cases = agentIds.map((_, i) => `WHEN :usageAgent${i} THEN :usageCount${i}`).join(' ');
		agentIds.forEach((id, i) => {
			query.setParameter(`usageAgent${i}`, id).setParameter(`usageCount${i}`, usageCounts.get(id));
		});

		query
			.addSelect(`CASE agent.id ${cases} ELSE 0 END`, 'agent_usage_count')
			.orderBy('agent_usage_count', 'DESC')
			.addOrderBy('agent.createdAt', 'DESC')
			.addOrderBy('agent.id', 'DESC');
	}

	/**
	 * Finds an agent by ID and project ID, eagerly loading its `activeVersion` relation.
	 *
	 * TypeORM does not load relations by default — without `relations: { activeVersion: true }`,
	 * `agent.activeVersion` would always be `undefined` even if a row exists in
	 * `agent_history`. The eager load is needed so the frontend receives the full
	 * published snapshot (or `null`) in a single query, which is what the publish button uses
	 * to compute its state (published vs. unpublished, has changes vs. up to date).
	 */
	async findByIdAndProjectId(
		id: string,
		projectId: string,
		ctx: OperationContext = {},
	): Promise<ProjectAgent | null> {
		return projectAgentOrNull(
			await this.managerFor(ctx).findOne(Agent, {
				where: { id, projectId, scope: projectScope },
				relations: { activeVersion: true, tags: true },
			}),
		);
	}

	/**
	 * Reads the name, project and personalisation of an agent, by its ID or by its
	 * service account. Reads project and instance agents: an instance agent has no
	 * project. Loads no relations.
	 */
	async findNameAndProject(
		by: { id: string } | { identityId: string },
	): Promise<AgentNameAndProject | null> {
		const agent = await this.findOne({
			select: ['id', 'name', 'projectId', 'schema'],
			where: by,
		});
		return agent ? toNameAndProject(agent) : null;
	}

	/**
	 * Reads the agent of each service account in `identityIds`, project or instance
	 * agent. An instance agent has no project. Loads no relations.
	 */
	async findNamesAndProjectsByIdentityIds(
		identityIds: string[],
	): Promise<Array<AgentNameAndProject & { identityId: string }>> {
		if (identityIds.length === 0) return [];
		const agents = await this.find({
			select: ['identityId', 'id', 'name', 'projectId', 'schema'],
			where: { identityId: In(identityIds) },
		});
		return agents.map((agent) => ({ ...toNameAndProject(agent), identityId: agent.identityId }));
	}

	async moveToFolder(
		agentId: string,
		projectId: string,
		parentFolderId: string | null,
		ctx: OperationContext = {},
	): Promise<boolean> {
		const result = await this.managerFor(ctx).update(
			Agent,
			{ id: agentId, projectId, scope: projectScope },
			{ parentFolderId },
		);

		return (result.affected ?? 0) > 0;
	}

	async findIdsInFoldersForExport(
		folderIds: string[],
		projectIds: string[] | null,
		{ includeArchived = false }: { includeArchived?: boolean } = {},
	): Promise<string[]> {
		const ids: string[] = [];
		const archivedFilter = includeArchived ? {} : { isArchived: false };

		for (const batch of chunkIds([...new Set(folderIds)])) {
			const agents = await this.find({
				where: {
					scope: projectScope,
					...(projectIds === null ? {} : { projectId: In(projectIds) }),
					parentFolderId: In(batch),
					...archivedFilter,
				},
				select: { id: true },
			});
			ids.push(...agents.map((agent) => agent.id));
		}

		return ids;
	}

	async findInFolders(projectId: string, folderIds: string[]): Promise<ProjectAgent[]> {
		const agents: ProjectAgent[] = [];

		for (const batch of chunkIds([...new Set(folderIds)])) {
			const found = await this.find({
				where: { projectId, scope: projectScope, parentFolderId: In(batch) },
			});
			agents.push(...found.filter(isProjectAgent));
		}

		return agents;
	}

	async countByFolder(projectId: string, folderIds: string[]): Promise<Map<string, number>> {
		const counts = new Map<string, number>();

		for (const batch of chunkIds([...new Set(folderIds)])) {
			const rows = await this.createQueryBuilder('agent')
				.select('agent.parentFolderId', 'folderId')
				.addSelect('COUNT(agent.id)', 'count')
				.where(projectScopeSql)
				.andWhere('agent.projectId = :projectId', { projectId })
				.andWhere('agent.parentFolderId IN (:...folderIds)', { folderIds: batch })
				.andWhere('agent.isArchived = :isArchived', { isArchived: false })
				.groupBy('agent.parentFolderId')
				.getRawMany<{ folderId: string; count: string }>();

			for (const row of rows) {
				counts.set(row.folderId, Number(row.count));
			}
		}

		return counts;
	}

	async relocateFolderContents(
		projectId: string,
		fromFolderId: string,
		toFolderId: string | null,
		ctx: OperationContext,
	): Promise<void> {
		await this.managerFor(ctx).update(
			Agent,
			{ projectId, scope: projectScope, parentFolderId: fromFolderId },
			{ parentFolderId: toFolderId },
		);
	}

	async moveArchivedFolderContentsToRoot(
		projectId: string,
		folderIds: string[],
		ctx: OperationContext,
	): Promise<void> {
		for (const batch of chunkIds([...new Set(folderIds)])) {
			await this.managerFor(ctx).update(
				Agent,
				{ projectId, scope: projectScope, parentFolderId: In(batch), isArchived: true },
				{ parentFolderId: null },
			);
		}
	}

	async isN8nChatPublished(id: string, projectId: string): Promise<boolean> {
		const agent = await this.findByIdAndProjectId(id, projectId);
		return hasN8nChatChannel(agent?.activeVersion?.schema?.integrations);
	}

	/**
	 * Finds an agent by ID alone. Agent IDs are globally unique, so this is safe
	 * for callers whose access check does not hinge on a specific project (e.g.
	 * users with global agent scopes). Returns no instance agent.
	 */
	async findById(id: string, ctx: OperationContext = {}): Promise<ProjectAgent | null> {
		return projectAgentOrNull(
			await this.managerFor(ctx).findOne(Agent, {
				where: { id, scope: projectScope },
				relations: { activeVersion: true, tags: true },
			}),
		);
	}

	/** One page of agents for the hardening rule scan, with the published version, keyset-paged by id. */
	async findHardeningScanPage(afterId: string | undefined, limit: number): Promise<Agent[]> {
		return await this.find({
			where: afterId === undefined ? {} : { id: MoreThan(afterId) },
			relations: { activeVersion: true },
			order: { id: 'ASC' },
			take: limit,
		});
	}

	/** An instance agent by id. Project agents are not returned. */
	async findInstanceAgentById(id: string): Promise<Agent | null> {
		return await this.findOne({ where: { id, scope: 'instance' } });
	}

	/**
	 * Inserts the row of a code-defined instance agent. The row anchors threads,
	 * executions and queue items through foreign keys. It stores a config only
	 * for an agent that the runtime builds from its row; the runtime of other
	 * instance agents comes from code. Returns false when a row with this id
	 * already exists. On PostgreSQL the transaction is then aborted, so the
	 * caller must roll it back.
	 */
	async insertInstanceAgent(
		id: string,
		name: string,
		identityId: string,
		ctx: OperationContext,
		schema: StoredAgentConfig | null = null,
	): Promise<boolean> {
		try {
			// `schema` is a free-form JSON column, which QueryDeepPartialEntity
			// cannot express, so cast at this boundary.
			await this.managerFor(ctx).insert(Agent, {
				id,
				name,
				scope: 'instance',
				projectId: null,
				schema,
				identityId,
			} as QueryDeepPartialEntity<Agent>);
			return true;
		} catch (error) {
			if (isUniqueConstraintError(error)) return false;
			throw error;
		}
	}

	/**
	 * Renames an instance agent and its identity when the name changed. With a
	 * `schema`, it also replaces the stored config when that differs. Returns
	 * false when no agent has this id. Throws when the id belongs to a project
	 * agent.
	 */
	async updateInstanceAgentIfExists(
		id: string,
		name: string,
		schema?: StoredAgentConfig,
	): Promise<boolean> {
		const existing = await this.findOne({
			select: ['id', 'name', 'scope', 'identityId', 'schema'],
			where: { id },
		});
		if (!existing) return false;
		if (existing.scope !== 'instance') {
			throw new UnexpectedError(`Agent "${id}" exists as a project agent`);
		}
		const renamed = existing.name !== name;
		const reconfigured = schema !== undefined && !isEqual(existing.schema, schema);
		if (renamed || reconfigured) {
			await this.runInTransaction({}, async (tx, ctx) => {
				// The partial-entity type of `update` rejects free-form JSON, same cast as in `insertInstanceAgent`.
				const changes = { name, ...(reconfigured && { schema }) } as QueryDeepPartialEntity<Agent>;
				await tx.update(Agent, { id, scope: 'instance' }, changes);
				if (renamed) await this.renameIdentity(existing, name, ctx);
			});
		}
		return true;
	}

	/** Deletes the agent row. Rows that reference the agent follow their FK rules. */
	async deleteById(id: string, ctx: OperationContext): Promise<void> {
		await this.managerFor(ctx).delete(Agent, { id });
	}

	/** The agent that acts as this identity, if there is one. */
	async findByIdentityId(identityId: string): Promise<Pick<Agent, 'id' | 'name'> | null> {
		return await this.findOne({ select: ['id', 'name'], where: { identityId } });
	}

	/** Maps each of `identityIds` to the project of its agent. Instance agents have no project. */
	async findProjectsByIdentityIds(
		identityIds: string[],
	): Promise<Map<string, { id: string; name: string }>> {
		const projectByIdentity = new Map<string, { id: string; name: string }>();
		for (const batch of chunkIds(identityIds)) {
			const rows = await this.createQueryBuilder('agent')
				.select('agent.identityId', 'identityId')
				.addSelect('project.id', 'projectId')
				.addSelect('project.name', 'projectName')
				.innerJoin('agent.project', 'project')
				.where('agent.identityId IN (:...batch)', { batch })
				.getRawMany<{ identityId: string; projectId: string; projectName: string }>();
			for (const { identityId, projectId, projectName } of rows) {
				projectByIdentity.set(identityId, { id: projectId, name: projectName });
			}
		}
		return projectByIdentity;
	}

	/** The identities of the agents in these projects. */
	async findIdentityIdsInProjects(projectIds: string[]): Promise<string[]> {
		const identityIds: string[] = [];
		for (const batch of chunkIds(projectIds)) {
			const agents = await this.find({
				select: ['identityId'],
				where: { projectId: In(batch) },
			});
			for (const { identityId } of agents) identityIds.push(identityId);
		}
		return identityIds;
	}

	async findDependencyIndexAgentIdsBatch(
		afterId: string | null,
		batchSize: number,
	): Promise<Array<Pick<Agent, 'id'>>> {
		const query = this.createQueryBuilder('agent')
			.select(['agent.id'])
			.where(projectScopeSql)
			.orderBy('agent.id', 'ASC')
			.take(batchSize);

		if (afterId !== null) {
			query.andWhere('agent.id > :afterId', { afterId });
		}

		return await query.getMany();
	}

	async findSummariesByIds(
		ids: string[],
		{ includeArchived = true }: { includeArchived?: boolean } = {},
	): Promise<Array<ProjectScoped<Pick<Agent, 'id' | 'name' | 'projectId'>>>> {
		if (ids.length === 0) return [];

		const agents = await this.find({
			select: ['id', 'name', 'projectId'],
			where: {
				id: In(ids),
				scope: projectScope,
				...(includeArchived ? {} : { isArchived: false }),
			},
		});
		return agents.filter(isProjectAgent);
	}

	/**
	 * Unarchived agents per knowledge collection.
	 * A collection that no unarchived agent uses has no entry in the map.
	 */
	async countUnarchivedByKnowledgeCollection(
		collectionIds: string[],
	): Promise<Map<string, number>> {
		const counts = await this.countUnarchivedAndPublishedByKnowledgeCollection(collectionIds);

		return new Map([...counts].map(([collectionId, { agentCount }]) => [collectionId, agentCount]));
	}

	/**
	 * Unarchived agents and, of these, published agents per knowledge collection.
	 * A collection that no unarchived agent uses has no entry in the map.
	 */
	async countUnarchivedAndPublishedByKnowledgeCollection(
		collectionIds: string[],
	): Promise<Map<string, { agentCount: number; publishedAgentCount: number }>> {
		if (collectionIds.length === 0) {
			return new Map();
		}

		const rows = await this.manager
			.createQueryBuilder(AgentKnowledgeDependency, 'dependency')
			.innerJoin(Agent, 'agent', 'agent.id = dependency.agentId')
			.select('dependency.knowledgeCollectionId', 'collectionId')
			.addSelect('COUNT(*)', 'agentCount')
			.addSelect(
				'SUM(CASE WHEN agent.activeVersionId IS NOT NULL THEN 1 ELSE 0 END)',
				'publishedAgentCount',
			)
			.where('dependency.knowledgeCollectionId IN (:...collectionIds)', { collectionIds })
			.andWhere('agent.isArchived = :isArchived', { isArchived: false })
			.andWhere(projectScopeSql)
			.groupBy('dependency.knowledgeCollectionId')
			.getRawMany<{
				collectionId: string;
				agentCount: number | string;
				publishedAgentCount: number | string | null;
			}>();

		// PostgreSQL returns COUNT and SUM as strings.
		return new Map(
			rows.map((row) => [
				row.collectionId,
				{
					agentCount: Number(row.agentCount),
					publishedAgentCount: Number(row.publishedAgentCount ?? 0),
				},
			]),
		);
	}

	async findByIdInProjects(id: string, projectIds: string[]): Promise<ProjectAgent | null> {
		if (projectIds.length === 0) return null;
		return projectAgentOrNull(
			await this.findOne({
				where: { id, projectId: In(projectIds), scope: projectScope },
				relations: { activeVersion: true },
			}),
		);
	}

	/** Ownership check only — skips `findByIdAndProjectId`'s `activeVersion` load. */
	async existsByIdAndProjectId(id: string, projectId: string): Promise<boolean> {
		return await this.exists({ where: { id, projectId, scope: projectScope } });
	}

	/** Lightweight project-id lookup — avoids loading the full agent config. */
	async getProjectIdById(id: string): Promise<string | null> {
		const result = await this.findOne({
			select: ['projectId'],
			where: { id, scope: projectScope },
		});
		return result?.projectId ?? null;
	}

	/** Name and home project for the budget-alert email. Skips the config JSON. */
	async findBudgetAlertTarget(
		id: string,
	): Promise<ProjectScoped<Pick<Agent, 'name' | 'projectId'>> | null> {
		const agent = await this.findOne({
			select: ['name', 'projectId'],
			where: { id, scope: projectScope },
		});
		if (!agent || !isProjectAgent(agent)) return null;
		return { name: agent.name, projectId: agent.projectId };
	}

	async findByIdsAndProjectId(
		ids: string[],
		projectId: string,
	): Promise<Array<Pick<Agent, 'id' | 'name' | 'activeVersionId'>>> {
		if (ids.length === 0) return [];
		return await this.find({
			select: ['id', 'name', 'activeVersionId'],
			where: { id: In(ids), projectId, scope: projectScope },
		});
	}

	async findMcpAvailabilityCandidates(
		where: { ids: string[] } | { projectIds: string[] } | { all: true },
	): Promise<Array<ProjectScoped<Pick<Agent, 'id' | 'projectId' | 'availableInMCP'>>>> {
		if ('ids' in where && where.ids.length === 0) return [];
		if ('projectIds' in where && where.projectIds.length === 0) return [];

		const criteria =
			'ids' in where
				? { id: In(where.ids), scope: projectScope, isArchived: false }
				: 'projectIds' in where
					? { projectId: In(where.projectIds), scope: projectScope, isArchived: false }
					: { scope: projectScope, isArchived: false };

		const agents = await this.find({
			select: ['id', 'projectId', 'availableInMCP'],
			where: criteria,
		});
		return agents.filter(isProjectAgent);
	}

	/** Skips archived agents. Returns the number of agents that the update changed. */
	async setAvailableInMCP(agentIds: string[], availableInMCP: boolean): Promise<number> {
		if (agentIds.length === 0) return 0;
		const result = await this.update(
			{ id: In(agentIds), scope: projectScope, isArchived: false },
			{ availableInMCP, revision: () => 'revision + 1' },
		);
		return result.affected ?? 0;
	}

	/** False when the project agent does not exist. */
	async findCollectTraces(agentId: string): Promise<boolean> {
		const agent = await this.findOne({
			select: ['id', 'collectTraces'],
			where: { id: agentId, scope: projectScope },
		});
		return agent?.collectTraces ?? false;
	}

	/**
	 * Skips archived agents. Returns false when no agent matched. The revision stays
	 * the same, because the choice is not part of the agent config that editors save.
	 */
	async setCollectTraces(
		projectId: string,
		agentId: string,
		collectTraces: boolean,
	): Promise<boolean> {
		const result = await this.update(
			{ id: agentId, projectId, scope: projectScope, isArchived: false },
			{ collectTraces },
		);
		return (result.affected ?? 0) > 0;
	}

	/**
	 * Claims the once-per-agent setup-completion marker. Returns true only for
	 * the caller that actually set it, so concurrent writers that all saw the
	 * marker unset cannot each report the milestone.
	 */
	async claimSetupCompleted(id: string, completedAt: Date): Promise<boolean> {
		const result = await this.update(
			{ id, scope: projectScope, setupCompletedAt: IsNull() },
			{ setupCompletedAt: completedAt },
		);

		return (result.affected ?? 0) > 0;
	}

	/** Read current channel state without loading the agent definition. */
	async findIntegrationState(id: string): Promise<AgentIntegrationState | null> {
		return await this.findOne({
			select: ['integrations', 'versionId', 'activeVersionId'],
			where: { id, scope: projectScope },
		});
	}

	/**
	 * Fence channel changes against draft and publication writes.
	 * Advance the revision so stale draft saves cannot overwrite the channels.
	 * Return false on a conflict so the caller can reapply its delta to fresh state.
	 */
	async updateIntegrations(
		id: string,
		integrations: AgentIntegrationConfig[],
		expected: Pick<Agent, 'revision' | 'versionId' | 'activeVersionId'>,
		versionId: string | null,
		ctx: OperationContext = {},
	): Promise<boolean> {
		const result = await this.managerFor(ctx)
			.getRepository(Agent)
			.update(
				{
					id,
					scope: projectScope,
					revision: expected.revision,
					versionId: expected.versionId ?? IsNull(),
					activeVersionId: expected.activeVersionId ?? IsNull(),
					// An archive does not advance the revision.
					isArchived: false,
				},
				{
					integrations,
					versionId,
					revision: () => 'revision + 1',
					publicationRevision: () => '"publicationRevision" + 1',
				},
			);

		return (result.affected ?? 0) > 0;
	}

	async findPublished(): Promise<ProjectAgent[]> {
		const agents = await this.createQueryBuilder('agent')
			.innerJoinAndSelect('agent.activeVersion', 'activeVersion')
			.where(projectScopeSql)
			.getMany();
		return agents.filter(isProjectAgent);
	}

	/** The ids of all agents with a published version. Loads no version rows. */
	async findPublishedAgentIds(): Promise<string[]> {
		const rows = await this.find({
			where: { activeVersionId: Not(IsNull()), scope: projectScope },
			select: ['id'],
		});
		return rows.map((row) => row.id);
	}

	/**
	 * The published version id of an agent, or `null` when the agent is missing
	 * or unpublished. Loads no version row, so callers that only need the id do
	 * not pay for the version's JSON columns.
	 */
	async findActiveVersionId(agentId: string): Promise<string | null> {
		const row = await this.findOne({
			where: { id: agentId, scope: projectScope },
			select: ['id', 'activeVersionId'],
		});
		return row?.activeVersionId ?? null;
	}

	/** The ids, from the given list, that belong to an agent with a published version. */
	async findPublishedIds(agentIds: string[]): Promise<Set<string>> {
		if (agentIds.length === 0) return new Set();

		const rows = await this.find({
			where: { id: In(agentIds), activeVersionId: Not(IsNull()), scope: projectScope },
			select: ['id'],
		});
		return new Set(rows.map((row) => row.id));
	}

	/**
	 * Finds agents whose `integrations` JSON column contains an entry matching the
	 * given `type` + `credentialId`, anywhere on the instance, excluding
	 * `excludeAgentId`.
	 *
	 * Instance-wide, unlike `findByIntegrationCredential`: a vendor app such as an
	 * Entra or Slack registration is bound to one bot at the vendor, so an agent
	 * in another project breaks a setup just as surely as one in this project.
	 *
	 * Reads only the columns the predicate and the caller need, so an instance
	 * with large agent configurations does not transfer and parse all of them.
	 */
	async findByIntegrationCredentialAnyProject(
		type: string,
		credentialId: string,
		excludeAgentId: string,
	): Promise<Array<Pick<Agent, 'id' | 'name' | 'integrations'>>> {
		const agents = await this.find({
			select: ['id', 'name', 'integrations'],
			where: { scope: projectScope },
		});
		return agents.filter(
			(agent) =>
				agent.id !== excludeAgentId &&
				(agent.integrations ?? []).some((i) => i.type === type && i.credentialId === credentialId),
		);
	}

	/**
	 * Finds every agent with a channel of the given type in its `integrations`
	 * JSON column. The `LIKE` is a portable pre-filter; it can match another
	 * field, so the exact check still runs in memory.
	 */
	async findWithIntegrationType(type: string): Promise<Array<Pick<Agent, 'id' | 'integrations'>>> {
		const agents = await this.createQueryBuilder('agent')
			.select(['agent.id', 'agent.integrations'])
			.where(`CAST(agent.integrations AS TEXT) LIKE :pattern ${LIKE_ESCAPE_CLAUSE}`, {
				pattern: `%${escapeLike(JSON.stringify(type))}%`,
			})
			.getMany();
		return agents.filter((agent) => (agent.integrations ?? []).some((i) => i.type === type));
	}

	/** Counts published project agents that have an enabled task or a connected channel. */
	async countLive(): Promise<number> {
		const query = this.createQueryBuilder('agent');
		const enabledTask = query
			.subQuery()
			.select('1')
			.from(AgentTaskSnapshot, 'snapshot')
			.where('snapshot.versionId = agent.activeVersionId')
			.andWhere('snapshot.enabled = :enabled')
			.getQuery();
		const { entities, raw } = await query
			.select(['agent.id', 'agent.integrations'])
			.addSelect(`CASE WHEN EXISTS ${enabledTask} THEN 1 ELSE 0 END`, 'has_enabled_task')
			.where(projectScopeSql)
			.andWhere('agent.activeVersionId IS NOT NULL')
			.setParameter('enabled', true)
			.getRawAndEntities<{ has_enabled_task: number }>();

		return entities.filter(
			(agent, index) =>
				raw[index].has_enabled_task === 1 ||
				(agent.integrations ?? []).some(
					(integration) =>
						isCredentialAgentIntegration(integration) &&
						// Legacy `schedule` entries have no `credentialId`, and `isDraftIntegration` throws on them.
						typeof integration.credentialId === 'string' &&
						!isDraftIntegration(integration),
				),
		).length;
	}

	/**
	 * Finds agents within a project whose `integrations` JSON column contains an
	 * entry matching the given `type` + `credentialId`, excluding `excludeAgentId`.
	 *
	 * Scoped to a single project because credentials are project-scoped in n8n —
	 * an agent can only use credentials from its own project, so conflicts can
	 * only occur between agents in the same project.
	 *
	 * Filters in memory because `integrations` is a JSON column with no portable
	 * SQL query across SQLite/Postgres/MySQL. Agent counts per project are small
	 * enough that this is fine.
	 */
	async findByIntegrationCredential(
		type: string,
		credentialId: string,
		projectId: string,
		excludeAgentId: string,
	): Promise<ProjectAgent[]> {
		const agents = await this.find({ where: { projectId, scope: projectScope } });
		return agents
			.filter(isProjectAgent)
			.filter(
				(agent) =>
					agent.id !== excludeAgentId &&
					(agent.integrations ?? []).some(
						(i) => i.type === type && i.credentialId === credentialId,
					),
			);
	}

	/**
	 * Sets the archive state of an unpublished agent. Advances the publication
	 * revision so a publication that started before the change loses its fence.
	 * Returns false when the agent is published or already has this archive state.
	 */
	async setArchived(id: string, isArchived: boolean): Promise<boolean> {
		const result = await this.update(
			{ id, scope: projectScope, activeVersionId: IsNull(), isArchived: !isArchived },
			{ isArchived, publicationRevision: () => '"publicationRevision" + 1' },
		);
		return (result.affected ?? 0) > 0;
	}

	/**
	 * Draft writes do not conflict with publication of a fixed saved version.
	 * `archive` marks the agent archived in the same write as the unpublication.
	 */
	async setActiveVersionFenced(
		id: string,
		publicationRevision: number,
		activeVersionId: string | null,
		ctx: OperationContext = {},
		{ archive = false }: { archive?: boolean } = {},
	): Promise<boolean> {
		const result = await this.managerFor(ctx)
			.createQueryBuilder()
			.update(Agent)
			.set({
				activeVersionId,
				publicationRevision: () => '"publicationRevision" + 1',
				...(archive ? { isArchived: true } : {}),
			})
			.where('id = :id AND "publicationRevision" = :publicationRevision', {
				id,
				publicationRevision,
			})
			.andWhere(projectScopeUpdateSql)
			.execute();
		return (result.affected ?? 0) > 0;
	}

	/**
	 * Persists a draft edit behind its own optimistic revision fence. Writes only the draft-owned columns and bumps
	 * `revision` in SQL, so it can neither clobber `activeVersionId` written by
	 * a concurrent publish nor mask that publish by writing a stale in-memory
	 * revision over the row. On a win the in-memory entity's `revision` and
	 * `updatedAt` are synced to what was written. Returns whether this caller
	 * won the fence.
	 */
	async saveDraftFenced(
		agent: Agent,
		ctx: OperationContext = {},
		metadata: AgentDefinitionMetadata = {},
		options: { allowArchivedUpdate?: boolean } = {},
	): Promise<boolean> {
		// The agent name is also the name of its identity, so both writes share one transaction.
		return await this.runInTransaction(
			ctx,
			async (_tx, txCtx) => await this.writeDraftFenced(agent, txCtx, metadata, options),
		);
	}

	private async writeDraftFenced(
		agent: Agent,
		ctx: OperationContext,
		metadata: AgentDefinitionMetadata,
		{ allowArchivedUpdate = false }: { allowArchivedUpdate?: boolean },
	): Promise<boolean> {
		const expectedRevision = agent.revision;
		const previous = await this.managerFor(ctx).findOne(Agent, {
			where: { id: agent.id },
			select: ['integrations', 'name', 'identityId'],
		});
		const connectionsChanged = !isEqual(
			(previous?.integrations ?? []).filter(isCredentialAgentIntegration),
			(agent.integrations ?? []).filter(isCredentialAgentIntegration),
		);
		// Written explicitly (instead of the builder's CURRENT_TIMESTAMP default)
		// so the in-memory entity can report the exact persisted timestamp.
		const updatedAt = new Date();
		const query = this.managerFor(ctx)
			.createQueryBuilder()
			.update(Agent)
			.set({
				name: agent.name,
				schema: agent.schema,
				integrations: agent.integrations,
				tools: agent.tools,
				versionId: agent.versionId,
				...(metadata.availableInMCP !== undefined
					? { availableInMCP: metadata.availableInMCP }
					: {}),
				updatedAt,
				revision: () => 'revision + 1',
				...(connectionsChanged ? { publicationRevision: () => '"publicationRevision" + 1' } : {}),
			})
			.where('id = :id AND revision = :expected', { id: agent.id, expected: expectedRevision })
			.andWhere(projectScopeUpdateSql);
		// Archiving does not change the revision. The write must check the stored state.
		if (!allowArchivedUpdate) query.andWhere('"isArchived" = :isArchived', { isArchived: false });
		const result = await query.execute();
		const won = (result.affected ?? 0) > 0;
		if (won) {
			// Before the in-memory fields change, so a failed rename leaves the caller's agent as stored.
			await this.renameIdentity(previous, agent.name, ctx);
			if (metadata.availableInMCP !== undefined) agent.availableInMCP = metadata.availableInMCP;
			agent.revision = expectedRevision + 1;
			agent.updatedAt = updatedAt;
		}
		return won;
	}

	/**
	 * Keeps the identity and its personal project named after the agent, as a
	 * person's personal project follows the person. A blank name keeps the last one.
	 */
	private async renameIdentity(
		previous: Pick<Agent, 'name' | 'identityId'> | null,
		name: string,
		ctx: OperationContext,
	) {
		if (!previous || previous.name === name || name.trim() === '') return;
		await this.serviceAccountRepository.rename(previous.identityId, name, ctx);
	}

	/** The project agents among `ids`, archived agents included. */
	async findNamesAndProjectsByIds(
		ids: string[],
		ctx: OperationContext,
	): Promise<Array<ProjectScoped<Pick<Agent, 'id' | 'name' | 'projectId' | 'isArchived'>>>> {
		const agents: Array<Pick<Agent, 'id' | 'name' | 'projectId' | 'isArchived'>> = [];
		// In batches: a collection can have more agents than SQLite allows bound parameters.
		for (const chunk of chunkIds([...new Set(ids)])) {
			agents.push(
				...(await this.managerFor(ctx).find(Agent, {
					where: { id: In(chunk) },
					select: ['id', 'name', 'projectId', 'isArchived'],
				})),
			);
		}
		return agents.filter(isProjectAgent);
	}

	/** The name of each agent among `ids`, in all scopes, archived agents included. */
	async findNamesByIds(
		ids: string[],
		ctx: OperationContext = {},
	): Promise<Array<Pick<Agent, 'id' | 'name'>>> {
		const agents: Array<Pick<Agent, 'id' | 'name'>> = [];
		// In batches: a page of model calls can name more agents than SQLite allows bound parameters.
		for (const chunk of chunkIds([...new Set(ids)])) {
			agents.push(
				...(await this.managerFor(ctx).find(Agent, {
					where: { id: In(chunk) },
					select: ['id', 'name'],
				})),
			);
		}
		return agents;
	}

	/** The project of each agent, to send an update push to the right project. */
	async findProjectIdsByIds(
		ids: string[],
		ctx: OperationContext = {},
	): Promise<Array<ProjectScoped<Pick<Agent, 'id' | 'projectId'>>>> {
		const agents: Array<Pick<Agent, 'id' | 'projectId'>> = [];
		// In batches: a skill can have more followers than SQLite allows bound parameters.
		for (const chunk of chunkIds([...new Set(ids)])) {
			agents.push(
				...(await this.managerFor(ctx).find(Agent, {
					where: { id: In(chunk) },
					select: ['id', 'projectId'],
				})),
			);
		}
		return agents.filter(isProjectAgent);
	}

	async updateDraftSchema(
		agent: Pick<Agent, 'id' | 'schema' | 'updatedAt'>,
		ctx: OperationContext,
	): Promise<void> {
		await this.managerFor(ctx)
			.createQueryBuilder()
			.update(Agent)
			.set({ schema: agent.schema, updatedAt: agent.updatedAt })
			.where('id = :id', { id: agent.id })
			.andWhere(projectScopeUpdateSql)
			.execute();
	}

	/**
	 * Returns up to `limit` published project agents, sorted by id.
	 * For each agent, it lists the vector store providers of the published version. The draft is ignored.
	 * To read the next page, pass the last `agentId` of this page as `afterId`.
	 */
	async findPublishedVectorStoreProvidersPage(
		afterId: string | null,
		limit: number,
	): Promise<PublishedAgentVectorStores[]> {
		const query = this.createQueryBuilder('agent')
			.innerJoin('agent.activeVersion', 'activeVersion')
			.select(['agent.id', 'activeVersion.versionId', 'activeVersion.schema'])
			.where(projectScopeSql)
			.orderBy('agent.id', 'ASC')
			.limit(limit);

		if (afterId) {
			query.andWhere('agent.id > :afterId', { afterId });
		}

		const agents = await query.getMany();

		return agents.map((agent) => ({
			agentId: agent.id,
			vectorStoreProviders: (agent.activeVersion?.schema?.vectorStores ?? []).map(
				(vectorStore) => vectorStore.provider,
			),
		}));
	}

	/**
	 * Returns up to `limit` unarchived project agents, sorted by id.
	 * A published agent counts the vector stores of its published version. An unpublished agent counts those of its draft.
	 * To read the next page, pass the last `agentId` of this page as `afterId`.
	 */
	async findUnarchivedVectorStoreCountsPage(
		afterId: string | null,
		limit: number,
	): Promise<AgentVectorStoreCount[]> {
		const query = this.createQueryBuilder('agent')
			.leftJoin('agent.activeVersion', 'activeVersion')
			.select([
				'agent.id',
				'agent.activeVersionId',
				'agent.schema',
				'activeVersion.versionId',
				'activeVersion.schema',
			])
			.where(projectScopeSql)
			.andWhere('agent.isArchived = :isArchived', { isArchived: false })
			.orderBy('agent.id', 'ASC')
			.limit(limit);

		if (afterId) {
			query.andWhere('agent.id > :afterId', { afterId });
		}

		const agents = await query.getMany();

		return agents.map((agent) => {
			const published = agent.activeVersionId !== null && agent.activeVersionId !== undefined;
			const schema = published ? agent.activeVersion?.schema : agent.schema;

			return {
				agentId: agent.id,
				published,
				vectorStoreCount: schema?.vectorStores?.length ?? 0,
			};
		});
	}
}

/**
 * Keeps only the icon and gradient of the stored config. A stored value that is
 * not valid gets the default, so the response does not carry it.
 */
function toNameAndProject(
	agent: Pick<Agent, 'id' | 'name' | 'projectId' | 'schema'>,
): AgentNameAndProject {
	return {
		id: agent.id,
		name: agent.name,
		projectId: agent.projectId,
		personalisation: resolveAgentPersonalisation(agent.schema?.personalisation),
	};
}

function projectAgentOrNull(agent: Agent | null): ProjectAgent | null {
	return agent && isProjectAgent(agent) ? agent : null;
}
