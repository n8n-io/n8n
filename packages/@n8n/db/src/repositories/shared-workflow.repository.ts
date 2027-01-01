import { Service } from '@n8n/di';
import {
	hasGlobalScope,
	PROJECT_OWNER_ROLE_SLUG,
	type Scope,
	type WorkflowSharingRole,
} from '@n8n/permissions';
import { DataSource, In, Not } from '@n8n/typeorm';
import type { EntityManager, FindOptionsWhere, SelectQueryBuilder } from '@n8n/typeorm';

import { BaseRepository } from './base-repository';
import {
	type PublishHistoryScope,
	WorkflowPublishHistoryRepository,
} from './workflow-publish-history.repository';
import type { User } from '../entities';
import { Project, ProjectRelation, SharedWorkflow } from '../entities';
import { type OperationContext, TransactionRunner } from '../services/transaction';
import { chunkIds } from '../utils/chunk-ids';
import { getWithWorkflowCollections } from '../utils/workflow-collections';

export type WorkflowImportAccess = { user: User; projectRoles: string[]; workflowRoles: string[] };

@Service()
export class SharedWorkflowRepository extends BaseRepository<SharedWorkflow> {
	constructor(
		dataSource: DataSource,
		transactionRunner: TransactionRunner,
		private readonly workflowPublishHistoryRepository: WorkflowPublishHistoryRepository,
	) {
		super(SharedWorkflow, dataSource.manager, transactionRunner);
	}

	async findWorkflowIdsForGlobalAccess(projectId?: string): Promise<string[]> {
		const rows = await this.find({
			select: ['workflowId'],
			...(projectId ? { where: { projectId } } : {}),
		});
		return rows.map(({ workflowId }) => workflowId);
	}

	async findWorkflowIdsAccessibleToUser({
		userId,
		workflowRoleSlugs,
		projectRoleSlugs,
		projectId,
	}: {
		userId: string;
		workflowRoleSlugs: string[];
		projectRoleSlugs: string[];
		projectId?: string;
	}): Promise<string[]> {
		const rows = await this.find({
			where: {
				role: In(workflowRoleSlugs),
				project: {
					id: projectId ?? undefined,
					projectRelations: {
						userId,
						role: { slug: In(projectRoleSlugs) },
					},
				},
			},
			select: ['workflowId'],
		});
		return rows.map(({ workflowId }) => workflowId);
	}

	async findWorkflowIdsSharedWithUser(userId: string): Promise<string[]> {
		const rows = await this.find({
			select: ['workflowId'],
			where: {
				role: 'workflow:editor',
				project: {
					projectRelations: {
						userId,
						role: { slug: PROJECT_OWNER_ROLE_SLUG },
					},
				},
			},
		});
		return rows.map(({ workflowId }) => workflowId);
	}

	async findOwnedWorkflowIdsInPersonalProject(userId: string): Promise<string[]> {
		const rows = await this.find({
			select: ['workflowId'],
			where: {
				role: 'workflow:owner',
				project: {
					projectRelations: {
						userId,
						role: { slug: PROJECT_OWNER_ROLE_SLUG },
					},
				},
			},
		});
		return rows.map(({ workflowId }) => workflowId);
	}

	async findOwnedWorkflowRemovalCandidates(
		projectId: string,
		workflowIds: string[],
		options: { includeArchived?: boolean } = {},
	): Promise<Array<{ id: string; name: string; parentFolderId: string | null }>> {
		const candidates: Array<{ id: string; name: string; parentFolderId: string | null }> = [];

		for (const chunk of chunkIds([...new Set(workflowIds)])) {
			const rows = await this.find({
				where: {
					projectId,
					workflowId: In(chunk),
					role: 'workflow:owner',
					...(options.includeArchived ? {} : { workflow: { isArchived: false } }),
				},
				relations: { workflow: { parentFolder: true } },
				select: {
					workflowId: true,
					workflow: { id: true, name: true, parentFolder: { id: true } },
				},
			});
			for (const { workflow } of rows) {
				candidates.push({
					id: workflow.id,
					name: workflow.name,
					parentFolderId: workflow.parentFolder?.id ?? null,
				});
			}
		}

		return candidates;
	}

	/**
	 * SharedWorkflow maps workflows to projects, so user access is checked through
	 * project relations with the supplied project roles.
	 */
	async findWorkflowIdsInUserProjects(
		workflowIds: string[],
		userId: string,
		projectRoleSlugs: string[],
	): Promise<Set<string>> {
		if (workflowIds.length === 0 || projectRoleSlugs.length === 0) return new Set();

		const found = new Set<string>();
		for (const chunk of chunkIds(workflowIds)) {
			const rows = await this.find({
				select: { workflowId: true },
				where: {
					workflowId: In(chunk),
					project: { projectRelations: { userId, role: { slug: In(projectRoleSlugs) } } },
				},
			});
			for (const row of rows) {
				found.add(row.workflowId);
			}
		}

		return found;
	}

	/** IDs of the workflows owned by any of the given projects. */
	async findOwnedWorkflowIdsByProjects(
		projectIds: string[],
		ctx: OperationContext = {},
	): Promise<string[]> {
		if (projectIds.length === 0) return [];

		const rows = await this.managerFor(ctx).find(SharedWorkflow, {
			select: { workflowId: true },
			where: { projectId: In(projectIds), role: 'workflow:owner' },
		});

		return rows.map(({ workflowId }) => workflowId);
	}

	/** Owner project of each workflow, keyed by workflow id. */
	async findOwnerProjectsByWorkflowIds(
		workflowIds: string[],
		ctx: OperationContext = {},
	): Promise<Map<string, Project>> {
		const ownerRows: SharedWorkflow[] = [];

		for (const chunk of chunkIds(workflowIds)) {
			ownerRows.push(
				...(await this.managerFor(ctx).find(SharedWorkflow, {
					where: { workflowId: In(chunk), role: 'workflow:owner' },
					relations: { project: true },
				})),
			);
		}

		return new Map(ownerRows.map(({ workflowId, project }) => [workflowId, project]));
	}

	/** Summary of a workflow owned by the given project, or null when the project does not own it. */
	async findOwnedWorkflowSummary(
		projectId: string,
		workflowId: string,
	): Promise<{ id: string; name: string; isArchived: boolean } | null> {
		const row = await this.findOne({
			where: {
				projectId,
				workflowId,
				role: 'workflow:owner',
			},
			relations: { workflow: true },
			select: {
				projectId: true,
				workflowId: true,
				role: true,
				workflow: { id: true, name: true, isArchived: true },
			},
		});
		if (!row?.workflow) return null;
		return {
			id: row.workflow.id,
			name: row.workflow.name,
			isArchived: row.workflow.isArchived,
		};
	}

	async findSharingRole(
		userId: string,
		workflowId: string,
	): Promise<WorkflowSharingRole | undefined> {
		const sharing = await this.findOne({
			// NOTE: We have to select everything that is used in the `where` clause. Otherwise typeorm will create an invalid query and we get this error:
			//       QueryFailedError: SQLITE_ERROR: no such column: distinctAlias.SharedWorkflow_...
			select: {
				role: true,
				workflowId: true,
				projectId: true,
			},
			where: {
				workflowId,
				project: { projectRelations: { role: { slug: PROJECT_OWNER_ROLE_SLUG }, userId } },
			},
		});

		return sharing?.role;
	}

	async makeOwnerOfAllWorkflows(project: Project) {
		return await this.update(
			{
				projectId: Not(project.id),
				role: 'workflow:owner',
			},
			{ project },
		);
	}

	async makeOwner(workflowIds: string[], projectId: string, trx?: EntityManager) {
		trx = trx ?? this.manager;

		return await trx.upsert(
			SharedWorkflow,
			workflowIds.map(
				(workflowId) =>
					({
						workflowId,
						projectId,
						role: 'workflow:owner',
					}) as const,
			),

			['projectId', 'workflowId'],
		);
	}

	/** Assigns the imported owner. Returns true only for a transfer from another project. */
	async syncImportedWorkflowOwner(
		workflowId: string,
		targetProjectId: string,
		ctx: OperationContext = {},
	): Promise<boolean> {
		return await this.runInTransaction(ctx, async (manager, txCtx) => {
			const ownerProjectId = await this.getWorkflowOwningProjectId(workflowId, txCtx);
			if (ownerProjectId === targetProjectId) return false;

			if (ownerProjectId !== undefined) {
				await this.deleteByIds([workflowId], ownerProjectId, manager);
			}
			await this.makeOwner([workflowId], targetProjectId, manager);
			return ownerProjectId !== undefined;
		});
	}

	async deleteByIds(sharedWorkflowIds: string[], projectId: string, trx?: EntityManager) {
		trx = trx ?? this.manager;

		return await trx.delete(SharedWorkflow, {
			projectId,
			workflowId: In(sharedWorkflowIds),
		});
	}

	/**
	 * Find the IDs of all the projects where a workflow is accessible.
	 */
	async findProjectIds(workflowId: string) {
		const rows = await this.find({ where: { workflowId }, select: ['projectId'] });

		const projectIds = rows.reduce<string[]>((acc, row) => {
			if (row.projectId) acc.push(row.projectId);
			return acc;
		}, []);

		return [...new Set(projectIds)];
	}

	/** Find the IDs of the team projects a workflow is in, as home or shared with. */
	async findTeamProjectIds(workflowId: string) {
		const rows = await this.find({
			where: { workflowId, project: { type: 'team' } },
			relations: { project: true },
			select: { projectId: true, project: { id: true } },
		});

		return [...new Set(rows.map((row) => row.projectId))];
	}

	/**
	 * Find the IDs of all the projects where a workflow is shared with one of
	 * the given sharing roles.
	 */
	async findProjectIdsByRole(workflowId: string, roles: string[]) {
		const rows = await this.find({
			where: { workflowId, role: In(roles) },
			select: ['projectId'],
		});

		const projectIds = rows.reduce<string[]>((acc, row) => {
			if (row.projectId) acc.push(row.projectId);
			return acc;
		}, []);

		return [...new Set(projectIds)];
	}

	/** Reads one column and no relation. Pass `ctx` inside a transaction. */
	async getWorkflowOwningProjectId(workflowId: string, ctx: OperationContext = {}) {
		const row = await this.managerFor(ctx).findOne(SharedWorkflow, {
			select: { projectId: true },
			where: { workflowId, role: 'workflow:owner' },
		});
		return row?.projectId;
	}

	/** Whether the project owns every workflow. Pass `ctx` inside a transaction. */
	async isOwnerOfAllWorkflows(
		projectId: string,
		workflowIds: string[],
		ctx: OperationContext = {},
	): Promise<boolean> {
		const uniqueIds = [...new Set(workflowIds)];
		let ownedCount = 0;
		for (const chunk of chunkIds(uniqueIds)) {
			ownedCount += await this.managerFor(ctx).count(SharedWorkflow, {
				where: { projectId, workflowId: In(chunk), role: 'workflow:owner' },
			});
		}
		return ownedCount === uniqueIds.length;
	}

	/**
	 * Pass `ctx` when calling from inside a transaction — the read then runs on that
	 * transaction's connection instead of checking out a second one, which would
	 * deadlock a single-connection pool.
	 */
	async getWorkflowOwningProject(workflowId: string, ctx: OperationContext = {}) {
		return (
			await this.managerFor(ctx).findOne(SharedWorkflow, {
				where: { workflowId, role: 'workflow:owner' },
				relations: { project: true },
			})
		)?.project;
	}

	async getRelationsByWorkflowIdsAndProjectIds(workflowIds: string[], projectIds: string[]) {
		return await this.find({
			where: {
				workflowId: In(workflowIds),
				projectId: In(projectIds),
			},
		});
	}

	async getAllRelationsForWorkflows(workflowIds: string[]) {
		return await this.find({
			where: {
				workflowId: In(workflowIds),
			},
			relations: ['project'],
		});
	}

	async getSharedPersonalWorkflowsCount(): Promise<number> {
		return await this.createQueryBuilder('sw')
			.innerJoin('sw.project', 'project')
			.where('sw.role = :role', { role: 'workflow:owner' })
			.andWhere('project.type = :type', { type: 'personal' })
			.andWhere((qb) => {
				const subQuery = qb
					.subQuery()
					.select('1')
					.from(SharedWorkflow, 'other')
					.where('other.workflowId = sw.workflowId')
					.andWhere('other.projectId != sw.projectId')
					.getQuery();
				return `EXISTS ${subQuery}`;
			})
			.getCount();
	}

	/** Read generated fields through the new owner shares. The caller has the workflow content. */
	async findNewWorkflowMetadata(
		workflowIds: string[],
		where: FindOptionsWhere<SharedWorkflow>,
		ctx: OperationContext,
	) {
		const shares = await this.managerFor(ctx).find(SharedWorkflow, {
			where: { ...where, workflowId: In(workflowIds) },
			relations: { workflow: true },
			select: {
				workflowId: true,
				workflow: {
					id: true,
					createdAt: true,
					updatedAt: true,
					versionCounter: true,
					triggerCount: true,
					activeVersionId: true,
				},
			},
		});
		return new Map(
			shares.map(({ workflow }) => {
				const { id, createdAt, updatedAt, versionCounter, triggerCount, activeVersionId } =
					workflow;
				return [id, { createdAt, updatedAt, versionCounter, triggerCount, activeVersionId }];
			}),
		);
	}

	async findWorkflowWithOptions(
		workflowId: string,
		options: {
			where?: FindOptionsWhere<SharedWorkflow>;
			includeTags?: boolean;
			includeParentFolder?: boolean;
			includeActiveVersion?: boolean;
			publishHistory?: PublishHistoryScope;
		} & ({ em?: EntityManager; ctx?: never } | { ctx?: OperationContext; em?: never }) = {},
	) {
		const {
			where = {},
			includeTags = false,
			includeParentFolder = false,
			includeActiveVersion = false,
			publishHistory = 'all',
			ctx = {},
			em = this.managerFor(ctx),
		} = options;

		// One statement reads the share the user reaches the workflow through, the workflow, its
		// one-row relations, shares and tags, so the access check covers all of it.
		const qb = em
			.createQueryBuilder(SharedWorkflow, 'sharedWorkflow')
			.innerJoinAndSelect('sharedWorkflow.workflow', 'workflow')
			.setFindOptions({ where: { workflowId, ...where } })
			// Every join has at most one row per share row, so a plain LIMIT picks one share
			// without the extra DISTINCT query TypeORM runs for `findOne` with joins.
			.limit(1);
		if (includeParentFolder) qb.leftJoinAndSelect('workflow.parentFolder', 'parentFolder');
		if (includeActiveVersion) qb.leftJoinAndSelect('workflow.activeVersion', 'activeVersion');

		const [sharedWorkflow] = await getWithWorkflowCollections(
			qb,
			{ shared: { project: true }, tags: includeTags },
			({ workflow }) => workflow,
		);
		if (!sharedWorkflow) return null;

		const activeVersion = sharedWorkflow.workflow.activeVersion;
		if (activeVersion && publishHistory !== 'none') {
			activeVersion.workflowPublishHistory =
				await this.workflowPublishHistoryRepository.findByVersion(
					workflowId,
					activeVersion.versionId,
					publishHistory,
					em,
				);
		}

		return sharedWorkflow;
	}

	/** Return the IDs the user can still access. Hold the grants until commit. */
	async lockImportAccess(
		ids: string[],
		{ user, projectRoles, workflowRoles }: WorkflowImportAccess,
		scope: 'workflow:update' | 'workflow:publish',
		ctx: OperationContext,
	) {
		if (!ids.length || hasGlobalScope(user, scope)) return new Set(ids);
		if (!projectRoles.length || !workflowRoles.length) return new Set<string>();

		const shares = this.buildSharedWorkflowIdsSubquery(
			user,
			{
				globalScopes: [scope],
				projectRoles,
				workflowRoles,
			},
			ctx,
		)
			.select('sw.workflowId', 'id')
			.andWhere('sw.workflowId IN (:...ids)', { ids })
			.orderBy('sw.workflowId')
			.addOrderBy('sw.projectId');
		if (this.managerFor(ctx).connection.options.type === 'postgres') {
			shares.setLock('pessimistic_read', undefined, ['sw', 'pr']);
		}
		const rows = await shares.getRawMany<{ id: string }>();
		return new Set(rows.map(({ id }) => id));
	}

	/**
	 * Build a subquery that returns workflow IDs based on sharing permissions.
	 * This replicates the logic from WorkflowSharingService but as a subquery.
	 */
	buildSharedWorkflowIdsSubquery(
		user: User,
		sharingOptions: {
			scopes?: Scope[];
			/** Scopes that grant access without a share. Defaults to workflow read. */
			globalScopes?: Scope[];
			projectRoles?: string[];
			workflowRoles?: string[];
			isPersonalProject?: boolean;
			personalProjectOwnerId?: string;
			onlySharedWithMe?: boolean;
			projectId?: string;
		},
		ctx: OperationContext = {},
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
	): SelectQueryBuilder<any> {
		const {
			globalScopes,
			projectRoles,
			workflowRoles,
			isPersonalProject,
			personalProjectOwnerId,
			onlySharedWithMe,
			projectId,
		} = sharingOptions;

		const subquery = this.managerFor(ctx)
			.createQueryBuilder()
			.select('sw.workflowId')
			.from(SharedWorkflow, 'sw');

		// Handle different sharing scenarios
		// Check explicit filters first (isPersonalProject, onlySharedWithMe) before falling back to user's global permissions
		if (isPersonalProject) {
			// Personal project - get owned workflows using the project owner's ID (not the requesting user's)
			const ownerUserId = personalProjectOwnerId ?? user.id;
			subquery
				.innerJoin(Project, 'p', 'sw.projectId = p.id')
				.innerJoin(ProjectRelation, 'pr', 'pr.projectId = p.id')
				.where('sw.role = :ownerRole', { ownerRole: 'workflow:owner' })
				.andWhere('pr.userId = :subqueryUserId', { subqueryUserId: ownerUserId })
				.andWhere('pr.role = :projectOwnerRole', { projectOwnerRole: PROJECT_OWNER_ROLE_SLUG });
		} else if (onlySharedWithMe) {
			// Shared with me - workflows shared (as editor) to user's personal project
			subquery
				.innerJoin(Project, 'p', 'sw.projectId = p.id')
				.innerJoin(ProjectRelation, 'pr', 'pr.projectId = p.id')
				.where('sw.role = :editorRole', { editorRole: 'workflow:editor' })
				.andWhere('pr.userId = :subqueryUserId', { subqueryUserId: user.id })
				.andWhere('pr.role = :projectOwnerRole', { projectOwnerRole: PROJECT_OWNER_ROLE_SLUG });
		} else if (!hasGlobalScope(user, globalScopes ?? ['workflow:read'], { mode: 'allOf' })) {
			// Standard sharing based on roles (global-scope users need no additional filtering)
			if (!workflowRoles || !projectRoles) {
				throw new Error('workflowRoles and projectRoles are required when not using special cases');
			}
			if (globalScopes && (workflowRoles.length === 0 || projectRoles.length === 0)) {
				return subquery.where('1 = 0');
			}

			subquery
				.innerJoin(Project, 'p', 'sw.projectId = p.id')
				.innerJoin(ProjectRelation, 'pr', 'pr.projectId = p.id')
				.where('sw.role IN (:...workflowRoles)', { workflowRoles })
				.andWhere('pr.userId = :subqueryUserId', { subqueryUserId: user.id })
				.andWhere('pr.role IN (:...projectRoles)', { projectRoles });
		}

		// Apply project filter across all branches (except onlySharedWithMe which is personal-project scoped)
		if (!onlySharedWithMe && projectId) {
			subquery.andWhere('sw.projectId = :subqueryProjectId', { subqueryProjectId: projectId });
		}

		return subquery;
	}
}
