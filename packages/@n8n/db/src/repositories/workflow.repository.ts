import { generateNanoId } from '@n8n/utils/generate-nano-id';
import { randomUUID } from 'node:crypto';
import { GlobalConfig } from '@n8n/config';
import {
	assertClearedFor,
	type PolicyCleared,
	workflowContentSubject,
	workflowSubject,
} from '@n8n/decorators';
import { Service } from '@n8n/di';
import type { Scope } from '@n8n/permissions';
import { Brackets, DataSource, In, Like, MoreThan, Not, IsNull } from '@n8n/typeorm';
import type {
	SelectQueryBuilder,
	UpdateResult,
	FindOptionsWhere,
	FindOptionsSelect,
	FindManyOptions,
	FindOptionsRelations,
	EntityManager,
} from '@n8n/typeorm';
import type { QueryDeepPartialEntity } from '@n8n/typeorm/query-builder/QueryPartialEntity';
import { PROJECT_ROOT, type IWorkflowSettings, type WorkflowEngineType } from 'n8n-workflow';
import { ConflictError, NotFoundError, UnexpectedError, UserError } from '@n8n/errors';

import type { ActivityProjectScope } from './activity-event.repository';
import { BaseRepository } from './base-repository';
import { FolderRepository } from './folder.repository';
import { SharedWorkflowRepository, type WorkflowImportAccess } from './shared-workflow.repository';
import { runWorkflowContentWrite } from './workflow-content-write-context';
import {
	WebhookEntity,
	TagEntity,
	WorkflowEntity,
	WorkflowHistory,
	WorkflowTagMapping,
	WorkflowDependency,
	WORKFLOW_DEPENDENCY_INDEX_VERSION,
	User,
	Project,
} from '../entities';
import { SharedWorkflow } from '../entities/shared-workflow';
import type {
	ListQueryDb,
	FolderWithWorkflowAndSubFolderCount,
	ListQuery,
} from '../entities/types-db';
import { type OperationContext, TransactionRunner } from '../services/transaction';
import { applyWorkflowBooleanSettingFilter } from '../utils/apply-workflow-boolean-setting-filter';
import { chunkIds } from '../utils/chunk-ids';
import {
	applyCustomFieldsFilter,
	isCustomFieldsFilter,
} from '../utils/custom-field-value-subquery';
import { escapeLike, LIKE_ESCAPE_CLAUSE } from '../utils/escape-like';
import { isStringArray } from '../utils/is-string-array';
import { parseListQuerySortBy } from '../utils/list-query-sort';
import { TimedQuery } from '../utils/timed-query';
import {
	getWithWorkflowCollections,
	joinsSeveralRows,
	splitWorkflowRelations,
	type WorkflowCollections,
} from '../utils/workflow-collections';

export type WorkflowIdsQuery = { query: string; parameters: Record<string, unknown> };

/** How the workflow list limits the workflows to the ones that the user can see. */
export type WorkflowSharingOptions = {
	scopes?: Scope[];
	projectRoles?: string[];
	workflowRoles?: string[];
	isPersonalProject?: boolean;
	personalProjectOwnerId?: string;
	onlySharedWithMe?: boolean;
};

export type WorkflowCountByEngine = Record<'total' | 'active', Record<WorkflowEngineType, number>>;

/** Postgres returns `COUNT` and `SUM` as strings. */
type WorkflowCountRow = Record<'total' | 'totalV2' | 'active' | 'activeV2', number | string>;

// oxlint-disable-next-line typescript/no-deprecated - Waiting for debt to be payed
type WorkflowListQueryOptions = ListQuery.Options & {
	workflowIdsIn?: WorkflowIdsQuery | null;
};

type ResourceType = 'folder' | 'workflow';

/**
 * An import payload the clearance can bind to: `nodes` is what the subject hashes, and `id` is
 * concrete rather than the function form a `QueryDeepPartialEntity` would otherwise allow.
 */
type UpsertableWorkflowContent = QueryDeepPartialEntity<WorkflowEntity> &
	Pick<WorkflowEntity, 'nodes'> & { id?: string };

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

type WorkflowListResult = {
	workflows: ListQueryDb.Workflow.Plain[] | ListQueryDb.Workflow.WithSharing[];
	count: number;
};

/**
 * The workflows an agent's workflow tools refer to: refs by id, legacy refs by
 * name, both inside the agent's project. Shared by the runtime lookup and the
 * agent dependency index, so the two cannot resolve a reference differently.
 */
export function agentToolReferenceWhere(
	projectId: string,
	workflowIds: string[],
	legacyWorkflowNames: string[],
	crossProjectCallableIds: string[] = [],
): Array<FindOptionsWhere<WorkflowEntity>> {
	const where: Array<FindOptionsWhere<WorkflowEntity>> = [];
	if (workflowIds.length > 0) {
		where.push({ id: In(workflowIds), shared: { projectId } });
	}
	if (legacyWorkflowNames.length > 0) {
		where.push({ name: In(legacyWorkflowNames), shared: { projectId } });
	}
	if (crossProjectCallableIds.length > 0) {
		// Workflows callable from other projects, allowed by policy.
		where.push({ id: In(crossProjectCallableIds) });
	}
	return where;
}

/** The fields the migration report scan rules and the report read. */
const MIGRATION_SCAN_FIELDS: Array<keyof WorkflowEntity> = [
	'id',
	'name',
	'active',
	'activeVersionId',
	'versionId',
	'nodes',
	'updatedAt',
];

@Service()
export class WorkflowRepository extends BaseRepository<WorkflowEntity> {
	constructor(
		dataSource: DataSource,
		private readonly globalConfig: GlobalConfig,
		private readonly folderRepository: FolderRepository,
		private readonly sharedWorkflowRepository: SharedWorkflowRepository,
		transactionRunner: TransactionRunner,
	) {
		super(WorkflowEntity, dataSource.manager, transactionRunner);
	}

	/**
	 * The most recently worked-on non-archived workflows in these projects, newest first, with the
	 * total in scope.
	 *
	 * For telling an agent what already exists here. An event log cannot answer that: a workflow
	 * nobody has run or edited lately produces no events at all, so it is invisible to a feed while
	 * being exactly the work somebody might want picked up.
	 */
	async findRecentForProjects(
		projectIds: ActivityProjectScope,
		limit: number,
		options: { mcpVisibleOnly?: boolean } = {},
	): Promise<{ total: number; workflows: Array<{ id: string; name: string; active: boolean }> }> {
		if (projectIds !== 'all-projects' && projectIds.length === 0) {
			return { total: 0, workflows: [] };
		}
		if (!Number.isInteger(limit) || limit <= 0) return { total: 0, workflows: [] };

		// A workflow can be shared into several projects, so the join multiplies rows when more than
		// one of them is in scope. Both the count and the page are made distinct on the workflow.
		// A whole-instance reader needs no project predicate, so it skips the join altogether.
		const base = () => {
			const qb = this.createQueryBuilder('workflow').where('workflow.isArchived = :archived', {
				archived: false,
			});

			if (projectIds !== 'all-projects') {
				qb.innerJoin(SharedWorkflow, 'shared', 'shared.workflowId = workflow.id').andWhere(
					'shared.projectId IN (:...projectIds)',
					{ projectIds },
				);
			}

			// Pushed into the query rather than applied to the rows, because the caller reads a
			// count as well as a page: filtering after the aggregate would report a total that
			// includes workflows the caller may not see.
			if (options.mcpVisibleOnly) {
				applyWorkflowBooleanSettingFilter(qb, this.globalConfig, 'availableInMCP', true);
			}

			return qb;
		};

		const totalRow = await base()
			.select('COUNT(DISTINCT workflow.id)', 'total')
			.getRawOne<{ total: number | string }>();

		const rows = await base()
			.select('workflow.id', 'id')
			.addSelect('MAX(workflow.name)', 'name')
			// Published state is `activeVersionId`, not the deprecated `active` column, so this
			// agrees with every other reader here. Aggregated as an integer because Postgres has no
			// `max(boolean)`, which would fail there while passing on sqlite.
			.addSelect('MAX(CASE WHEN workflow.activeVersionId IS NOT NULL THEN 1 ELSE 0 END)', 'active')
			.groupBy('workflow.id')
			.orderBy('MAX(workflow.updatedAt)', 'DESC')
			.limit(limit)
			.getRawMany<{ id: string; name: string; active: number | string | boolean }>();

		return {
			// Postgres returns COUNT as a bigint string.
			total: Number(totalRow?.total ?? 0),
			workflows: rows.map((row) => ({
				id: row.id,
				name: row.name,
				active: Boolean(Number(row.active)),
			})),
		};
	}

	/**
	 * Whether each of the given workflows is readable over MCP. An id absent from the map names a
	 * workflow that no longer exists, which a caller must tell apart from one that is merely
	 * withheld: a deleted workflow cannot be withheld from anything.
	 *
	 * Archived counts as not readable, matching every other MCP read — `validateMcpWorkflow` and
	 * the execution search both refuse an archived workflow before they look at the setting.
	 *
	 * Reads the rows and tests in memory rather than filtering in SQL, because the caller needs the
	 * withheld ids too, not only the visible ones.
	 */
	async findMcpAvailabilityByIds(workflowIds: string[]): Promise<Map<string, boolean>> {
		if (workflowIds.length === 0) return new Map();

		const availability = new Map<string, boolean>();

		for (const chunk of chunkIds(workflowIds)) {
			const rows = await this.find({
				where: { id: In(chunk) },
				select: ['id', 'settings', 'isArchived'],
			});

			for (const row of rows) {
				availability.set(row.id, row.settings?.availableInMCP === true && !row.isArchived);
			}
		}

		return availability;
	}

	/** `tags` and `shared` come back as JSON arrays in the same statement instead of joined. */
	async get(
		where: FindOptionsWhere<WorkflowEntity>,
		options?: { relations: string[] | FindOptionsRelations<WorkflowEntity> },
		ctx: OperationContext = {},
	): Promise<WorkflowEntity | null> {
		const manager = this.managerFor(ctx);
		const { relations, collections } = splitWorkflowRelations(options?.relations, where);
		const qb = manager
			.createQueryBuilder(WorkflowEntity, 'workflow')
			.setFindOptions({ where, relations });
		if (joinsSeveralRows(qb.expressionMap.mainAlias!.metadata, relations)) qb.take(1);
		else qb.limit(1);

		const [workflow] = await getWithWorkflowCollections(qb, collections);
		return workflow ?? null;
	}

	/**
	 * Workflows to export, with their tags and shares, in one statement. `projectId` keeps the
	 * workflows shared with that project and, as the export always has, only that project's
	 * share.
	 */
	async findForExport({ workflowId, projectId }: { workflowId?: string; projectId?: string } = {}) {
		const where: FindOptionsWhere<WorkflowEntity> = workflowId
			? { id: workflowId }
			: projectId
				? { shared: { projectId } }
				: {};
		return await this.findWithCollections(
			{ where },
			{ tags: true, shared: { project: true }, sharedProjectId: projectId },
		);
	}

	/** Workflows matching `options`, with the requested tags and shares, in one statement. */
	private async findWithCollections(
		options: Pick<FindManyOptions<WorkflowEntity>, 'where' | 'select' | 'relations'>,
		collections: WorkflowCollections,
	): Promise<WorkflowEntity[]> {
		return await getWithWorkflowCollections(
			this.createQueryBuilder('workflow').setFindOptions(options),
			collections,
		);
	}

	/**
	 * Workflows with the given ids that `user` can reach with `sharingOptions`, in no particular
	 * order. The access check and the workflow come from one statement per batch of ids, so a
	 * share revoked mid-read cannot return the workflow. Tags come back as a JSON array.
	 */
	async findAccessibleByIds(
		user: User,
		sharingOptions: { scopes: Scope[]; projectRoles: string[]; workflowRoles: string[] },
		workflowIds: string[],
		options: {
			includeParentFolder?: boolean;
			includeActiveVersion?: boolean;
			includeTags?: boolean;
			includeShares?: boolean;
		},
	): Promise<WorkflowEntity[]> {
		const accessible = this.sharedWorkflowRepository.buildSharedWorkflowIdsSubquery(user, {
			...sharingOptions,
			globalScopes: sharingOptions.scopes,
		});
		const workflows: WorkflowEntity[] = [];

		// Unique ids, so a repeated id in two batches does not return the workflow twice.
		for (const chunk of chunkIds([...new Set(workflowIds)])) {
			const qb = this.createBaseQuery(chunk)
				.andWhere(`workflow.id IN (${accessible.getQuery()})`)
				.setParameters(accessible.getParameters());
			if (options.includeParentFolder) {
				qb.leftJoinAndSelect('workflow.parentFolder', 'parentFolder');
			}
			if (options.includeActiveVersion) {
				qb.leftJoinAndSelect('workflow.activeVersion', 'activeVersion');
			}
			workflows.push(
				...(await getWithWorkflowCollections(qb, {
					tags: options.includeTags,
					shared: options.includeShares ? { project: true } : undefined,
				})),
			);
		}

		return workflows;
	}

	/**
	 * Archived state of a workflow, or `null` if it no longer exists.
	 *
	 * Pass `ctx` when calling from inside a transaction — the read then runs on that
	 * transaction's connection instead of checking out a second one, which would
	 * deadlock a single-connection pool.
	 */
	async findArchivedState(
		workflowId: string,
		ctx: OperationContext = {},
	): Promise<{ isArchived: boolean } | null> {
		return await this.managerFor(ctx).findOne(WorkflowEntity, {
			select: { isArchived: true },
			where: { id: workflowId },
		});
	}

	async findSettings(workflowId: string): Promise<IWorkflowSettings | undefined> {
		const workflow = await this.findOne({ select: ['settings'], where: { id: workflowId } });
		return workflow?.settings;
	}

	async getAllActiveIds() {
		const result = await this.find({
			select: { id: true },
			where: { activeVersionId: Not(IsNull()), isArchived: false },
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

	/**
	 * `total` counts every workflow by the engine in its settings. `active` counts
	 * active workflows by the engine stored on the active version, which is the
	 * engine that production runs use. A missing engine counts as `v1`.
	 * With `excludeArchived`, archived workflows are not counted.
	 */
	async getCountByEngine({
		excludeArchived = false,
	}: { excludeArchived?: boolean } = {}): Promise<WorkflowCountByEngine> {
		// `SUM` is NULL on an empty table.
		const v2Count = (field: string) =>
			`COALESCE(SUM(CASE WHEN ${this.settingsTextValue(field, 'engineType')} = 'v2' THEN 1 ELSE 0 END), 0)`;

		const query = this.createQueryBuilder('workflow')
			.leftJoin('workflow.activeVersion', 'activeVersion')
			.select('COUNT(*)', 'total')
			.addSelect(v2Count('workflow.settings'), 'totalV2')
			.addSelect('COUNT(activeVersion.versionId)', 'active')
			.addSelect(v2Count('activeVersion.settings'), 'activeV2');
		if (excludeArchived) query.where('workflow.isArchived = :archived', { archived: false });

		const row = await query.getRawOne<WorkflowCountRow>();
		if (!row) throw new UnexpectedError('Workflow count query returned no row');

		const total = Number(row.total);
		const totalV2 = Number(row.totalV2);
		const active = Number(row.active);
		const activeV2 = Number(row.activeV2);

		return {
			total: { v1: total - totalV2, v2: totalV2 },
			active: { v1: active - activeV2, v2: activeV2 },
		};
	}

	async getWorkflowInfo({
		activeOnly,
	}: { activeOnly: boolean }): Promise<Array<{ id: string; name: string }>> {
		return await this.find({
			select: ['id', 'name'],
			...(activeOnly ? { where: { activeVersionId: Not(IsNull()) } } : {}),
		});
	}

	async getPublishedCount() {
		return await this.count({
			where: { activeVersionId: Not(IsNull()), isArchived: false },
		});
	}

	async getPublishedPersonalWorkflowsCount(): Promise<number> {
		return await this.createQueryBuilder('workflow')
			.innerJoin('workflow.shared', 'shared')
			.innerJoin('shared.project', 'project')
			.where('workflow.activeVersionId IS NOT NULL')
			.andWhere('project.type = :type', { type: 'personal' })
			.andWhere('shared.role = :role', { role: 'workflow:owner' })
			.getCount();
	}

	async hasAnyWorkflowsWithErrorWorkflow(): Promise<boolean> {
		const qb = this.createQueryBuilder('workflow');

		const dbType = this.globalConfig.database.type;

		if (dbType === 'postgresdb') {
			qb.where("workflow.settings ->> 'errorWorkflow' IS NOT NULL");
		} else if (dbType === 'sqlite') {
			qb.where("JSON_EXTRACT(workflow.settings, '$.errorWorkflow') IS NOT NULL");
		}

		const count = await qb.getCount();
		return count > 0;
	}

	async updateContent(
		id: string,
		content: QueryDeepPartialEntity<WorkflowEntity>,
		ctx: OperationContext,
	) {
		assertClearedFor(ctx.policyCleared, 'workflowSave', { type: 'workflow', id });
		await runWorkflowContentWrite(
			async () => await this.managerFor(ctx).update(WorkflowEntity, id, content),
		);
	}

	/**
	 * Creates the workflow together with its `workflow:owner` share in one transaction.
	 *
	 * Deliberately outside the `workflowSave` clearance the other writes here assert: the only
	 * caller is standalone node execution, whose row is archived, single-node and deleted after
	 * the run. The content is still policed where it matters — `PolicyLifecycleHandler` enforces
	 * `workflowStart` on `workflowExecuteBefore`, which every execution path reaches.
	 */
	async createWorkflowWithOwner(
		workflow: WorkflowEntity,
		projectId: string,
		ctx: OperationContext = {},
	): Promise<WorkflowEntity> {
		return await runWorkflowContentWrite(
			async () =>
				await this.runInTransaction(ctx, async (em) => {
					const saved = await em.save(workflow);
					await em.save(
						em.create(SharedWorkflow, {
							role: 'workflow:owner',
							projectId,
							workflowId: saved.id,
						}),
					);
					return saved;
				}),
		);
	}

	/** Create an empty private owner. Execution snapshots still pass the workflowStart policy. */
	async createPrivateExecutionOwner(ctx: OperationContext): Promise<string> {
		const id = generateNanoId();
		const workflow = this.create({
			id,
			name: `Internal execution owner ${id}`,
			isArchived: true,
			// oxlint-disable-next-line typescript/no-deprecated -- Initialize the required legacy column for this unpublished workflow.
			active: false,
			activeVersionId: null,
			versionId: randomUUID(),
			nodes: [],
			connections: {},
			settings: { callerPolicy: 'none' },
		});
		await runWorkflowContentWrite(
			async () => await this.managerFor(ctx).insert(WorkflowEntity, workflow),
		);
		return workflow.id;
	}

	/**
	 * Persists a new workflow, gated on a clearance for its content.
	 *
	 * A create binds to the node hash, not the id — an id here is either generated on insert or
	 * client-supplied, and neither is proof of what was checked. So nothing may mutate `nodes`
	 * between the `enforceWorkflowSave` call and this write.
	 *
	 * `save`, not `insert`: only `save` writes the `workflows_tags` junction rows for a
	 * populated `tags` relation, and returns the entity with its generated id.
	 */
	async createContent(workflow: WorkflowEntity, ctx: OperationContext): Promise<WorkflowEntity> {
		assertClearedFor(ctx.policyCleared, 'workflowSave', workflowContentSubject(workflow));
		return await runWorkflowContentWrite(async () => await this.managerFor(ctx).save(workflow));
	}

	private async lockPostgresImportTargets(query: SelectQueryBuilder<WorkflowEntity>) {
		// Wait for workflow writes such as trigger counts and index updates. Recheck
		// ownership separately because a transfer can lock the shares first.
		const rows = await query.setLock('for_no_key_update', undefined, ['workflow']).getMany();
		const owners = await query
			.clone()
			.select('workflow.id', 'id')
			.setLock('pessimistic_read', undefined, ['owner'])
			.setOnLocked('skip_locked')
			.getRawMany<{ id: string }>();
		const owned = new Set(owners.map(({ id }) => id));
		return rows.filter(({ id }) => owned.has(id));
	}

	private async lockImportTargets(
		ctx: OperationContext,
		projectId: string,
		previous: WorkflowEntity[],
		access: WorkflowImportAccess,
		scope: 'workflow:update' | 'workflow:publish',
	) {
		const em = this.managerFor(ctx);
		const ids = previous.map(({ id }) => id);
		if (new Set(ids).size !== ids.length)
			throw new ConflictError('A workflow occurs more than once in the import batch.');
		// Check the state that the user and the policy could edit. Acquire locks in ID order.
		const lock = em
			.createQueryBuilder(WorkflowEntity, 'workflow')
			.select([
				'workflow.id',
				'workflow.versionId',
				'workflow.versionCounter',
				'workflow.updatedAt',
				'workflow.activeVersionId',
				'workflow.isArchived',
			])
			.innerJoin(
				'workflow.shared',
				'owner',
				'owner.projectId = :projectId AND owner.role = :role',
				{ projectId, role: 'workflow:owner' },
			)
			.where('workflow.id IN (:...ids)', { ids })
			.orderBy('workflow.id');
		const rows =
			this.globalConfig.database.type === 'postgresdb'
				? await this.lockPostgresImportTargets(lock)
				: await lock.getMany();
		const locked = new Map(rows.map((w) => [w.id, w]));
		const unchangedIds: string[] = [];
		const conflicts = new Set<string>();
		for (const old of previous) {
			const current = locked.get(old.id);
			if (
				!current ||
				current.versionId !== old.versionId ||
				current.versionCounter !== old.versionCounter ||
				current.updatedAt.getTime() !== old.updatedAt.getTime() ||
				current.activeVersionId !== old.activeVersionId ||
				current.isArchived !== old.isArchived
			) {
				conflicts.add(old.id);
			} else {
				unchangedIds.push(old.id);
			}
		}
		// Save all drafts together. Each publication has its own outcome.
		if (scope === 'workflow:update' && conflicts.size)
			throw new ConflictError('A workflow changed during import. Try the import again.');

		// A user's role can change during preparation or while we wait for the locks.
		const allowed = await this.sharedWorkflowRepository.lockImportAccess(
			unchangedIds,
			access,
			scope,
			ctx,
		);
		for (const id of unchangedIds) {
			if (allowed.has(id)) continue;
			if (scope === 'workflow:update')
				throw new NotFoundError(
					'You do not have permission to update this workflow. Ask the owner to share it with you.',
				);
			conflicts.add(id);
		}
		return { eligibleIds: [...allowed], conflicts };
	}

	/** Publish the validated current drafts. Return the IDs that changed or could not be locked. */
	async republishImportedDrafts(
		previous: WorkflowEntity[],
		projectId: string,
		access: WorkflowImportAccess,
		ctx: OperationContext,
	) {
		if (!ctx.trx) throw new UnexpectedError('Workflow publication requires a transaction');
		const em = this.managerFor(ctx);
		const { eligibleIds, conflicts } = await this.lockImportTargets(
			ctx,
			projectId,
			previous,
			access,
			'workflow:publish',
		);
		if (!eligibleIds.length) return conflicts;
		const result = await em
			.createQueryBuilder()
			.update(WorkflowEntity)
			.set({
				activeVersionId: () => '"versionId"',
				// oxlint-disable-next-line typescript/no-deprecated -- Keep the legacy active column in sync.
				active: true,
				updatedAt: () => '"updatedAt"',
			})
			.whereInIds(eligibleIds)
			.execute();
		if (result.affected !== eligibleIds.length)
			throw new ConflictError('A workflow changed during publication. Try the import again.');
		return conflicts;
	}

	/** Update the locked drafts. The history insert and index refresh use the same transaction. */
	async updateManyFromImport(
		entries: Array<{
			previousWorkflow: WorkflowEntity;
			workflow: WorkflowEntity;
			cleared: PolicyCleared<'workflowSave'>;
			tagIds?: string[];
		}>,
		projectId: string,
		access: WorkflowImportAccess,
		ctx: OperationContext,
	) {
		if (!entries.length) return;
		const ids = entries.map(({ workflow, previousWorkflow, cleared }) => {
			assertClearedFor(cleared, 'workflowSave', { type: 'workflow', id: workflow.id });
			if (!workflow.id || workflow.id !== previousWorkflow.id)
				throw new UnexpectedError('Workflow ID changed');
			return workflow.id;
		});
		if (!ctx.trx) throw new UnexpectedError('Workflow batch updates require a transaction');
		const em = this.managerFor(ctx);
		await this.lockImportTargets(
			ctx,
			projectId,
			entries.map((entry) => entry.previousWorkflow),
			access,
			'workflow:update',
		);
		const postgres = this.globalConfig.database.type === 'postgresdb';
		const parameters: Record<string, unknown> = {};
		const values: QueryDeepPartialEntity<WorkflowEntity> = { updatedAt: new Date() };
		// Only package fields can change. Omit unchanged large JSON values from the statement.
		for (const column of [
			'name',
			'description',
			'versionId',
			'settings',
			'nodes',
			'connections',
			'nodeGroups',
		] as const) {
			const json = column !== 'name' && column !== 'description' && column !== 'versionId';
			const cases: string[] = [];
			for (const [i, { workflow, previousWorkflow }] of entries.entries()) {
				const next = workflow[column];
				if (next === undefined || next === previousWorkflow[column]) continue;
				const value = json ? JSON.stringify(next) : next;
				if (column === 'settings' && value === JSON.stringify(previousWorkflow.settings)) continue;
				const key = column + i;
				parameters['id' + i] = workflow.id;
				parameters[key] = value;
				cases.push(`WHEN :id${i} THEN :${key}${json && postgres ? '::json' : ''}`);
			}
			if (cases.length) values[column] = () => `CASE "id" ${cases.join(' ')} ELSE "${column}" END`;
		}
		const result = await runWorkflowContentWrite(
			async () =>
				await em
					.createQueryBuilder()
					.update(WorkflowEntity)
					.set(values)
					.whereInIds(ids)
					.setParameters(parameters)
					.execute(),
		);
		if (result.affected !== ids.length)
			throw new ConflictError('A workflow changed during import. Try the import again.');

		const tagged = entries.filter((entry) => entry.tagIds !== undefined);
		if (tagged.length) {
			await em.delete(WorkflowTagMapping, { workflowId: In(tagged.map((e) => e.workflow.id)) });
			const links = tagged.flatMap(({ workflow, tagIds }) =>
				(tagIds ?? []).map((tagId) => ({ workflowId: workflow.id, tagId })),
			);
			for (const batch of chunkIds(links)) await em.insert(WorkflowTagMapping, batch);
		}
		// Read trigger-generated counters and all tags, including those omitted by the package.
		const saved = await em.find(WorkflowEntity, {
			where: { id: In(ids) },
			select: { id: true, versionCounter: true, updatedAt: true },
			relations: { tags: true },
		});
		const byId = new Map(saved.map((row) => [row.id, row]));
		for (const { workflow } of entries) {
			const row = byId.get(workflow.id);
			if (!row) throw new UnexpectedError('Missing workflow after update');
			workflow.updatedAt = row.updatedAt;
			workflow.versionCounter = row.versionCounter;
			workflow.tags = row.tags;
		}
	}

	/** Insert new workflows with preset IDs. Check each clearance before the first write. */
	async createManyWithOwner(
		entries: Array<{ workflow: WorkflowEntity; cleared: PolicyCleared<'workflowSave'> }>,
		projectId: string,
		ctx: OperationContext,
	) {
		const workflows = entries.map(({ workflow, cleared }) => {
			assertClearedFor(cleared, 'workflowSave', workflowContentSubject(workflow));
			if (!workflow.id) throw new UnexpectedError('A batch insert requires workflow IDs');
			return workflow;
		});
		await this.runInTransaction(ctx, async (em) => {
			// The caller reads the batch after the insert. Skip the per-row reads for defaults.
			await runWorkflowContentWrite(
				async () =>
					await em
						.createQueryBuilder()
						.insert()
						.into(WorkflowEntity)
						.values(workflows)
						.updateEntity(false)
						.execute(),
				workflows,
			);
			await em
				.createQueryBuilder()
				.insert()
				.into(SharedWorkflow)
				.values(
					workflows.map(({ id }) => ({
						workflowId: id,
						projectId,
						role: 'workflow:owner' as const,
					})),
				)
				.updateEntity(false)
				.execute();
			// Insert does not write many-to-many relations. One workflow can have many tags.
			const links = workflows.flatMap(({ id, tags }) =>
				(tags ?? []).map((tag) => ({ workflowId: id, tagId: tag.id })),
			);
			for (const batch of chunkIds(links)) await em.insert(WorkflowTagMapping, batch);
		});
	}

	/**
	 * Persists an imported workflow by id, gated on a clearance for its content.
	 *
	 * Bound to `contentImport`, not `workflowSave` — an import is not an edit, and a clearance
	 * minted for one point must not unlock the other.
	 *
	 * @returns the id of the row written, which the caller needs when the import supplied none.
	 */
	async upsertImportedContent(
		content: UpsertableWorkflowContent,
		ctx: OperationContext,
	): Promise<string> {
		assertClearedFor(
			ctx.policyCleared,
			'contentImport',
			workflowSubject({ id: content.id ?? null, nodes: content.nodes }),
		);

		const result = await runWorkflowContentWrite(
			async () => await this.managerFor(ctx).upsert(WorkflowEntity, content, ['id']),
		);
		const id = result.identifiers.at(0)?.id;

		if (typeof id !== 'string') {
			throw new UnexpectedError('Upsert of an imported workflow returned no id');
		}

		return id;
	}

	async findByCredentialResolverId(
		resolverId: string,
	): Promise<Array<Pick<WorkflowEntity, 'id' | 'name'>>> {
		const qb = this.createQueryBuilder('workflow').select(['workflow.id', 'workflow.name']);
		this.addCredentialResolverFilter(qb, resolverId);
		return await qb.getMany();
	}

	/**
	 * Finds IDs of active workflows that reference a credential resolver.
	 */
	async findActiveByCredentialResolverId(resolverId: string): Promise<string[]> {
		const qb = this.createQueryBuilder('workflow')
			.select(['workflow.id'])
			.where('workflow.activeVersionId IS NOT NULL');
		this.addCredentialResolverFilter(qb, resolverId, 'andWhere');
		const workflows = await qb.getMany();
		return workflows.map((w) => w.id);
	}

	private addCredentialResolverFilter(
		qb: SelectQueryBuilder<WorkflowEntity>,
		resolverId: string,
		method: 'where' | 'andWhere' = 'where',
	): void {
		const dbType = this.globalConfig.database.type;

		if (dbType === 'postgresdb') {
			qb[method]("workflow.settings ->> 'credentialResolverId' = :resolverId", { resolverId });
		} else if (dbType === 'sqlite') {
			qb[method]("JSON_EXTRACT(workflow.settings, '$.credentialResolverId') = :resolverId", {
				resolverId,
			});
		}
	}

	async clearCredentialResolverId(resolverId: string, trx?: EntityManager): Promise<void> {
		const dbType = this.globalConfig.database.type;
		const qb = trx
			? trx.createQueryBuilder().update(WorkflowEntity)
			: this.createQueryBuilder('workflow').update();

		if (dbType === 'postgresdb') {
			await qb
				.set({
					settings: () => "settings::jsonb - 'credentialResolverId'",
				})
				.where("settings ->> 'credentialResolverId' = :resolverId", { resolverId })
				.execute();
		} else if (dbType === 'sqlite') {
			await qb
				.set({
					settings: () => "json_remove(settings, '$.credentialResolverId')",
				})
				.where("JSON_EXTRACT(settings, '$.credentialResolverId') = :resolverId", {
					resolverId,
				})
				.execute();
		}
	}

	/** Remove every id in `workflowIds` from the `callerIds` allowlist of every other workflow. */
	async removeFromCallerAllowlists(workflowIds: string[], ctx: OperationContext): Promise<void> {
		if (workflowIds.length === 0) return;

		await this.runInTransaction(ctx, async (tx) => {
			const candidates = await this.findCallerAllowlistCandidates(tx);
			await this.purgeCallerAllowlists(candidates, new Set(workflowIds), tx);
		});
	}

	/** Remove every id that has no workflow row from every `callerIds` allowlist. */
	async removeMissingFromCallerAllowlists(ctx: OperationContext): Promise<void> {
		await this.runInTransaction(ctx, async (tx) => {
			const candidates = await this.findCallerAllowlistCandidates(tx);
			const namedIds = [
				...new Set(candidates.flatMap((workflow) => this.callerIdEntries(workflow))),
			];

			const existingIds = new Set<string>();
			for (const chunk of chunkIds(namedIds)) {
				const existing = await tx.find(WorkflowEntity, {
					select: ['id'],
					where: { id: In(chunk) },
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
				: `${this.settingsTextValue('workflow.settings', 'callerIds')} IS NOT NULL`;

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
		if (this.globalConfig.database.type !== 'postgresdb') return workflows;

		const locked: WorkflowEntity[] = [];
		for (const chunk of chunkIds(workflows.map(({ id }) => id))) {
			locked.push(
				...(await tx
					.createQueryBuilder(WorkflowEntity, 'workflow')
					.select(['workflow.id', 'workflow.settings'])
					.where('workflow.id IN (:...ids)', { ids: chunk })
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

	async findById(workflowId: string): Promise<WorkflowEntity | null> {
		// The id is unique and the join has one row, so no LIMIT is needed.
		const qb = this.createQueryBuilder('workflow')
			.leftJoinAndSelect('workflow.activeVersion', 'activeVersion')
			.where('workflow.id = :workflowId', { workflowId });

		const [workflow] = await getWithWorkflowCollections(qb, { shared: { project: true } });
		return workflow ?? null;
	}

	async findByIdInContext(workflowId: string, ctx: OperationContext) {
		return await this.managerFor(ctx).findOne(WorkflowEntity, {
			where: { id: workflowId },
		});
	}

	async findForContentUpdate(workflowId: string, ctx: OperationContext) {
		const manager = this.managerFor(ctx);
		const lockRows = manager.connection.options.type === 'postgres' && !!ctx.trx;
		return await manager.findOne(WorkflowEntity, {
			where: { id: workflowId },
			// Allow transfer FK checks while the transfer holds the owner row.
			lock: lockRows ? { mode: 'for_no_key_update' } : undefined,
		});
	}

	/**
	 * Finds workflows by ID, in chunks that stay under the database parameter limit.
	 *
	 * @returns The workflows that exist, without duplicates.
	 */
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

	/**
	 * The subset of the given workflow ids whose caller policy allows calls from
	 * any project, with the project id of each workflow's owner. A workflow with
	 * no stored policy counts when the default caller policy is "any".
	 */
	async findIdsWithAnyCallerPolicy(
		workflowIds: string[],
	): Promise<Array<{ id: string; ownerProjectId: string | null }>> {
		if (workflowIds.length === 0) return [];

		const rows = await this.manager
			.createQueryBuilder()
			.select('cpw.id', 'id')
			.addSelect('owner.projectId', 'ownerProjectId')
			.from(WorkflowEntity, 'cpw')
			.leftJoin('cpw.shared', 'owner', 'owner.role = :ownerRole', {
				ownerRole: 'workflow:owner',
			})
			.where('cpw.id IN (:...workflowIds)', { workflowIds })
			.andWhere(this.anyCallerPolicyCondition('cpw.settings'))
			.getRawMany<{ id: string; ownerProjectId: string | null }>();

		return rows;
	}

	/**
	 * Every unarchived workflow whose caller policy allows calls from any
	 * project. Only a minimal set of columns is loaded, because the rows can
	 * belong to projects that the caller has no access to.
	 */
	async findManyCallableByAnyProject(): Promise<WorkflowEntity[]> {
		return await this.createQueryBuilder('workflow')
			.select([
				'workflow.id',
				'workflow.name',
				'workflow.nodes',
				'workflow.activeVersionId',
				'workflow.isArchived',
				'workflow.updatedAt',
			])
			.where('workflow.isArchived = :isArchived', { isArchived: false })
			.andWhere(this.anyCallerPolicyCondition('workflow.settings'))
			.getMany();
	}

	/** SQL condition that matches workflows whose caller policy allows calls from any project. */
	private anyCallerPolicyCondition(settingsColumn: string): string {
		const callerPolicy = this.settingsTextValue(settingsColumn, 'callerPolicy');
		const conditions = [`${callerPolicy} = 'any'`];
		if (this.globalConfig.workflows.callerPolicyDefaultOption === 'any') {
			// No stored policy means the default policy applies.
			conditions.push(`${callerPolicy} IS NULL`);
		}
		return `(${conditions.join(' OR ')})`;
	}

	async findManyByAgentToolReferences(
		projectId: string,
		workflowIds: string[],
		legacyWorkflowNames: string[],
		includeCrossProjectCallable?: boolean,
	) {
		const crossProjectCallableIds = includeCrossProjectCallable
			? (await this.findIdsWithAnyCallerPolicy(workflowIds)).map((row) => row.id)
			: [];
		const where = agentToolReferenceWhere(
			projectId,
			workflowIds,
			legacyWorkflowNames,
			crossProjectCallableIds,
		);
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
		includeCrossProjectCallable?: boolean,
	) {
		const where: Array<FindOptionsWhere<WorkflowEntity>> =
			reference.workflowId !== undefined
				? [{ id: reference.workflowId, shared: { projectId } }]
				: [{ name: reference.workflowName, shared: { projectId } }];

		if (includeCrossProjectCallable && reference.workflowId !== undefined) {
			const anyPolicyIds = (await this.findIdsWithAnyCallerPolicy([reference.workflowId])).map(
				(row) => row.id,
			);
			if (anyPolicyIds.length > 0) {
				// Workflows callable from other projects, allowed by policy.
				where.push({ id: In(anyPolicyIds) });
			}
		}
		return await this.managerFor(options.ctx ?? {}).findOne(WorkflowEntity, {
			where,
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
			where: { id: In(workflowIds) },
		});

		return workflows.map(({ id }) => id);
	}

	async findPreExistingWorkflows(workflowIds: string[]): Promise<WorkflowEntity[]> {
		if (workflowIds.length === 0) {
			return [];
		}

		const found = new Map<string, WorkflowEntity>();

		for (const chunk of chunkIds(workflowIds)) {
			const workflows = await this.createQueryBuilder('workflow')
				.select(['workflow.id', 'workflow.name', 'workflow.isArchived'])
				.leftJoin('workflow.shared', 'shared', 'shared.role = :role', {
					role: 'workflow:owner',
				})
				.addSelect(['shared.workflowId', 'shared.projectId', 'shared.role'])
				.where('workflow.id IN (:...workflowIds)', { workflowIds: chunk })
				.getMany();
			for (const workflow of workflows) found.set(workflow.id, workflow);
		}

		return [...found.values()];
	}

	async getActiveTriggerCount() {
		const totalTriggerCount = await this.sum('triggerCount', {
			activeVersionId: Not(IsNull()),
		});
		return totalTriggerCount ?? 0;
	}

	async updateWorkflowTriggerCount(id: string, triggerCount: number): Promise<UpdateResult> {
		const qb = this.createQueryBuilder('workflow');
		return await qb
			.update()
			.set({
				triggerCount,
				updatedAt: () => '"updatedAt"',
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

	private buildBaseUnionQuery(
		workflowIds: string[],
		options: WorkflowListQueryOptions = {},
		accessibleProjectIds?: string[],
	) {
		// Common fields for both folders and workflows
		const commonFields = {
			updatedAt: true,
			createdAt: true,
			id: true,
			name: true,
		} as const;

		// Transform `query` => `name` for folder repository
		const folderFilter = options.filter ? { ...options.filter } : undefined;
		if (folderFilter?.query) {
			folderFilter.name = folderFilter.query;
		}

		const folderQueryParameters: WorkflowListQueryOptions = {
			select: commonFields,
			filter: folderFilter,
		};

		const workflowQueryParameters: WorkflowListQueryOptions = {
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

		const { column: sortByColumn, direction: sortByDirection } = parseListQuerySortBy(
			options.sortBy ?? 'updatedAt:asc',
		);

		const foldersQuery = this.folderRepository
			.getManyQuery(folderQueryParameters)
			.addSelect('NULL', 'description') // Add NULL for description in folders
			.addSelect("'folder'", 'resource');

		// Restrict folders to only those in projects the user has access to.
		// Without this, folders from other users' projects leak into the count/list
		// and prevent the empty-state screen from showing for users with no accessible content.
		// When undefined (admin users), no filtering is applied — they can see all folders.
		if (accessibleProjectIds !== undefined) {
			if (accessibleProjectIds.length > 0) {
				foldersQuery.andWhere('folder.projectId IN (:...accessibleProjectIds)', {
					accessibleProjectIds,
				});
			} else {
				foldersQuery.andWhere('1 = 0');
			}
		}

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

	async getWorkflowsAndFoldersUnion(
		workflowIds: string[],
		options: WorkflowListQueryOptions = {},
		accessibleProjectIds?: string[],
	) {
		const { baseQuery, sortByColumn, sortByDirection } = this.buildBaseUnionQuery(
			workflowIds,
			options,
			accessibleProjectIds,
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

		// An import batch can share one timestamp. Keep ties in the same order on every page.
		if (sortByColumn !== 'id') {
			query.addOrderBy(`${resultTableEscaped}.${baseQuery.escape('id')}`, 'ASC');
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

	async getWorkflowsAndFoldersCount(
		workflowIds: string[],
		options: WorkflowListQueryOptions = {},
		accessibleProjectIds?: string[],
	) {
		const { skip, take, ...baseQueryParameters } = options;

		const { baseQuery } = this.buildBaseUnionQuery(
			workflowIds,
			baseQueryParameters,
			accessibleProjectIds,
		);

		const response = await baseQuery
			.select(`COUNT(DISTINCT ${baseQuery.escape('RESULT')}.${baseQuery.escape('id')})`, 'count')
			.from('RESULT_QUERY', 'RESULT')
			.select('COUNT(*)', 'count')
			.getRawOne<{ count: number | string }>();

		return Number(response?.count) || 0;
	}

	/**
	 * A folder view lists only the folder's direct children. A search, and a filter on a set of
	 * workflow IDs, must reach the whole subtree, or a match in a nested folder stays hidden.
	 */
	private async expandParentFolderToSubtree(
		options: WorkflowListQueryOptions,
		{ onSearch }: { onSearch: boolean },
	) {
		if (
			!options.filter?.parentFolderId ||
			typeof options.filter.parentFolderId !== 'string' ||
			options.filter.parentFolderId === PROJECT_ROOT ||
			typeof options.filter.projectId !== 'string'
		)
			return;

		const reachesSubtree =
			(onSearch && !!options.filter.query) || options.workflowIdsIn !== undefined;
		if (!reachesSubtree) return;

		const folderIds = await this.folderRepository.getAllFolderIdsInHierarchy(
			options.filter.parentFolderId,
			options.filter.projectId,
		);

		options.filter.parentFolderIds = [options.filter.parentFolderId, ...folderIds];
		options.filter.folderIds = folderIds;
		delete options.filter.parentFolderId;
	}

	async getWorkflowsAndFoldersWithCount(
		workflowIds: string[],
		options: WorkflowListQueryOptions = {},
		accessibleProjectIds?: string[],
	) {
		await this.expandParentFolderToSubtree(options, { onSearch: true });

		const [workflowsAndFolders, count] = await Promise.all([
			this.getWorkflowsAndFoldersUnion(workflowIds, options, accessibleProjectIds),
			this.getWorkflowsAndFoldersCount(workflowIds, options, accessibleProjectIds),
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

	/**
	 * Get workflows and folders with sharing permissions using a subquery.
	 * This combines the workflow and sharing queries into a single database query.
	 */
	async getWorkflowsAndFoldersWithCountWithSharingSubquery(
		user: User,
		sharingOptions: WorkflowSharingOptions,
		options: WorkflowListQueryOptions = {},
		accessibleProjectIds?: string[],
	) {
		await this.expandParentFolderToSubtree(options, { onSearch: true });

		const [workflowsAndFolders, count] = await Promise.all([
			this.getWorkflowsAndFoldersUnionWithSharingSubquery(
				user,
				sharingOptions,
				options,
				accessibleProjectIds,
			),
			this.getWorkflowsAndFoldersCountWithSharingSubquery(
				user,
				sharingOptions,
				options,
				accessibleProjectIds,
			),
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

	private async getWorkflowsAndFoldersUnionWithSharingSubquery(
		user: User,
		sharingOptions: WorkflowSharingOptions,
		options: WorkflowListQueryOptions = {},
		accessibleProjectIds?: string[],
	) {
		const { baseQuery, sortByColumn, sortByDirection } =
			this.buildBaseUnionQueryWithSharingSubquery(
				user,
				sharingOptions,
				options,
				accessibleProjectIds,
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

	private async getWorkflowsAndFoldersCountWithSharingSubquery(
		user: User,
		sharingOptions: WorkflowSharingOptions,
		options: WorkflowListQueryOptions = {},
		accessibleProjectIds?: string[],
	) {
		const { skip, take, ...baseQueryParameters } = options;

		const { baseQuery } = this.buildBaseUnionQueryWithSharingSubquery(
			user,
			sharingOptions,
			baseQueryParameters,
			accessibleProjectIds,
		);

		const response = await baseQuery
			.select('COUNT(*)', 'count')
			.from('RESULT_QUERY', 'RESULT')
			.getRawOne<{ count: number | string }>();

		return Number(response?.count) || 0;
	}

	private buildBaseUnionQueryWithSharingSubquery(
		user: User,
		sharingOptions: WorkflowSharingOptions,
		options: WorkflowListQueryOptions = {},
		accessibleProjectIds?: string[],
	) {
		// Common fields for both folders and workflows
		const commonFields = {
			updatedAt: true,
			createdAt: true,
			id: true,
			name: true,
		} as const;

		// Transform `query` => `name` for folder repository
		const folderFilter = options.filter ? { ...options.filter } : undefined;
		if (folderFilter?.query) {
			folderFilter.name = folderFilter.query;
		}

		const folderQueryParameters: WorkflowListQueryOptions = {
			select: commonFields,
			filter: folderFilter,
		};

		const workflowQueryParameters: WorkflowListQueryOptions = {
			select: {
				...commonFields,
				description: true,
				updatedAt: true,
				createdAt: true,
				id: true,
				name: true,
			},
			filter: options.filter,
			workflowIdsIn: options.workflowIdsIn,
		};

		// For union, we need to have the same columns, so add NULL as description for folders
		const columnNames = [...Object.keys(workflowQueryParameters.select ?? {}), 'resource'];

		const { column: sortByColumn, direction: sortByDirection } = parseListQuerySortBy(
			options.sortBy ?? 'updatedAt:asc',
		);

		const foldersQuery = this.folderRepository
			.getManyQuery(folderQueryParameters)
			.addSelect('NULL', 'description') // Add NULL for description in folders
			.addSelect("'folder'", 'resource');

		// Restrict folders to projects in which the user can list folders.
		// When undefined (global access), no filtering is applied.
		if (accessibleProjectIds !== undefined) {
			if (accessibleProjectIds.length > 0) {
				foldersQuery.andWhere('folder.projectId IN (:...accessibleProjectIds)', {
					accessibleProjectIds,
				});
			} else {
				foldersQuery.andWhere('1 = 0');
			}
		}

		const workflowsQuery = this.getManyQueryWithSharingSubquery(
			user,
			sharingOptions,
			workflowQueryParameters,
		).addSelect("'workflow'", 'resource');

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
	async getMany(
		workflowIds: string[],
		options: WorkflowListQueryOptions = {},
	): Promise<WorkflowListResult['workflows']> {
		if (workflowIds.length === 0) {
			return [];
		}

		const query = this.getManyQuery(workflowIds, options);
		return await query.getMany();
	}

	async getManyAndCount(
		sharedWorkflowIds: string[],
		options: WorkflowListQueryOptions = {},
	): Promise<WorkflowListResult> {
		if (sharedWorkflowIds.length === 0) {
			return { workflows: [], count: 0 };
		}

		await this.expandParentFolderToSubtree(options, { onSearch: false });
		const query = this.getManyQuery(sharedWorkflowIds, options);
		const [workflows, count] = await query.getManyAndCount();
		return { workflows, count };
	}

	/**
	 * Get workflows with sharing permissions using a subquery instead of pre-fetched IDs.
	 * This combines the workflow and sharing queries into a single database query.
	 */
	async getManyAndCountWithSharingSubquery(
		user: User,
		sharingOptions: WorkflowSharingOptions,
		options: WorkflowListQueryOptions = {},
		/**
		 * Tags and shares to return as JSON arrays in the same statement, instead of selecting
		 * them through `options.select`, which joins them and repeats each workflow per row.
		 */
		collections?: WorkflowCollections,
	): Promise<WorkflowListResult> {
		await this.expandParentFolderToSubtree(options, { onSearch: false });
		const query = this.getManyQueryWithSharingSubquery(user, sharingOptions, options);

		if (!collections) {
			const [workflows, count] = await query.getManyAndCount();
			return { workflows, count };
		}

		const workflows = await getWithWorkflowCollections(query, collections);
		return { workflows, count: await query.getCount() };
	}

	/**
	 * Counts the workflows that `getManyAndCountWithSharingSubquery` returns for the same
	 * arguments, but does not load them.
	 */
	async countWithSharingSubquery(
		user: User,
		sharingOptions: WorkflowSharingOptions,
		options: WorkflowListQueryOptions = {},
	): Promise<number> {
		// The folder expansion changes the filter in place. A copy keeps the caller's filter as it is,
		// because the caller can run the list query with that filter at the same time.
		const countOptions = { ...options, filter: { ...options.filter } };
		await this.expandParentFolderToSubtree(countOptions, { onSearch: false });
		// Only the id is selected, so the query joins no folder, tag or owner that the count does not use.
		return await this.getManyQueryWithSharingSubquery(user, sharingOptions, {
			...countOptions,
			select: { id: true },
		}).getCount();
	}

	/**
	 * Build a query that filters workflows based on sharing permissions using a subquery.
	 */
	private getManyQueryWithSharingSubquery(
		user: User,
		sharingOptions: WorkflowSharingOptions,
		options: WorkflowListQueryOptions = {},
	): SelectQueryBuilder<WorkflowEntity> {
		const qb = this.createQueryBuilder('workflow');

		// Pass projectId from options to sharing options
		const projectId =
			typeof options.filter?.projectId === 'string' ? options.filter.projectId : undefined;
		const sharingOptionsWithProjectId = {
			...sharingOptions,
			projectId,
		};

		// Build the subquery for shared workflow IDs
		const sharedWorkflowSubquery = this.buildSharedWorkflowIdsSubquery(
			user,
			sharingOptionsWithProjectId,
		);

		// Apply the sharing filter using the subquery
		qb.andWhere(`workflow.id IN (${sharedWorkflowSubquery.getQuery()})`);
		qb.setParameters(sharedWorkflowSubquery.getParameters());

		// Apply other filters
		// For personal project and shared-with-me cases, projectId is already handled in the subquery
		// so we need to skip it to avoid double-filtering
		const shouldSkipProjectIdFilter =
			sharingOptions.isPersonalProject || sharingOptions.onlySharedWithMe;
		const filtersToApply =
			shouldSkipProjectIdFilter && options.filter
				? { ...options.filter, projectId: undefined }
				: options.filter;

		this.applyFilters(qb, filtersToApply);
		this.applyTriggerNodeTypesFilter(qb, options.filter?.triggerNodeTypes as string[] | undefined);
		this.applyPersonalProjectsOfOthersFilter(qb, user, options.filter);
		this.applyWorkflowIdsInFilter(qb, options.workflowIdsIn);
		this.applySelect(qb, options.select);
		this.applyRelations(qb, options.select);
		this.applySorting(qb, options.sortBy);
		this.applyPagination(qb, options);

		return qb;
	}

	private applyPersonalProjectsOfOthersFilter(
		qb: SelectQueryBuilder<WorkflowEntity>,
		user: User,
		filter: WorkflowListQueryOptions['filter'],
	): void {
		if (filter?.excludePersonalProjectsOfOthers !== true) return;

		const homeSubquery = this.manager
			.createQueryBuilder()
			.select('homeShare.workflowId')
			.from(SharedWorkflow, 'homeShare')
			.innerJoin(Project, 'homeProject', 'homeProject.id = homeShare.projectId')
			.where('homeShare.role = :homeShareRole')
			.andWhere('(homeProject.type = :homeTeamType OR homeProject.creatorId = :homeUserId)');

		qb.andWhere(`workflow.id IN (${homeSubquery.getQuery()})`, {
			homeShareRole: 'workflow:owner',
			homeTeamType: 'team',
			homeUserId: user.id,
		});
	}

	/**
	 * List the workflows that `parentWorkflowId` can call as sub-workflows. The
	 * list holds the workflows the user can read, plus the workflows whose
	 * caller policy names the parent explicitly (`any`, or an allowlist that
	 * contains the parent id).
	 *
	 * Only a minimal set of columns is loaded, because the callable rows can
	 * belong to projects that the user has no access to.
	 */
	async findCallableSubworkflows(
		user: User,
		sharingOptions: { scopes: Scope[]; projectRoles: string[]; workflowRoles: string[] },
		parentWorkflowId: string,
		options: { query?: string; triggerNodeTypes: string[]; skip: number; take: number },
	): Promise<{ workflows: WorkflowEntity[]; count: number }> {
		const sharedWorkflowSubquery = this.buildSharedWorkflowIdsSubquery(user, sharingOptions);
		const callableSubquery = this.buildCallablePolicySubquery(parentWorkflowId);

		const qb = this.createQueryBuilder('workflow')
			.select([
				'workflow.id',
				'workflow.name',
				'workflow.activeVersionId',
				'workflow.isArchived',
				'workflow.updatedAt',
			])
			.leftJoin('workflow.shared', 'owner', 'owner.role = :callableOwnerRole', {
				callableOwnerRole: 'workflow:owner',
			})
			.leftJoin('owner.project', 'ownerProject')
			.addSelect([
				'owner.workflowId',
				'owner.projectId',
				'owner.role',
				'ownerProject.id',
				'ownerProject.type',
				'ownerProject.name',
			])
			.where(
				`(workflow.id IN (${sharedWorkflowSubquery.getQuery()}) OR workflow.id IN (${callableSubquery.getQuery()}))`,
			)
			.setParameters({
				...sharedWorkflowSubquery.getParameters(),
				...callableSubquery.getParameters(),
			});

		// Match names only: the list can hold workflows the user cannot read, so
		// their descriptions must not affect the result.
		const searchWords = this.parseSearchWords(options.query);
		if (searchWords.length > 0) {
			const { conditions, parameters } = this.buildSearchConditions(
				searchWords,
				'LOWER(workflow.name)',
			);
			qb.andWhere(`(${conditions.join(' AND ')})`, parameters);
		}
		this.applyTriggerNodeTypesFilter(qb, options.triggerNodeTypes);
		qb.orderBy('workflow.updatedAt', 'DESC').skip(options.skip).take(options.take);

		const [workflows, count] = await qb.getManyAndCount();
		return { workflows, count };
	}

	/**
	 * Build a subquery returning IDs of workflows whose callerPolicy names the
	 * given `parentWorkflowId` explicitly.
	 *
	 * The `workflowsFromSameOwner` policy is left out on purpose: for a user who
	 * is not the owner, it would list workflows that the owner did not share.
	 * The owner can already read those workflows through the sharing subquery.
	 */
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	private buildCallablePolicySubquery(parentWorkflowId: string): SelectQueryBuilder<any> {
		const defaultPolicy = this.globalConfig.workflows.callerPolicyDefaultOption;
		const callerPolicy = this.settingsTextValue('cpw.settings', 'callerPolicy');
		const callerIds = this.settingsTextValue('cpw.settings', 'callerIds');

		const conditions = [
			`${callerPolicy} = 'any'`,
			// The allowlist must contain parentWorkflowId as a whole ID.
			`(${callerPolicy} = 'workflowsFromAList' AND (',' || REPLACE(${callerIds}, ' ', '') || ',') LIKE :cpCallerIdMembership ${LIKE_ESCAPE_CLAUSE})`,
		];
		if (defaultPolicy === 'any') {
			conditions.push(`${callerPolicy} IS NULL`);
		}

		return this.manager
			.createQueryBuilder()
			.select('cpw.id')
			.from(WorkflowEntity, 'cpw')
			.where(`(${conditions.join(' OR ')})`, {
				cpCallerIdMembership: `%,${escapeLike(parentWorkflowId)},%`,
			});
	}

	private settingsTextValue(field: string, key: string): string {
		return this.globalConfig.database.type === 'postgresdb'
			? `${field} ->> '${key}'`
			: `JSON_EXTRACT(${field}, '$.${key}')`;
	}

	/**
	 * Build a subquery that returns workflow IDs based on sharing permissions.
	 * Delegates to SharedWorkflowRepository.buildSharedWorkflowIdsSubquery.
	 */
	private buildSharedWorkflowIdsSubquery(
		user: User,
		sharingOptions: WorkflowSharingOptions & { projectId?: string },
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
	): SelectQueryBuilder<any> {
		return this.sharedWorkflowRepository.buildSharedWorkflowIdsSubquery(user, sharingOptions);
	}

	getManyQuery(workflowIds: string[], options: WorkflowListQueryOptions = {}) {
		const qb = this.createBaseQuery(workflowIds);

		this.applyFilters(qb, options.filter);
		this.applyTriggerNodeTypesFilter(qb, options.filter?.triggerNodeTypes as string[] | undefined);
		this.applyWorkflowIdsInFilter(qb, options.workflowIdsIn);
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
		filter?: WorkflowListQueryOptions['filter'],
	): void {
		this.applyIdsFilter(qb, filter);
		this.applyNameFilter(qb, filter);
		this.applyActiveFilter(qb, filter);
		this.applyIsArchivedFilter(qb, filter);
		this.applyTagsFilter(qb, filter);
		this.applyProjectFilter(qb, filter);
		this.applyParentFolderFilter(qb, filter);
		this.applyNodeTypesFilter(qb, filter);
		this.applyAvailableInMCPFilter(qb, filter);
		if (isCustomFieldsFilter(filter?.customFields)) {
			applyCustomFieldsFilter(qb, 'workflow', 'workflow.id', filter.customFields);
		}
	}

	private applyIdsFilter(
		qb: SelectQueryBuilder<WorkflowEntity>,
		filter: WorkflowListQueryOptions['filter'],
	): void {
		if (filter?.ids === undefined) return;

		const ids = isStringArray(filter.ids) ? filter.ids : [];

		qb.andWhere('workflow.id IN (:...filteredWorkflowIds)', {
			filteredWorkflowIds: ids.length > 0 ? ids : [''],
		});
	}

	private applyAvailableInMCPFilter(
		qb: SelectQueryBuilder<WorkflowEntity>,
		filter: WorkflowListQueryOptions['filter'],
	): void {
		if (typeof filter?.availableInMCP === 'boolean') {
			applyWorkflowBooleanSettingFilter(
				qb,
				this.globalConfig,
				'availableInMCP',
				filter.availableInMCP,
				{
					includeNullOnFalse: true,
				},
			);
		}
	}

	private applyTriggerNodeTypesFilter(
		qb: SelectQueryBuilder<WorkflowEntity>,
		triggerNodeTypes?: string[],
	): void {
		if (!triggerNodeTypes || triggerNodeTypes.length === 0) {
			return;
		}

		// Read the dependency index, not the `nodes` JSON. A text search in `nodes`
		// reads the full column of each workflow, and no index can serve it.
		// The rows of the published version decide for a published workflow.
		// The draft rows decide for a workflow that is not published, and for a
		// published workflow whose published version is not in the index yet.
		const indexedWorkflow = qb.escape('triggerDepWorkflow');
		const publishedVersionRows = this.manager
			.createQueryBuilder(WorkflowDependency, 'triggerDepPublished')
			.select('1')
			.where(`triggerDepPublished.workflowId = ${indexedWorkflow}.${qb.escape('id')}`)
			.andWhere(
				`triggerDepPublished.publishedVersionId = ${indexedWorkflow}.${qb.escape('activeVersionId')}`,
			);

		const subQuery = this.manager
			.createQueryBuilder(WorkflowDependency, 'triggerDep')
			.select('triggerDep.workflowId')
			.innerJoin(
				WorkflowEntity,
				'triggerDepWorkflow',
				'triggerDepWorkflow.id = triggerDep.workflowId',
			)
			.where('triggerDep.dependencyType = :triggerDepType', { triggerDepType: 'nodeType' })
			.andWhere('triggerDep.dependencyKey IN (:...triggerNodeTypes)', { triggerNodeTypes })
			.andWhere(
				'(triggerDep.publishedVersionId = triggerDepWorkflow.activeVersionId' +
					` OR (triggerDep.publishedVersionId IS NULL AND NOT EXISTS (${publishedVersionRows.getQuery()})))`,
			);

		qb.andWhere(`workflow.id IN (${subQuery.getQuery()})`);
		qb.setParameters(subQuery.getParameters());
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
	 * Builds search conditions and parameters for matching all of the search words
	 */
	private buildSearchConditions(
		searchWords: string[],
		fieldExpression = this.getFieldConcatExpression(),
	): {
		conditions: string[];
		parameters: Record<string, string>;
	} {
		const conditions = searchWords.map((_, index) => {
			return `${fieldExpression} LIKE :searchWord${index}`;
		});

		const parameters: Record<string, string> = {};
		searchWords.forEach((word, index) => {
			parameters[`searchWord${index}`] = `%${word}%`;
		});

		return { conditions, parameters };
	}

	/**
	 * Applies a name or description filter to the query builder.
	 * We are supporting searching by multiple words, where all of the words must match
	 */
	private applyNameFilter(
		qb: SelectQueryBuilder<WorkflowEntity>,
		filter: WorkflowListQueryOptions['filter'],
	): void {
		if (typeof filter?.name === 'string' && filter.name.trim() !== '') {
			qb.andWhere('workflow.name LIKE :name', { name: `%${filter.name.trim()}%` });
		}

		const searchWords = this.parseSearchWords(filter?.query);

		if (searchWords.length > 0) {
			const { conditions, parameters } = this.buildSearchConditions(searchWords);
			qb.andWhere(`(${conditions.join(' AND ')})`, parameters);
		}
	}

	private applyParentFolderFilter(
		qb: SelectQueryBuilder<WorkflowEntity>,
		filter: WorkflowListQueryOptions['filter'],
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
		filter: WorkflowListQueryOptions['filter'],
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
		filter: WorkflowListQueryOptions['filter'],
	): void {
		if (typeof filter?.isArchived === 'boolean') {
			qb.andWhere('workflow.isArchived = :isArchived', { isArchived: filter.isArchived });
		}
	}

	private applyTagsFilter(
		qb: SelectQueryBuilder<WorkflowEntity>,
		filter: WorkflowListQueryOptions['filter'],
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
		filter: WorkflowListQueryOptions['filter'],
	): void {
		if (typeof filter?.projectId === 'string' && filter.projectId !== '') {
			qb.innerJoin('workflow.shared', 'shared').andWhere('shared.projectId = :projectId', {
				projectId: filter.projectId,
			});
		}
	}

	private applyNodeTypesFilter(
		qb: SelectQueryBuilder<WorkflowEntity>,
		filter: WorkflowListQueryOptions['filter'],
	): void {
		const nodeTypes = isStringArray(filter?.nodeTypes) ? filter.nodeTypes : [];

		if (!nodeTypes.length) return;

		const subQuery = this.buildWorkflowIdsByNodeTypesSubQuery(nodeTypes);
		qb.andWhere(`workflow.id IN (${subQuery.getQuery()})`);
		qb.setParameters(subQuery.getParameters());
	}

	private buildWorkflowIdsByNodeTypesSubQuery(nodeTypes: string[]) {
		return this.manager
			.createQueryBuilder(WorkflowDependency, 'dep')
			.select('dep.workflowId')
			.distinct(true)
			.where('dep.dependencyType = :depType', { depType: 'nodeType' })
			.andWhere('dep.dependencyKey IN (:...nodeTypes)', { nodeTypes })
			.andWhere('dep.publishedVersionId IS NULL');
	}

	private applyWorkflowIdsInFilter(
		qb: SelectQueryBuilder<WorkflowEntity>,
		workflowIdsIn: WorkflowIdsQuery | null | undefined,
	): void {
		if (workflowIdsIn === undefined) return;
		if (workflowIdsIn === null) {
			qb.andWhere('1 = 0');
			return;
		}

		qb.andWhere(`workflow.id IN (${workflowIdsIn.query})`, workflowIdsIn.parameters);
	}

	private applyOwnedByRelation(
		qb: SelectQueryBuilder<WorkflowEntity>,
		includeProject: boolean,
	): void {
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
		]);

		if (!includeProject) return;

		qb.leftJoin('shared.project', 'project').addSelect([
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
			([field]) => !['ownedBy', 'shared', 'tags', 'parentFolder', 'activeVersion'].includes(field),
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
		const isDefaultSelect = select === undefined;
		const areTagsRequested = isDefaultSelect || select?.tags;
		const isOwnedByIncluded = isDefaultSelect || select?.ownedBy;
		const isSharedOnlyIncluded = !isOwnedByIncluded && select?.shared;
		const isParentFolderIncluded = isDefaultSelect || select?.parentFolder;
		const isActiveVersionIncluded = select?.activeVersion;

		if (isParentFolderIncluded) {
			qb.leftJoin('workflow.parentFolder', 'parentFolder').addSelect([
				'parentFolder.id',
				'parentFolder.name',
				'parentFolder.parentFolderId',
			]);
		}

		if (areTagsRequested) {
			this.applyTagsRelation(qb);
		}

		if (isOwnedByIncluded) {
			this.applyOwnedByRelation(qb, true);
		} else if (isSharedOnlyIncluded) {
			this.applyOwnedByRelation(qb, false);
		}

		if (isActiveVersionIncluded) {
			this.applyActiveVersionRelation(qb);
		}
	}

	private applyActiveVersionRelation(qb: SelectQueryBuilder<WorkflowEntity>): void {
		qb.leftJoin('workflow.activeVersion', 'activeVersion').addSelect([
			'activeVersion.versionId',
			'activeVersion.workflowId',
			'activeVersion.nodes',
			'activeVersion.connections',
			'activeVersion.nodeGroups',
			'activeVersion.authors',
			'activeVersion.name',
			'activeVersion.description',
			'activeVersion.autosaved',
			'activeVersion.createdAt',
			'activeVersion.updatedAt',
		]);
	}

	private applyTagsRelation(qb: SelectQueryBuilder<WorkflowEntity>): void {
		qb.leftJoin('workflow.tags', 'tags')
			.addSelect(['tags.id', 'tags.name', 'tags.createdAt', 'tags.updatedAt'])
			.addOrderBy('tags.createdAt', 'ASC');
	}

	private applySorting(qb: SelectQueryBuilder<WorkflowEntity>, sortBy?: string): void {
		if (!sortBy) {
			qb.orderBy('workflow.updatedAt', 'ASC').addOrderBy('workflow.id', 'ASC');
			return;
		}

		const { column, direction } = parseListQuerySortBy(sortBy);
		this.applySortingByColumn(qb, column, direction);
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
		} else if (this.isNullableColumn(column)) {
			qb.addSelect(`CASE WHEN workflow.${column} IS NULL THEN 1 ELSE 0 END`, 'workflow_null_sort')
				.orderBy('workflow_null_sort', 'ASC')
				.addOrderBy(`workflow.${column}`, direction);
		} else {
			qb.orderBy(`workflow.${column}`, direction);
		}

		// Equal values need a unique key so offset pages do not skip or repeat a row.
		if (column !== 'id') {
			qb.addOrderBy('workflow.id', 'ASC');
		}
	}

	private isNullableColumn(column: string): boolean {
		return this.metadata.findColumnWithPropertyPath(column)?.isNullable ?? false;
	}

	private applyPagination(
		qb: SelectQueryBuilder<WorkflowEntity>,
		options: WorkflowListQueryOptions,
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
		const wfExists = await this.existsBy({ id: workflowId });
		if (!wfExists) {
			throw new UserError(`Workflow "${workflowId}" not found.`);
		}

		if (newState) {
			return await this.createQueryBuilder()
				.update(WorkflowEntity)
				.set({
					activeVersionId: () => 'versionId',
					// oxlint-disable-next-line typescript/no-deprecated -- Keep the legacy active column in sync with publication state.
					active: true,
				})
				.where('id = :workflowId', { workflowId })
				.execute();
		} else {
			// oxlint-disable-next-line typescript/no-deprecated -- Keep the legacy active column in sync with publication state.
			return await this.update({ id: workflowId }, { active: false, activeVersionId: null });
		}
	}

	async findByActiveState(activeState: boolean) {
		return await this.findBy({ activeVersionId: activeState ? Not(IsNull()) : IsNull() });
	}

	async findIdsInFolders(folderIds: string[]): Promise<string[]> {
		const ids: string[] = [];

		for (const batch of chunkIds(folderIds)) {
			const workflows = await this.find({
				where: { parentFolder: { id: In(batch) } },
				select: { id: true },
			});
			ids.push(...workflows.map(({ id }) => id));
		}

		return ids;
	}

	async countByFolder(folderIds: string[]): Promise<Map<string, number>> {
		const counts = new Map<string, number>();

		for (const batch of chunkIds(folderIds)) {
			const rows = await this.createQueryBuilder('workflow')
				.select('workflow.parentFolderId', 'folderId')
				.addSelect('COUNT(workflow.id)', 'count')
				.where('workflow.parentFolderId IN (:...folderIds)', { folderIds: batch })
				.andWhere('workflow.isArchived = :isArchived', { isArchived: false })
				.groupBy('workflow.parentFolderId')
				.getRawMany<{ folderId: string; count: string }>();

			for (const row of rows) {
				counts.set(row.folderId, Number(row.count));
			}
		}

		return counts;
	}

	async relocateFolderContents(
		fromFolderId: string,
		toFolderId: string | null,
		ctx: OperationContext,
	): Promise<void> {
		await this.managerFor(ctx).update(
			WorkflowEntity,
			{ parentFolder: { id: fromFolderId } },
			{ parentFolder: toFolderId === null ? null : { id: toFolderId } },
		);
	}

	async moveArchivedFolderContentsToRoot(
		folderIds: string[],
		ctx: OperationContext,
	): Promise<void> {
		for (const batch of chunkIds(folderIds)) {
			await this.managerFor(ctx).update(
				WorkflowEntity,
				{ parentFolder: { id: In(batch) }, isArchived: true },
				{ parentFolder: null },
			);
		}
	}

	async findWorkflowsWithNodeType(nodeTypes: string[], includeNodes: boolean = false) {
		if (!nodeTypes?.length) return [];

		const qb = this.createQueryBuilder('workflow');
		const subQuery = this.buildWorkflowIdsByNodeTypesSubQuery(nodeTypes);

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
			.where(`workflow.id IN (${subQuery.getQuery()})`)
			.setParameters(subQuery.getParameters())
			.getMany();

		return workflows;
	}

	/**
	 * Find workflows that need draft indexing - unindexed (no draft entries in workflow_dependency),
	 * outdated (versionCounter <> workflowVersionId in workflow_dependency for drafts), or indexed
	 * by an older indexer version (indexVersionId < WORKFLOW_DEPENDENCY_INDEX_VERSION).
	 *
	 * The result is ordered by id. Give `afterId` to get the next page: a workflow that could not
	 * be indexed is returned again, so a caller that only uses the batch limit can loop.
	 */
	async findWorkflowsNeedingIndexing(
		batchSize?: number,
		afterId?: string,
	): Promise<WorkflowEntity[]> {
		const qb = this.createQueryBuilder('workflow');
		const workflowIdAlias = 'workflowId';
		const maxVersionIdAlias = 'maxVersionId';
		const minIndexVersionAlias = 'minIndexVersion';
		const depAlias = 'dep';

		// Only select columns needed for indexing to avoid loading large unused
		// JSON columns (connections, staticData, pinData) that can cause OOM.
		// `settings` holds the error workflow, which the indexer records.
		qb.select([
			'workflow.id',
			'workflow.versionCounter',
			'workflow.activeVersionId',
			'workflow.nodes',
			'workflow.settings',
		]);

		qb.leftJoin(
			(subQuery) => {
				return (
					subQuery
						.select('wd.workflowId', workflowIdAlias)
						.addSelect('MAX(wd.workflowVersionId)', maxVersionIdAlias)
						.addSelect('MIN(wd.indexVersionId)', minIndexVersionAlias)
						.from(WorkflowDependency, 'wd')
						// Only consider draft dependencies (publishedVersionId IS NULL)
						.where('wd.publishedVersionId IS NULL')
						.groupBy('wd.workflowId')
				);
			},
			depAlias,
			`workflow.id = ${qb.escape(depAlias)}.${qb.escape(workflowIdAlias)}`,
		);

		// Include workflows that are either:
		// 1. Unindexed (no draft dependency entries exist)
		// 2. Outdated (the indexed version is not the workflow version). An indexed version above
		//    the workflow version comes from an older import that lowered the version counter.
		// 3. Indexed by an older indexer version
		qb.where(
			new Brackets((sub) => {
				sub
					.where(`${qb.escape(depAlias)}.${qb.escape(workflowIdAlias)} IS NULL`)
					.orWhere(
						`workflow.versionCounter <> ${qb.escape(depAlias)}.${qb.escape(maxVersionIdAlias)}`,
					)
					.orWhere(`${qb.escape(depAlias)}.${qb.escape(minIndexVersionAlias)} < :indexVersion`, {
						indexVersion: WORKFLOW_DEPENDENCY_INDEX_VERSION,
					});
			}),
		);
		if (afterId !== undefined) {
			qb.andWhere('workflow.id > :afterId', { afterId });
		}
		qb.orderBy('workflow.id', 'ASC');
		if (batchSize) {
			qb.limit(batchSize);
		}

		return await qb.getMany();
	}

	/**
	 * Find active workflows that need published version indexing.
	 * These are workflows where:
	 * - activeVersionId IS NOT NULL (workflow is active/published)
	 * - No dependency rows exist with matching publishedVersionId = activeVersionId,
	 *   or the matching rows were written by an older indexer version
	 *
	 * This includes the activeVersion relation for efficiency.
	 *
	 * The result is ordered by id. Give `afterId` to get the next page.
	 */
	async findWorkflowsNeedingPublishedVersionIndexing(
		batchSize?: number,
		afterId?: string,
	): Promise<WorkflowEntity[]> {
		const qb = this.createQueryBuilder('workflow');
		const depAlias = 'dep';
		const publishedVersionIdAlias = 'publishedVersionId';
		const minIndexVersionAlias = 'minIndexVersion';

		// Only select columns needed for indexing to avoid loading large unused
		// JSON columns (connections, staticData, pinData) that can cause OOM.
		// For published version indexing we need the published version's nodes
		// (from activeVersion), not the draft nodes. `settings` holds the error workflow.
		qb.select([
			'workflow.id',
			'workflow.versionCounter',
			'workflow.activeVersionId',
			'workflow.settings',
		]);

		// Left join to find matching published version dependencies
		qb.leftJoin(
			(subQuery) => {
				return subQuery
					.select('wd.workflowId', 'workflowId')
					.addSelect('wd.publishedVersionId', publishedVersionIdAlias)
					.addSelect('MIN(wd.indexVersionId)', minIndexVersionAlias)
					.from(WorkflowDependency, 'wd')
					.where('wd.publishedVersionId IS NOT NULL')
					.groupBy('wd.workflowId')
					.addGroupBy('wd.publishedVersionId');
			},
			depAlias,
			`workflow.id = ${qb.escape(depAlias)}.${qb.escape('workflowId')} AND workflow.activeVersionId = ${qb.escape(depAlias)}.${qb.escape(publishedVersionIdAlias)}`,
		);

		// Only include active workflows whose published version dependency is
		// missing or was written by an older indexer version
		qb.where('workflow.activeVersionId IS NOT NULL').andWhere(
			`(${qb.escape(depAlias)}.${qb.escape(publishedVersionIdAlias)} IS NULL OR ${qb.escape(depAlias)}.${qb.escape(minIndexVersionAlias)} < :indexVersion)`,
			{ indexVersion: WORKFLOW_DEPENDENCY_INDEX_VERSION },
		);

		// Include the published version's nodes for indexing (skip connections to save memory).
		// The primary key (versionId) must be selected for TypeORM to hydrate the relation.
		qb.leftJoin('workflow.activeVersion', 'activeVersion');
		qb.addSelect(['activeVersion.versionId', 'activeVersion.nodes']);

		if (afterId !== undefined) {
			qb.andWhere('workflow.id > :afterId', { afterId });
		}
		qb.orderBy('workflow.id', 'ASC');
		if (batchSize) {
			qb.limit(batchSize);
		}

		return await qb.getMany();
	}

	/** Read the canonical published versions for publication status checks. */
	async findActiveVersionIds(
		workflowIds: string[],
		ctx: OperationContext = {},
	): Promise<Map<string, string | null>> {
		const versions = new Map<string, string | null>();
		for (const chunk of chunkIds(workflowIds)) {
			const workflows = await this.managerFor(ctx).find(WorkflowEntity, {
				where: { id: In(chunk) },
				select: ['id', 'activeVersionId'],
				loadEagerRelations: false,
			});
			for (const workflow of workflows) versions.set(workflow.id, workflow.activeVersionId);
		}
		return versions;
	}

	/** The published version and its node ids, with the workflow row locked against publication until the transaction ends. */
	async lockPublishedNodeIds(
		workflowId: string,
		ctx: OperationContext,
	): Promise<{ versionId: string; nodeIds: Set<string> } | undefined> {
		const manager = this.managerFor(ctx);
		const query = manager
			.createQueryBuilder(WorkflowEntity, 'workflow')
			.select(['workflow.id', 'workflow.activeVersionId'])
			.where('workflow.id = :workflowId', { workflowId });
		// SQLite serialises writes, so no lock is needed there.
		if (this.globalConfig.database.type === 'postgresdb') query.setLock('pessimistic_write');
		const workflow = await query.getOne();

		let version: Pick<WorkflowHistory, 'versionId' | 'nodes'> | null = null;
		if (workflow?.activeVersionId) {
			version = await manager.findOne(WorkflowHistory, {
				select: ['versionId', 'nodes'],
				where: { versionId: workflow.activeVersionId },
			});
		}
		return version
			? { versionId: version.versionId, nodeIds: new Set(version.nodes.map((node) => node.id)) }
			: undefined;
	}

	/**
	 * Returns if the workflow is stored as `active`.
	 *
	 * @important Do not confuse with `ActiveWorkflowTriggers.isActive()`,
	 * which checks if the workflow is active in memory.
	 */
	async isActive(workflowId: string) {
		const workflow = await this.findOne({ select: ['activeVersionId'], where: { id: workflowId } });

		return !!workflow?.activeVersionId;
	}
}
