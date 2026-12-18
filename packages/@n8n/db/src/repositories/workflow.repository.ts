import { GlobalConfig } from '@n8n/config';
import { Service } from '@n8n/di';
<<<<<<< HEAD
import { DataSource, Repository, In, Like, Not, IsNull } from '@n8n/typeorm';
=======
import type { Scope } from '@n8n/permissions';
import { Brackets, DataSource, In, Like, MoreThan, Not, IsNull } from '@n8n/typeorm';
>>>>>>> ae8007d47 (feat(core): Disable or block the Git node with node soft exclude (#47200))
import type {
	SelectQueryBuilder,
	UpdateResult,
	FindOptionsWhere,
	FindOptionsSelect,
	FindManyOptions,
	FindOptionsRelations,
	EntityManager,
} from '@n8n/typeorm';
import chunk from 'lodash/chunk';
import { PROJECT_ROOT } from 'n8n-workflow';

import { FolderRepository } from './folder.repository';
import {
	WebhookEntity,
	TagEntity,
	WorkflowEntity,
	WorkflowTagMapping,
	WorkflowDependency,
} from '../entities';
import type {
	ListQueryDb,
	FolderWithWorkflowAndSubFolderCount,
	ListQuery,
} from '../entities/types-db';
import { buildWorkflowsByNodesQuery } from '../utils/build-workflows-by-nodes-query';
import { isStringArray } from '../utils/is-string-array';
import { TimedQuery } from '../utils/timed-query';
import { withTransaction } from '../utils/transaction';

const ID_QUERY_BATCH_SIZE = 10_000;

type ResourceType = 'folder' | 'workflow';

type WorkflowFolderUnionRow = {
	id: string;
	name: string;
	name_lower?: string;
	resource: ResourceType;
	createdAt: Date;
	updatedAt: Date;
};

export type WorkflowFolderUnionFull = (
	| ListQueryDb.Workflow.Plain
	| ListQueryDb.Workflow.WithSharing
	| FolderWithWorkflowAndSubFolderCount
) & {
	resource: ResourceType;
};

@Service()
export class WorkflowRepository extends Repository<WorkflowEntity> {
	constructor(
		dataSource: DataSource,
		private readonly globalConfig: GlobalConfig,
		private readonly folderRepository: FolderRepository,
	) {
		super(WorkflowEntity, dataSource.manager);
	}

	async get(
		where: FindOptionsWhere<WorkflowEntity>,
		options?: { relations: string[] | FindOptionsRelations<WorkflowEntity> },
	) {
		return await this.findOne({
			where,
			relations: options?.relations,
		});
	}

	async getAllActiveIds() {
		const result = await this.find({
			select: { id: true },
			where: { activeVersionId: Not(IsNull()) },
			relations: { shared: { project: { projectRelations: true } } },
		});

		return result.map(({ id }) => id);
	}

	async getActiveIds({ maxResults }: { maxResults?: number } = {}) {
		const activeWorkflows = await this.find({
			select: ['id'],
			where: { activeVersionId: Not(IsNull()) },
			// 'take' and 'order' are only needed when maxResults is provided:
			...(maxResults ? { take: maxResults, order: { createdAt: 'ASC' } } : {}),
		});
		return activeWorkflows.map((workflow) => workflow.id);
	}

	async getActiveCount() {
		return await this.count({
			where: { activeVersionId: Not(IsNull()) },
		});
	}

	/** Remove every id in `workflowIds` from the `callerIds` allowlist of every other workflow. */
	async removeFromCallerAllowlists(workflowIds: string[], trx?: EntityManager): Promise<void> {
		if (workflowIds.length === 0) return;

		await withTransaction(this.manager, trx, async (tx) => {
			const candidates = await this.findCallerAllowlistCandidates(tx);
			await this.purgeCallerAllowlists(candidates, new Set(workflowIds), tx);
		});
	}

	/** Remove every id that has no workflow row from every `callerIds` allowlist. */
	async removeMissingFromCallerAllowlists(trx?: EntityManager): Promise<void> {
		await withTransaction(this.manager, trx, async (tx) => {
			const candidates = await this.findCallerAllowlistCandidates(tx);
			const namedIds = [
				...new Set(candidates.flatMap((workflow) => this.callerIdEntries(workflow))),
			];

			const existingIds = new Set<string>();
			for (const ids of chunk(namedIds, ID_QUERY_BATCH_SIZE)) {
				const existing = await tx.find(WorkflowEntity, {
					select: ['id'],
					where: { id: In(ids) },
				});
				for (const { id } of existing) existingIds.add(id);
			}

			const missingIds = new Set(namedIds.filter((id) => !existingIds.has(id)));
			if (missingIds.size > 0) await this.purgeCallerAllowlists(candidates, missingIds, tx);
		});
	}

	/** Rewrite the allowlists among `candidates` that name any of `removedIds`, under a row lock. */
	private async purgeCallerAllowlists(
		candidates: WorkflowEntity[],
		removedIds: Set<string>,
		tx: EntityManager,
	): Promise<void> {
		const affected = candidates.filter(
			(workflow) => this.callerIdsWithout(workflow, removedIds) !== undefined,
		);

		for (const workflow of await this.lockCallerAllowlists(affected, tx)) {
			const remaining = this.callerIdsWithout(workflow, removedIds);
			if (remaining !== undefined) await this.writeCallerIds(workflow, remaining, tx);
		}
	}

	/** The non-empty, trimmed entries of the `callerIds` allowlist of `workflow`. */
	private callerIdEntries(workflow: WorkflowEntity): string[] {
		const callerIds = workflow.settings?.callerIds;
		if (typeof callerIds !== 'string') return [];

		return callerIds
			.split(',')
			.map((callerId) => callerId.trim())
			.filter((callerId) => callerId !== '');
	}

	/** The allowlist of `workflow` without `removedIds`, or `undefined` when it names none of them. */
	private callerIdsWithout(workflow: WorkflowEntity, removedIds: Set<string>): string | undefined {
		const entries = this.callerIdEntries(workflow);
		if (!entries.some((callerId) => removedIds.has(callerId))) return undefined;

		return entries.filter((callerId) => !removedIds.has(callerId)).join(',');
	}

	/** Find every workflow that has a `callerIds` allowlist. */
	private async findCallerAllowlistCandidates(tx: EntityManager): Promise<WorkflowEntity[]> {
		// On Postgres, match the raw text rather than extract: the `json` column accepts characters,
		// such as an escaped NUL, that extracting `callerIds` rejects with `unsupported Unicode
		// escape sequence`, which fails the query for every row.
		const hasAllowlist =
			this.globalConfig.database.type === 'postgresdb'
				? 'workflow.settings::text LIKE \'%"callerIds"%\''
				: "JSON_EXTRACT(workflow.settings, '$.callerIds') IS NOT NULL";

		return await tx
			.createQueryBuilder(WorkflowEntity, 'workflow')
			.select(['workflow.id', 'workflow.settings'])
			.where(hasAllowlist)
			.getMany();
	}

	/** Lock `workflows` until the transaction ends and re-read their settings under the lock. */
	private async lockCallerAllowlists(
		workflows: WorkflowEntity[],
		tx: EntityManager,
	): Promise<WorkflowEntity[]> {
		// SQLite serialises writes, so what it read is already current.
		if (this.globalConfig.database.type === 'sqlite') return workflows;

		const locked: WorkflowEntity[] = [];
		for (const ids of chunk(
			workflows.map(({ id }) => id),
			ID_QUERY_BATCH_SIZE,
		)) {
			locked.push(
				...(await tx
					.createQueryBuilder(WorkflowEntity, 'workflow')
					.select(['workflow.id', 'workflow.settings'])
					.where('workflow.id IN (:...ids)', { ids })
					.setLock('pessimistic_write')
					.getMany()),
			);
		}
		return locked;
	}

	/** Store `callerIds` back on one workflow, keeping its other settings. */
	private async writeCallerIds(
		workflow: WorkflowEntity,
		callerIds: string,
		tx: EntityManager,
	): Promise<void> {
		const update = tx
			.createQueryBuilder()
			.update(WorkflowEntity)
			.where('id = :workflowId', { workflowId: workflow.id });

		if (this.globalConfig.database.type === 'postgresdb') {
			// `jsonb_set` rejects characters the `json` column accepts, so rewrite the whole document
			// read under the row lock.
			await update.set({ settings: { ...workflow.settings, callerIds } }).execute();
			return;
		}

		await update
			.set({ settings: () => "JSON_SET(COALESCE(settings, '{}'), '$.callerIds', :callerIds)" })
			.setParameter('callerIds', callerIds)
			.execute();
	}

	async findById(workflowId: string) {
		return await this.findOne({
			where: { id: workflowId },
			relations: { shared: { project: { projectRelations: true } }, activeVersion: true },
		});
	}

<<<<<<< HEAD
	async findByIds(workflowIds: string[], { fields }: { fields?: string[] } = {}) {
		const options: FindManyOptions<WorkflowEntity> = {
=======
	async findForContentUpdate(workflowId: string, ctx: OperationContext) {
		const manager = this.managerFor(ctx);
		const lockRows = manager.connection.options.type === 'postgres' && !!ctx.trx;
		return await manager.findOne(WorkflowEntity, {
			where: { id: workflowId },
			// Allow transfer FK checks while the transfer holds the owner row.
			lock: lockRows ? { mode: 'for_no_key_update' } : undefined,
		});
	}

	async findByIds(
		workflowIds: string[],
		{ fields, ctx = {} }: { fields?: string[]; ctx?: OperationContext } = {},
	) {
		if (workflowIds.length === 0) {
			return [];
		}

		const workflows = new Map<string, WorkflowEntity>();
		for (const chunk of chunkIds(workflowIds)) {
			const options: FindManyOptions<WorkflowEntity> = {
				where: { id: In(chunk) },
			};

			if (fields?.length) {
				options.select = [...new Set(['id', ...fields])] as FindOptionsSelect<WorkflowEntity>;
			}

			for (const workflow of await this.managerFor(ctx).find(WorkflowEntity, options))
				workflows.set(workflow.id, workflow);
		}

		return [...workflows.values()];
	}

	async findManyByAgentToolReferences(
		projectId: string,
		workflowIds: string[],
		legacyWorkflowNames: string[],
	) {
		const where = agentToolReferenceWhere(projectId, workflowIds, legacyWorkflowNames);
		if (where.length === 0) return [];

		return await this.find({
			where,
			// `connections` is needed so `getWorkflowToolIncompatibilityReason` can
			// scope its check to nodes reachable from a supported trigger; without
			// it the backend falls back to scanning every enabled node and
			// disagrees with the frontend picker, which fetches connections.
			// `activeVersionId` tells the publish check whether the workflow is published.
			select: ['id', 'name', 'nodes', 'connections', 'activeVersionId', 'isArchived'],
		});
	}

	/**
	 * Every workflow in the given folders, with its owner sharing. `withNodes` adds the nodes of
	 * the draft and of the published version, for policy checks.
	 */
	async findInFoldersForTransfer(
		folderIds: string[],
		{ withNodes }: { withNodes: boolean },
	): Promise<WorkflowEntity[]> {
		const workflows: WorkflowEntity[] = [];

		for (const chunk of chunkIds(folderIds)) {
			workflows.push(
				...(await this.findWithCollections(
					{
						select: [
							'id',
							'name',
							'activeVersionId',
							...(withNodes ? (['nodes', 'activeVersion'] as const) : []),
						],
						relations: { activeVersion: withNodes },
						where: { parentFolder: { id: In(chunk) } },
					},
					{ shared: { project: true } },
				)),
			);
		}

		return workflows;
	}

	async findOneByAgentToolReference(
		projectId: string,
		reference: { workflowId?: string; workflowName: string },
		options: { withActiveVersion?: boolean; ctx?: OperationContext } = {},
	) {
		const workflowWhere: FindOptionsWhere<WorkflowEntity> =
			reference.workflowId !== undefined
				? { id: reference.workflowId }
				: { name: reference.workflowName };

		return await this.managerFor(options.ctx ?? {}).findOne(WorkflowEntity, {
			where: { ...workflowWhere, shared: { projectId } },
			relations: options.withActiveVersion ? ['shared', 'activeVersion'] : ['shared'],
		});
	}

	/**
	 * Up to `take` workflow ids greater than `afterId`, in ascending order. Keyset paging:
	 * a workflow deleted between two pages does not shift the next page, so no id is skipped.
	 */
	async getIdsAfter(afterId: string | undefined, take: number): Promise<string[]> {
		const workflows = await this.find({
			select: { id: true },
			where: afterId === undefined ? {} : { id: MoreThan(afterId) },
			take,
			order: { id: 'ASC' },
		});

		return workflows.map(({ id }) => id);
	}

	/** The stored draft nodes of a workflow and the id of its live version, for a policy check. */
	async findDraftNodesAndLiveVersionId(
		workflowId: string,
	): Promise<Pick<WorkflowEntity, 'id' | 'nodes' | 'activeVersionId'> | null> {
		return await this.findOne({
			select: { id: true, nodes: true, activeVersionId: true },
			where: { id: workflowId },
		});
	}

	/**
	 * One page of workflows for the hardening rule scan, keyset-paged by id, archived ones
	 * included. With `nodeTypes`, the page holds the workflows whose draft mentions one of them as
	 * text, and the workflows whose published version differs from the draft. It is a text match,
	 * so the caller checks the parsed nodes.
	 */
	async findHardeningScanPage(
		afterId: string | undefined,
		take: number,
		nodeTypes?: string[],
	): Promise<WorkflowEntity[]> {
		const qb = this.createQueryBuilder('workflow')
			.select(['workflow.id', 'workflow.activeVersionId', 'workflow.versionId', 'workflow.nodes'])
			.orderBy('workflow.id', 'ASC')
			.limit(take);

		if (afterId !== undefined) qb.andWhere('workflow.id > :afterId', { afterId });

		if (nodeTypes && nodeTypes.length > 0) {
			const nodesText =
				this.globalConfig.database.type === 'postgresdb'
					? 'CAST(workflow.nodes AS TEXT)'
					: 'workflow.nodes';
			qb.andWhere(
				new Brackets((sub) => {
					nodeTypes.forEach((nodeType, index) => {
						sub.orWhere(`${nodesText} LIKE :nodeType${index}`, {
							[`nodeType${index}`]: `%${nodeType}%`,
						});
					});
					sub.orWhere(
						'workflow.activeVersionId IS NOT NULL AND workflow.activeVersionId <> workflow.versionId',
					);
				}),
			);
		}

		return await qb.getMany();
	}

	/**
	 * One page of workflows for the migration report scan, keyset-paged like `getIdsAfter`.
	 * It returns only the fields the scan rules and the report read.
	 */
	async findMigrationScanPage(
		afterId: string | undefined,
		take: number,
	): Promise<WorkflowEntity[]> {
		return await this.find({
			select: MIGRATION_SCAN_FIELDS,
			where: afterId === undefined ? {} : { id: MoreThan(afterId) },
			take,
			order: { id: 'ASC' },
		});
	}

	/**
	 * One page of unarchived workflows for the engine v2 eligibility report, keyset-paged like
	 * `getIdsAfter`. It returns the draft only.
	 */
	async findEngineEligibilityScanPage(
		afterId: string | undefined,
		take: number,
	): Promise<WorkflowEntity[]> {
		return await this.find({
			select: ['id', 'nodes', 'connections', 'settings'],
			where:
				afterId === undefined
					? { isArchived: false }
					: { isArchived: false, id: MoreThan(afterId) },
			take,
			order: { id: 'ASC' },
		});
	}

	/** One workflow with the fields of `findMigrationScanPage`, for a re-check after a save. */
	async findMigrationScanWorkflow(workflowId: string): Promise<WorkflowEntity | null> {
		return await this.findOne({ select: MIGRATION_SCAN_FIELDS, where: { id: workflowId } });
	}

	/** `workflowIds` limits the count to those workflows; `undefined` counts all. */
	async countUnarchived(workflowIds?: string[]): Promise<number> {
		if (workflowIds === undefined) return await this.count({ where: { isArchived: false } });

		let total = 0;
		for (const chunk of chunkIds(workflowIds)) {
			total += await this.count({ where: { id: In(chunk), isArchived: false } });
		}
		return total;
	}

	/** The subset of `workflowIds` that still exists, in no particular order. */
	async findExistingIds(workflowIds: string[], ctx: OperationContext = {}): Promise<string[]> {
		if (workflowIds.length === 0) return [];

		const workflows = await this.managerFor(ctx).find(WorkflowEntity, {
			select: { id: true },
>>>>>>> ae8007d47 (feat(core): Disable or block the Git node with node soft exclude (#47200))
			where: { id: In(workflowIds) },
		};

		if (fields?.length) options.select = fields as FindOptionsSelect<WorkflowEntity>;

		return await this.find(options);
	}

	async getActiveTriggerCount() {
		const totalTriggerCount = await this.sum('triggerCount', {
			activeVersionId: Not(IsNull()),
		});
		return totalTriggerCount ?? 0;
	}

	async updateWorkflowTriggerCount(id: string, triggerCount: number): Promise<UpdateResult> {
		const qb = this.createQueryBuilder('workflow');
		const dbType = this.globalConfig.database.type;
		return await qb
			.update()
			.set({
				triggerCount,
				updatedAt: () => {
					if (['mysqldb', 'mariadb'].includes(dbType)) {
						return 'updatedAt';
					}
					return '"updatedAt"';
				},
			})
			.where('id = :id', { id })
			.execute();
	}

	async getWorkflowsWithEvaluationCount() {
		// Count workflows having test runs
		const totalWorkflowCount = await this.createQueryBuilder('workflow')
			.innerJoin('workflow.testRuns', 'testrun')
			.distinct(true)
			.getCount();

		return totalWorkflowCount ?? 0;
	}

	private buildBaseUnionQuery(workflowIds: string[], options: ListQuery.Options = {}) {
		// Common fields for both folders and workflows
		const commonFields = {
			createdAt: true,
			updatedAt: true,
			id: true,
			name: true,
		} as const;

		// Transform `query` => `name` for folder repository
		const folderFilter = options.filter ? { ...options.filter } : undefined;
		if (folderFilter?.query) {
			folderFilter.name = folderFilter.query;
		}

		const folderQueryParameters: ListQuery.Options = {
			select: commonFields,
			filter: folderFilter,
		};

		const workflowQueryParameters: ListQuery.Options = {
			select: {
				...commonFields,
				description: true,
				// For some reason the order of updatedAt and createdAt here is load-bearing
				// and the generated sql queries below risk switching up the order otherwise
				// depending on whether this code is called for a project or the overview
				// A proper fix would sort the columnNames here and in the folder and workflow queries
				// but that risks breaking other use cases
				// https://linear.app/n8n/issue/ADO-4376/tech-debt-investigate-and-fix-root-cause-of-incorrect-sql-column
				updatedAt: true,
				createdAt: true,
				id: true,
				name: true,
			},
			filter: options.filter,
		};

		// For union, we need to have the same columns, so add NULL as description for folders
		const columnNames = [...Object.keys(workflowQueryParameters.select ?? {}), 'resource'];

		const [sortByColumn, sortByDirection] = this.parseSortingParams(
			options.sortBy ?? 'updatedAt:asc',
		);

		const foldersQuery = this.folderRepository
			.getManyQuery(folderQueryParameters)
			.addSelect('NULL', 'description') // Add NULL for description in folders
			.addSelect("'folder'", 'resource');

		const workflowsQuery = this.getManyQuery(workflowIds, workflowQueryParameters).addSelect(
			"'workflow'",
			'resource',
		);

		const qb = this.manager.createQueryBuilder();

		return {
			baseQuery: qb
				.createQueryBuilder()
				.addCommonTableExpression(foldersQuery, 'FOLDERS_QUERY', { columnNames })
				.addCommonTableExpression(workflowsQuery, 'WORKFLOWS_QUERY', { columnNames })
				.addCommonTableExpression(
					`SELECT * FROM ${qb.escape('FOLDERS_QUERY')} UNION ALL SELECT * FROM ${qb.escape('WORKFLOWS_QUERY')}`,
					'RESULT_QUERY',
				),
			sortByColumn,
			sortByDirection,
		};
	}

	async getWorkflowsAndFoldersUnion(workflowIds: string[], options: ListQuery.Options = {}) {
		const { baseQuery, sortByColumn, sortByDirection } = this.buildBaseUnionQuery(
			workflowIds,
			options,
		);

		const query = this.buildUnionQuery(baseQuery, {
			sortByColumn,
			sortByDirection,
			pagination: {
				take: options.take,
				skip: options.skip ?? 0,
			},
		});

		const workflowsAndFolders = await query.getRawMany<WorkflowFolderUnionRow>();
		return this.removeNameLowerFromResults(workflowsAndFolders);
	}

	private buildUnionQuery(
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		baseQuery: SelectQueryBuilder<any>,
		options: {
			sortByColumn: string;
			sortByDirection: 'ASC' | 'DESC';
			pagination: {
				take?: number;
				skip: number;
			};
		},
	) {
		const query = baseQuery
			.select(`${baseQuery.escape('RESULT')}.*`)
			.from('RESULT_QUERY', 'RESULT');

		this.applySortingToUnionQuery(query, baseQuery, options);
		this.applyPaginationToUnionQuery(query, options.pagination);

		return query;
	}

	private applySortingToUnionQuery(
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		query: SelectQueryBuilder<any>,
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		baseQuery: SelectQueryBuilder<any>,
		options: { sortByColumn: string; sortByDirection: 'ASC' | 'DESC' },
	) {
		const { sortByColumn, sortByDirection } = options;

		const resultTableEscaped = baseQuery.escape('RESULT');
		const nameColumnEscaped = baseQuery.escape('name');
		const resourceColumnEscaped = baseQuery.escape('resource');
		const sortByColumnEscaped = baseQuery.escape(sortByColumn);

		// Guarantee folders show up first
		query.orderBy(`${resultTableEscaped}.${resourceColumnEscaped}`, 'ASC');

		if (sortByColumn === 'name') {
			query
				.addSelect(`LOWER(${resultTableEscaped}.${nameColumnEscaped})`, 'name_lower')
				.addOrderBy('name_lower', sortByDirection);
		} else {
			query.addOrderBy(`${resultTableEscaped}.${sortByColumnEscaped}`, sortByDirection);
		}
	}

	private applyPaginationToUnionQuery(
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		query: SelectQueryBuilder<any>,
		pagination: { take?: number; skip: number },
	) {
		if (pagination.take) {
			query.take(pagination.take);
		}
		query.skip(pagination.skip);
	}

	private removeNameLowerFromResults(results: WorkflowFolderUnionRow[]) {
		return results.map(({ name_lower, ...rest }) => rest);
	}

	async getWorkflowsAndFoldersCount(workflowIds: string[], options: ListQuery.Options = {}) {
		const { skip, take, ...baseQueryParameters } = options;

		const { baseQuery } = this.buildBaseUnionQuery(workflowIds, baseQueryParameters);

		const response = await baseQuery
			.select(`COUNT(DISTINCT ${baseQuery.escape('RESULT')}.${baseQuery.escape('id')})`, 'count')
			.from('RESULT_QUERY', 'RESULT')
			.select('COUNT(*)', 'count')
			.getRawOne<{ count: number | string }>();

		return Number(response?.count) || 0;
	}

	async getWorkflowsAndFoldersWithCount(workflowIds: string[], options: ListQuery.Options = {}) {
		if (
			options.filter?.parentFolderId &&
			typeof options.filter?.parentFolderId === 'string' &&
			options.filter.parentFolderId !== PROJECT_ROOT &&
			typeof options.filter?.projectId === 'string' &&
			options.filter.query
		) {
			const folderIds = await this.folderRepository.getAllFolderIdsInHierarchy(
				options.filter.parentFolderId,
				options.filter.projectId,
			);

			options.filter.parentFolderIds = [options.filter.parentFolderId, ...folderIds];
			options.filter.folderIds = folderIds;
			delete options.filter.parentFolderId;
		}

		const [workflowsAndFolders, count] = await Promise.all([
			this.getWorkflowsAndFoldersUnion(workflowIds, options),
			this.getWorkflowsAndFoldersCount(workflowIds, options),
		]);

		const isArchived =
			typeof options.filter?.isArchived === 'boolean' ? options.filter.isArchived : undefined;

		const { workflows, folders } = await this.fetchExtraData(workflowsAndFolders, isArchived);

		const enrichedWorkflowsAndFolders = this.enrichDataWithExtras(workflowsAndFolders, {
			workflows,
			folders,
		});

		return [enrichedWorkflowsAndFolders, count] as const;
	}

	async getAllWorkflowIdsInHierarchy(folderId: string, projectId: string): Promise<string[]> {
		const subFolderIds = await this.folderRepository.getAllFolderIdsInHierarchy(
			folderId,
			projectId,
		);

		const query = this.createQueryBuilder('workflow');

		this.applySelect(query, { id: true });
		this.applyParentFolderFilter(query, { parentFolderIds: [folderId, ...subFolderIds] });

		const workflowIds = (await query.getMany()).map((workflow) => workflow.id);

		return workflowIds;
	}

	private getFolderIds(workflowsAndFolders: WorkflowFolderUnionRow[]) {
		return workflowsAndFolders.filter((item) => item.resource === 'folder').map((item) => item.id);
	}

	private getWorkflowsIds(workflowsAndFolders: WorkflowFolderUnionRow[]) {
		return workflowsAndFolders
			.filter((item) => item.resource === 'workflow')
			.map((item) => item.id);
	}

	private async fetchExtraData(
		workflowsAndFolders: WorkflowFolderUnionRow[],
		isArchived?: boolean,
	) {
		const workflowIds = this.getWorkflowsIds(workflowsAndFolders);
		const folderIds = this.getFolderIds(workflowsAndFolders);

		const [workflows, folders] = await Promise.all([
			this.getMany(workflowIds),
			this.folderRepository.getMany({ filter: { folderIds, isArchived } }),
		]);

		return { workflows, folders };
	}

	private enrichDataWithExtras(
		baseData: WorkflowFolderUnionRow[],
		extraData: {
			workflows: ListQueryDb.Workflow.WithSharing[] | ListQueryDb.Workflow.Plain[];
			folders: FolderWithWorkflowAndSubFolderCount[];
		},
	): WorkflowFolderUnionFull[] {
		const workflowsMap = new Map(extraData.workflows.map((workflow) => [workflow.id, workflow]));
		const foldersMap = new Map(extraData.folders.map((folder) => [folder.id, folder]));

		return baseData.map((item) => {
			const lookupMap = item.resource === 'folder' ? foldersMap : workflowsMap;
			const extraItem = lookupMap.get(item.id);

			return extraItem ? { ...item, ...extraItem } : item;
		});
	}

	@TimedQuery()
	async getMany(workflowIds: string[], options: ListQuery.Options = {}) {
		if (workflowIds.length === 0) {
			return [];
		}

		const query = this.getManyQuery(workflowIds, options);

		const workflows = (await query.getMany()) as
			| ListQueryDb.Workflow.Plain[]
			| ListQueryDb.Workflow.WithSharing[];

		return workflows;
	}

	async getManyAndCount(sharedWorkflowIds: string[], options: ListQuery.Options = {}) {
		if (sharedWorkflowIds.length === 0) {
			return { workflows: [], count: 0 };
		}

		const query = this.getManyQuery(sharedWorkflowIds, options);

		const [workflows, count] = (await query.getManyAndCount()) as [
			ListQueryDb.Workflow.Plain[] | ListQueryDb.Workflow.WithSharing[],
			number,
		];

		return { workflows, count };
	}

	getManyQuery(workflowIds: string[], options: ListQuery.Options = {}) {
		const qb = this.createBaseQuery(workflowIds);

		this.applyFilters(qb, options.filter);
		this.applySelect(qb, options.select);
		this.applyRelations(qb, options.select);
		this.applySorting(qb, options.sortBy);
		this.applyPagination(qb, options);

		return qb;
	}

	private createBaseQuery(workflowIds: string[]): SelectQueryBuilder<WorkflowEntity> {
		return this.createQueryBuilder('workflow').where('workflow.id IN (:...workflowIds)', {
			/*
			 * If workflowIds is empty, add a dummy value to prevent an error
			 * when using the IN operator with an empty array.
			 */
			workflowIds: !workflowIds.length ? [''] : workflowIds,
		});
	}

	private applyFilters(
		qb: SelectQueryBuilder<WorkflowEntity>,
		filter?: ListQuery.Options['filter'],
	): void {
		this.applyNameFilter(qb, filter);
		this.applyActiveFilter(qb, filter);
		this.applyIsArchivedFilter(qb, filter);
		this.applyTagsFilter(qb, filter);
		this.applyProjectFilter(qb, filter);
		this.applyParentFolderFilter(qb, filter);
		this.applyNodeTypesFilter(qb, filter);
		this.applyAvailableInMCPFilter(qb, filter);
	}

	private applyAvailableInMCPFilter(
		qb: SelectQueryBuilder<WorkflowEntity>,
		filter: ListQuery.Options['filter'],
	): void {
		if (typeof filter?.availableInMCP === 'boolean') {
			const dbType = this.globalConfig.database.type;

			if (['postgresdb'].includes(dbType)) {
				qb.andWhere("workflow.settings ->> 'availableInMCP' = :availableInMCP", {
					availableInMCP: filter.availableInMCP.toString(),
				});
			} else if (['mysqldb', 'mariadb'].includes(dbType)) {
				qb.andWhere("JSON_EXTRACT(workflow.settings, '$.availableInMCP') = :availableInMCP", {
					availableInMCP: filter.availableInMCP,
				});
			} else if (dbType === 'sqlite') {
				qb.andWhere("JSON_EXTRACT(workflow.settings, '$.availableInMCP') = :availableInMCP", {
					availableInMCP: filter.availableInMCP ? 1 : 0, // SQLite stores booleans as 0/1
				});
			}
		}
	}

	/**
	 * Parses and normalizes the search query into individual words
	 */
	private parseSearchWords(searchValue: unknown): string[] {
		if (typeof searchValue !== 'string' || searchValue === '') {
			return [];
		}

		return searchValue
			.toLowerCase()
			.split(/\s+/)
			.filter((word) => word.length > 0);
	}

	/**
	 * Returns the database-specific SQL expression to concatenate workflow name and description
	 */
	private getFieldConcatExpression(): string {
		const dbType = this.globalConfig.database.type;

		return dbType === 'sqlite'
			? "LOWER(workflow.name || ' ' || COALESCE(workflow.description, ''))"
			: "LOWER(CONCAT(workflow.name, ' ', COALESCE(workflow.description, '')))";
	}

	/**
	 * Builds search conditions and parameters for matching any of the search words
	 */
	private buildSearchConditions(searchWords: string[]): {
		conditions: string[];
		parameters: Record<string, string>;
	} {
		const concatExpression = this.getFieldConcatExpression();

		const conditions = searchWords.map((_, index) => {
			return `${concatExpression} LIKE :searchWord${index}`;
		});

		const parameters: Record<string, string> = {};
		searchWords.forEach((word, index) => {
			parameters[`searchWord${index}`] = `%${word}%`;
		});

		return { conditions, parameters };
	}

	/**
	 * Applies a name or description filter to the query builder.
	 * We are supporting searching by multiple words, where any of the words can match
	 */
	private applyNameFilter(
		qb: SelectQueryBuilder<WorkflowEntity>,
		filter: ListQuery.Options['filter'],
	): void {
		const searchWords = this.parseSearchWords(filter?.query);

		if (searchWords.length > 0) {
			const { conditions, parameters } = this.buildSearchConditions(searchWords);
			qb.andWhere(`(${conditions.join(' OR ')})`, parameters);
		}
	}

	private applyParentFolderFilter(
		qb: SelectQueryBuilder<WorkflowEntity>,
		filter: ListQuery.Options['filter'],
	): void {
		if (filter?.parentFolderId === PROJECT_ROOT) {
			qb.andWhere('workflow.parentFolderId IS NULL');
		} else if (filter?.parentFolderId) {
			qb.andWhere('workflow.parentFolderId = :parentFolderId', {
				parentFolderId: filter.parentFolderId,
			});
		} else if (
			filter?.parentFolderIds &&
			Array.isArray(filter.parentFolderIds) &&
			filter.parentFolderIds.length > 0
		) {
			qb.andWhere('workflow.parentFolderId IN (:...parentFolderIds)', {
				parentFolderIds: filter.parentFolderIds,
			});
		}
	}

	private applyActiveFilter(
		qb: SelectQueryBuilder<WorkflowEntity>,
		filter: ListQuery.Options['filter'],
	): void {
		if (typeof filter?.active === 'boolean') {
			if (filter.active) {
				qb.andWhere('workflow.activeVersionId IS NOT NULL');
			} else {
				qb.andWhere('workflow.activeVersionId IS NULL');
			}
		}
	}

	private applyIsArchivedFilter(
		qb: SelectQueryBuilder<WorkflowEntity>,
		filter: ListQuery.Options['filter'],
	): void {
		if (typeof filter?.isArchived === 'boolean') {
			qb.andWhere('workflow.isArchived = :isArchived', { isArchived: filter.isArchived });
		}
	}

	private applyTagsFilter(
		qb: SelectQueryBuilder<WorkflowEntity>,
		filter: ListQuery.Options['filter'],
	): void {
		if (isStringArray(filter?.tags) && filter.tags.length > 0) {
			const subQuery = qb
				.subQuery()
				.select('wt.workflowId')
				.from(WorkflowTagMapping, 'wt')
				.innerJoin(TagEntity, 'filter_tags', 'filter_tags.id = wt.tagId')
				.where('filter_tags.name IN (:...tagNames)', { tagNames: filter.tags })
				.groupBy('wt.workflowId')
				.having('COUNT(DISTINCT filter_tags.name) = :tagCount', { tagCount: filter.tags.length });

			qb.andWhere(`workflow.id IN (${subQuery.getQuery()})`).setParameters({
				tagNames: filter.tags,
				tagCount: filter.tags.length,
			});
		}
	}

	private applyProjectFilter(
		qb: SelectQueryBuilder<WorkflowEntity>,
		filter: ListQuery.Options['filter'],
	): void {
		if (typeof filter?.projectId === 'string' && filter.projectId !== '') {
			qb.innerJoin('workflow.shared', 'shared').andWhere('shared.projectId = :projectId', {
				projectId: filter.projectId,
			});
		}
	}

	private applyNodeTypesFilter(
		qb: SelectQueryBuilder<WorkflowEntity>,
		filter: ListQuery.Options['filter'],
	): void {
		const nodeTypes = isStringArray(filter?.nodeTypes) ? filter.nodeTypes : [];

		if (!nodeTypes.length) return;

		const { whereClause, parameters } = buildWorkflowsByNodesQuery(
			nodeTypes,
			this.globalConfig.database.type,
		);

		qb.andWhere(whereClause, parameters);
	}

	private applyOwnedByRelation(qb: SelectQueryBuilder<WorkflowEntity>): void {
		// Check if 'shared' join already exists from project filter
		if (!qb.expressionMap.aliases.find((alias) => alias.name === 'shared')) {
			qb.leftJoin('workflow.shared', 'shared');
		}

		// Add the necessary selects
		qb.addSelect([
			'shared.role',
			'shared.createdAt',
			'shared.updatedAt',
			'shared.workflowId',
			'shared.projectId',
		])
			.leftJoin('shared.project', 'project')
			.addSelect([
				'project.id',
				'project.name',
				'project.type',
				'project.icon',
				'project.createdAt',
				'project.updatedAt',
			]);
	}

	private applySelect(
		qb: SelectQueryBuilder<WorkflowEntity>,
		select?: Record<string, boolean>,
	): void {
		if (!select) {
			// Instead of selecting id first and then adding more fields,
			// select all fields at once
			qb.select([
				'workflow.id',
				'workflow.name',
				'workflow.active',
				'workflow.isArchived',
				'workflow.createdAt',
				'workflow.updatedAt',
				'workflow.versionId',
				'workflow.activeVersionId',
				'workflow.settings',
				'workflow.description',
			]);
			return;
		}

		// For custom select, still start with ID but don't add it again
		const fieldsToSelect = ['workflow.id'];

		// Handle special fields separately
		const regularFields = Object.entries(select).filter(
			([field]) => !['ownedBy', 'tags', 'parentFolder', 'activeVersion'].includes(field),
		);

		// Add regular fields
		regularFields.forEach(([field, include]) => {
			if (include && field !== 'id') {
				// Skip id since we already added it
				fieldsToSelect.push(`workflow.${field}`);
			}
		});

		qb.select(fieldsToSelect);
	}

	private applyRelations(
		qb: SelectQueryBuilder<WorkflowEntity>,
		select?: Record<string, boolean>,
	): void {
		const areTagsEnabled = !this.globalConfig.tags.disabled;
		const isDefaultSelect = select === undefined;
		const areTagsRequested = isDefaultSelect || select?.tags;
		const isOwnedByIncluded = isDefaultSelect || select?.ownedBy;
		const isParentFolderIncluded = isDefaultSelect || select?.parentFolder;
		const isActiveVersionIncluded = select?.activeVersion;

		if (isParentFolderIncluded) {
			qb.leftJoin('workflow.parentFolder', 'parentFolder').addSelect([
				'parentFolder.id',
				'parentFolder.name',
				'parentFolder.parentFolderId',
			]);
		}

		if (areTagsEnabled && areTagsRequested) {
			this.applyTagsRelation(qb);
		}

		if (isOwnedByIncluded) {
			this.applyOwnedByRelation(qb);
		}

		if (isActiveVersionIncluded) {
			this.applyActiveVersionRelation(qb);
		}
	}

	private applyActiveVersionRelation(qb: SelectQueryBuilder<WorkflowEntity>): void {
		qb.leftJoin('workflow.activeVersion', 'activeVersion').addSelect([
			'activeVersion.versionId',
			'activeVersion.nodes',
			'activeVersion.connections',
		]);
	}

	private applyTagsRelation(qb: SelectQueryBuilder<WorkflowEntity>): void {
		qb.leftJoin('workflow.tags', 'tags')
			.addSelect(['tags.id', 'tags.name'])
			.addOrderBy('tags.createdAt', 'ASC');
	}

	private applySorting(qb: SelectQueryBuilder<WorkflowEntity>, sortBy?: string): void {
		if (!sortBy) {
			qb.orderBy('workflow.updatedAt', 'ASC');
			return;
		}

		const [column, direction] = this.parseSortingParams(sortBy);
		this.applySortingByColumn(qb, column, direction);
	}

	private parseSortingParams(sortBy: string): [string, 'ASC' | 'DESC'] {
		const [column, order] = sortBy.split(':');
		return [column, order.toUpperCase() as 'ASC' | 'DESC'];
	}

	private applySortingByColumn(
		qb: SelectQueryBuilder<WorkflowEntity>,
		column: string,
		direction: 'ASC' | 'DESC',
	): void {
		if (column === 'name') {
			qb.addSelect('LOWER(workflow.name)', 'workflow_name_lower').orderBy(
				'workflow_name_lower',
				direction,
			);
			return;
		}

		qb.orderBy(`workflow.${column}`, direction);
	}

	private applyPagination(
		qb: SelectQueryBuilder<WorkflowEntity>,
		options: ListQuery.Options,
	): void {
		if (options?.take) {
			qb.skip(options.skip ?? 0).take(options.take);
		}
	}

	async findStartingWith(workflowName: string): Promise<Array<{ name: string }>> {
		return await this.find({
			select: ['name'],
			where: { name: Like(`${workflowName}%`) },
		});
	}

	async findIn(workflowIds: string[]) {
		return await this.find({
			select: ['id', 'name'],
			where: { id: In(workflowIds) },
		});
	}

	async findWebhookBasedActiveWorkflows() {
		return await (this.createQueryBuilder('workflow')
			.select('DISTINCT workflow.id, workflow.name')
			.innerJoin(WebhookEntity, 'webhook_entity', 'workflow.id = webhook_entity.workflowId')
			.execute() as Promise<Array<{ id: string; name: string }>>);
	}

	async updateActiveState(workflowId: string, newState: boolean) {
		if (newState) {
			return await this.createQueryBuilder()
				.update(WorkflowEntity)
				.set({
					activeVersionId: () => 'versionId',
					active: true,
				})
				.where('id = :workflowId', { workflowId })
				.execute();
		} else {
			return await this.update({ id: workflowId }, { active: false, activeVersionId: null });
		}
	}

	async deactivateAll() {
		return await this.update(
			{ activeVersionId: Not(IsNull()) },
			{ active: false, activeVersionId: null },
		);
	}

	// We're planning to remove this command in V2, so for now set activeVersion to the current version
	async activateAll() {
		await this.manager
			.createQueryBuilder()
			.update(WorkflowEntity)
			.set({
				active: true,
				activeVersionId: () => 'versionId',
			})
			.where('activeVersionId IS NULL')
			.execute();
	}

	async findByActiveState(activeState: boolean) {
		return await this.findBy({ activeVersionId: activeState ? Not(IsNull()) : IsNull() });
	}

	async moveAllToFolder(fromFolderId: string, toFolderId: string, tx: EntityManager) {
		await tx.update(
			WorkflowEntity,
			{ parentFolder: { id: fromFolderId } },
			{
				parentFolder:
					toFolderId === PROJECT_ROOT
						? null
						: {
								id: toFolderId,
							},
			},
		);
	}

	async moveToFolder(workflowIds: string[], toFolderId: string) {
		await this.update(
			{ id: In(workflowIds) },
			{ parentFolder: toFolderId === PROJECT_ROOT ? null : { id: toFolderId } },
		);
	}

	async findWorkflowsWithNodeType(nodeTypes: string[], includeNodes: boolean = false) {
		if (!nodeTypes?.length) return [];

		const qb = this.createQueryBuilder('workflow');

		const { whereClause, parameters } = buildWorkflowsByNodesQuery(
			nodeTypes,
			this.globalConfig.database.type,
		);

		const workflows: Array<
			Pick<WorkflowEntity, 'id' | 'name' | 'active' | 'activeVersionId'> &
				Partial<Pick<WorkflowEntity, 'nodes'>>
		> = await qb
			.select([
				'workflow.id',
				'workflow.name',
				'workflow.active',
				'workflow.activeVersionId',
				...(includeNodes ? ['workflow.nodes'] : []),
			])
			.where(whereClause, parameters)
			.getMany();

		return workflows;
	}

	/**
	 * Find workflows that need indexing - either unindexed (no entries in workflow_dependency)
	 * or outdated (versionCounter > workflowVersionId in workflow_dependency).
	 *
	 * NOTE: we use a simple batch limit instead of proper pagination because we use this
	 * method to retrieve workflows and then index them immediately - so they won't be returned
	 * again in the next call anyway.
	 *
	 */
	async findWorkflowsNeedingIndexing(batchSize?: number): Promise<WorkflowEntity[]> {
		const qb = this.createQueryBuilder('workflow');
		const workflowIdAlias = 'workflowId';
		const maxVersionIdAlias = 'maxVersionId';
		const depAlias = 'dep';

		qb.leftJoin(
			(subQuery) => {
				return subQuery
					.select('wd.workflowId', workflowIdAlias)
					.addSelect('MAX(wd.workflowVersionId)', maxVersionIdAlias)
					.from(WorkflowDependency, 'wd')
					.groupBy('wd.workflowId');
			},
			depAlias,
			`workflow.id = ${qb.escape(depAlias)}.${qb.escape(workflowIdAlias)}`,
		);

		// Include workflows that are either:
		// 1. Unindexed (no dependency entries exist)
		// 2. Outdated (workflow version is newer than indexed version)
		qb.where(`${qb.escape(depAlias)}.${qb.escape(workflowIdAlias)} IS NULL`).orWhere(
			`workflow.versionCounter > ${qb.escape(depAlias)}.${qb.escape(maxVersionIdAlias)}`,
		);
		if (batchSize) {
			qb.limit(batchSize);
		}

		return await qb.getMany();
	}
}
