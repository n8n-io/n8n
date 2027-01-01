import { DatabaseConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import {
	DataSource,
	Equal,
	In,
	IsNull,
	LessThan,
	LessThanOrEqual,
	MoreThan,
	Not,
	type EntityManager,
} from '@n8n/typeorm';
import chunk from 'lodash/chunk';
import { MESSAGE_AN_AGENT_NODE_TYPE, MESSAGE_AN_AGENT_TOOL_NODE_TYPE } from 'n8n-workflow';

import { BaseRepository } from './base-repository';
import { SharedWorkflowRepository } from './shared-workflow.repository';
import type { User } from '../entities';
import {
	SharedWorkflow,
	WorkflowDependency,
	WorkflowEntity,
	WORKFLOW_DEPENDENCY_INDEX_VERSION,
} from '../entities';
import { type OperationContext, TransactionRunner } from '../services/transaction';

/**
 * Which workflows an aggregate over the index may span. The roles come from the caller
 * because they are derived from scopes, which live above this layer; everything else about
 * readability is decided here by the same subquery the workflow listing uses.
 */
export interface NodeUsageScope {
	/** Project roles carrying `workflow:read`, as `RoleService.rolesWithScope` returns them. */
	projectRoles: string[];
	/** Workflow roles carrying `workflow:read`. */
	workflowRoles: string[];
	/** Narrow to a single project. Omit to span every project the user can read. */
	projectId?: string;
}

/**
 * Helper class to collect workflow dependencies before writing them to the database.
 */
export class WorkflowDependencies {
	readonly dependencies: WorkflowDependency[] = [];

	constructor(
		readonly workflowId: string,
		readonly workflowVersionId: number | undefined,
		readonly publishedVersionId: string | null = null,
	) {}

	add(dependency: {
		dependencyType: string;
		dependencyKey: string | null;
		dependencyInfo: Record<string, unknown> | null;
	}) {
		const dep = new WorkflowDependency();
		Object.assign(dep, dependency);
		Object.assign(dep, {
			workflowId: this.workflowId,
			workflowVersionId: this.workflowVersionId,
			publishedVersionId: this.publishedVersionId,
			indexVersionId: WORKFLOW_DEPENDENCY_INDEX_VERSION,
		});
		this.dependencies.push(dep);
	}
}

class WorkflowDependencyTable extends BaseRepository<WorkflowDependency> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(WorkflowDependency, dataSource.manager, transactionRunner);
	}
}

@Service()
export class WorkflowDependencyRepository {
	private readonly table: WorkflowDependencyTable;

	constructor(
		dataSource: DataSource,
		transactionRunner: TransactionRunner,
		private readonly databaseConfig: DatabaseConfig,
		private readonly sharedWorkflowRepository: SharedWorkflowRepository,
	) {
		this.table = new WorkflowDependencyTable(dataSource, transactionRunner);
	}

	async isCalledBy(workflowId: string, publishedVersionIds: string[], ctx: OperationContext) {
		return await this.table.managerFor(ctx).existsBy(WorkflowDependency, {
			publishedVersionId: In(publishedVersionIds),
			dependencyType: 'workflowCall',
			dependencyKey: workflowId,
		});
	}

	async findWorkflowCalls(callerWorkflowIds: string[], ctx: OperationContext) {
		const rows = await this.table.managerFor(ctx).find(WorkflowDependency, {
			where: { workflowId: In(callerWorkflowIds), dependencyType: 'workflowCall' },
			select: ['workflowId', 'dependencyKey'],
		});
		return rows.map(({ workflowId, dependencyKey }) => ({
			callerWorkflowId: workflowId,
			calledWorkflowId: dependencyKey,
		}));
	}

	/**
	 * Every non-archived workflow with a Message an Agent node that calls the agent,
	 * one entry per workflow. Only workflows that the agent's project owns can run the agent,
	 * so other workflows are skipped. Not filtered by access: the caller checks access.
	 * `published` is true when the published version of the workflow calls the agent.
	 */
	async findWorkflowsCallingAgent(
		agentId: string,
		projectId: string,
		ctx: OperationContext,
	): Promise<Array<{ workflowId: string; workflowName: string; published: boolean }>> {
		const rows = await this.table
			.managerFor(ctx)
			.createQueryBuilder(WorkflowDependency, 'dependency')
			.innerJoin(WorkflowEntity, 'workflow', 'workflow.id = dependency.workflowId')
			.innerJoin(
				SharedWorkflow,
				'shared',
				'shared.workflowId = dependency.workflowId AND shared.role = :ownerRole AND shared.projectId = :projectId',
				{ ownerRole: 'workflow:owner', projectId },
			)
			.select('dependency.workflowId', 'workflowId')
			.addSelect('workflow.name', 'workflowName')
			.addSelect('dependency.publishedVersionId', 'publishedVersionId')
			.where('dependency.dependencyType = :dependencyType', { dependencyType: 'nodeType' })
			.andWhere('dependency.dependencyKey IN (:...nodeTypes)', {
				nodeTypes: [MESSAGE_AN_AGENT_NODE_TYPE, MESSAGE_AN_AGENT_TOOL_NODE_TYPE],
			})
			.andWhere(`${this.agentIdFromDependencyInfo()} = :agentId`, { agentId })
			.andWhere('workflow.isArchived = :isArchived', { isArchived: false })
			.andWhere(
				'(dependency.publishedVersionId IS NULL OR dependency.publishedVersionId = workflow.activeVersionId)',
			)
			.getRawMany<{
				workflowId: string;
				workflowName: string;
				publishedVersionId: string | null;
			}>();

		const byWorkflow = new Map<
			string,
			{ workflowId: string; workflowName: string; published: boolean }
		>();
		for (const row of rows) {
			const entry = byWorkflow.get(row.workflowId) ?? {
				workflowId: row.workflowId,
				workflowName: row.workflowName,
				published: false,
			};
			if (row.publishedVersionId !== null) entry.published = true;
			byWorkflow.set(row.workflowId, entry);
		}

		return [...byWorkflow.values()].sort((a, b) => a.workflowName.localeCompare(b.workflowName));
	}

	/** SQL that reads `dependencyInfo.agentId`. The JSON syntax depends on the database. */
	private agentIdFromDependencyInfo(): string {
		return this.databaseConfig.type === 'postgresdb'
			? 'dependency."dependencyInfo"->>\'agentId\''
			: "json_extract(dependency.dependencyInfo, '$.agentId')";
	}

	async findDependenciesForResources(
		resourceIds: string[],
		incomingTypes: Array<WorkflowDependency['dependencyType']>,
		includeOutgoing: boolean,
		ctx: OperationContext,
	): Promise<
		Array<
			Pick<
				WorkflowDependency,
				'workflowId' | 'dependencyType' | 'dependencyKey' | 'publishedVersionId'
			>
		>
	> {
		return await this.table.managerFor(ctx).find(WorkflowDependency, {
			where: [
				...(includeOutgoing
					? [
							{
								workflowId: In(resourceIds),
								dependencyType: In([
									'credentialId',
									'dataTableId',
									'errorWorkflow',
									'workflowCall',
								]),
							},
						]
					: []),
				{
					dependencyKey: In(resourceIds),
					dependencyType: In(incomingTypes),
				},
			],
			select: ['workflowId', 'dependencyType', 'dependencyKey', 'publishedVersionId'],
		});
	}

	/**
	 * How many workflows in scope use each node type, most-used first.
	 *
	 * Answers "what does this project reach for" from the index instead of by fetching every
	 * workflow and reading its nodes, which is the only other route: the workflow listing filters
	 * on name alone.
	 */
	async countNodeTypeUsage(
		user: User,
		scope: NodeUsageScope,
		limit: number,
		ctx: OperationContext,
	): Promise<{
		workflowsInScope: number;
		nodeTypes: Array<{ nodeType: string; workflowCount: number }>;
		truncated: boolean;
	}> {
		const rows = await this.buildScopedDependencyQuery(user, scope, ctx)
			.andWhere('dependency.dependencyType = :dependencyType', { dependencyType: 'nodeType' })
			.select('dependency.dependencyKey', 'nodeType')
			// DISTINCT because three HTTP Request nodes in one workflow are one user of the type,
			// and because a workflow shared into several projects matches the scope subquery once
			// per row it holds there.
			.addSelect('COUNT(DISTINCT dependency.workflowId)', 'workflowCount')
			.groupBy('dependency.dependencyKey')
			.orderBy('COUNT(DISTINCT dependency.workflowId)', 'DESC')
			.addOrderBy('dependency.dependencyKey', 'ASC')
			// One over the limit, so a cut list is reported as cut rather than guessed at. The
			// histogram has to be bounded: an instance-wide read on a large estate would otherwise
			// return hundreds of rows, which is the cost this surface exists to avoid.
			.limit(limit + 1)
			.getRawMany<{ nodeType: string; workflowCount: number | string }>();

		// Two queries, not one transaction: the counts and the denominator can disagree by a
		// workflow if one is written between them. Reading both here still beats making every
		// caller pair them up, and the drift is a row, not a wrong shape.
		const workflowsInScope = await this.countWorkflowsInScope(user, scope, ctx);

		return {
			workflowsInScope,
			nodeTypes: rows.slice(0, limit).map((row) => ({
				nodeType: row.nodeType,
				workflowCount: Number(row.workflowCount),
			})),
			truncated: rows.length > limit,
		};
	}

	/**
	 * How many workflows the counts are out of. Every indexed workflow carries at least a
	 * `workflowIndexed` placeholder row, so counting index rows without a type filter counts
	 * workflows; one not yet indexed is absent from the numerator and the denominator alike.
	 */
	async countWorkflowsInScope(
		user: User,
		scope: NodeUsageScope,
		ctx: OperationContext,
	): Promise<number> {
		const total = await this.buildScopedDependencyQuery(user, scope, ctx)
			.select('COUNT(DISTINCT dependency.workflowId)', 'total')
			.getRawOne<{ total: number | string }>();

		// Postgres returns COUNT as a bigint string.
		return Number(total?.total ?? 0);
	}

	/**
	 * Which workflows in scope use a given node type, most recently updated first.
	 *
	 * The rung below the histogram: once it says a node type is the house choice, this says which
	 * workflow to read as the current example.
	 */
	async findWorkflowsUsingNodeType(
		user: User,
		scope: NodeUsageScope,
		nodeType: string,
		limit: number,
		ctx: OperationContext,
	): Promise<Array<{ workflowId: string; name: string; updatedAt: Date }>> {
		const rows = await this.buildScopedDependencyQuery(user, scope, ctx)
			.andWhere('dependency.dependencyType = :dependencyType', { dependencyType: 'nodeType' })
			.andWhere('dependency.dependencyKey = :nodeType', { nodeType })
			.select('dependency.workflowId', 'workflowId')
			// Grouped because the same workflow can hold several rows for one node type, so the
			// aggregates pick a single name and timestamp per workflow.
			.addSelect('MAX(workflow.name)', 'name')
			.addSelect('MAX(workflow.updatedAt)', 'updatedAt')
			.groupBy('dependency.workflowId')
			.orderBy('MAX(workflow.updatedAt)', 'DESC')
			.limit(limit)
			.getRawMany<{ workflowId: string; name: string; updatedAt: Date | string }>();

		return rows.map((row) => ({
			workflowId: row.workflowId,
			name: row.name,
			// SQLite hands back the stored string; Postgres hands back a Date.
			updatedAt: row.updatedAt instanceof Date ? row.updatedAt : new Date(row.updatedAt),
		}));
	}

	/**
	 * Index rows the user may read, scoped by the same subquery the workflow listing is built on
	 * (`SharedWorkflowRepository.buildSharedWorkflowIdsSubquery`) rather than by a list of ids the
	 * caller resolved first. Reusing it keeps this on one access path — a second one is the likeliest
	 * thing here to drift into a leak — and keeps the scope out of the bind parameters, so the query
	 * does not grow with the estate.
	 */
	private buildScopedDependencyQuery(user: User, scope: NodeUsageScope, ctx: OperationContext) {
		const readable = this.sharedWorkflowRepository.buildSharedWorkflowIdsSubquery(user, {
			projectRoles: scope.projectRoles,
			workflowRoles: scope.workflowRoles,
			...(scope.projectId ? { projectId: scope.projectId } : {}),
		});

		return (
			this.table
				.managerFor(ctx)
				.createQueryBuilder(WorkflowDependency, 'dependency')
				.innerJoin(WorkflowEntity, 'workflow', 'workflow.id = dependency.workflowId')
				// Draft rows describe what a workflow currently contains; what someone is building is a
				// better statement of preference than what happens to be published.
				.where('dependency.publishedVersionId IS NULL')
				// Archived workflows are what a project used to do.
				.andWhere('workflow.isArchived = :isArchived', { isArchived: false })
				.andWhere(`dependency.workflowId IN (${readable.getQuery()})`)
				.setParameters(readable.getParameters())
		);
	}

	/**
	 * The import transaction must hold the workflow locks through the next draft insert.
	 * Read the stored versions after the update triggers run. A current draft needs no writes.
	 */
	async clearStaleDraftsForLockedWorkflows(workflowIds: string[], ctx: OperationContext) {
		const manager = this.table.managerFor(ctx);
		const versions = new Map<string, number>();
		// Bind the IDs twice. Keep both lists within the SQLite parameter limit.
		for (const ids of chunk(workflowIds, 400)) {
			// Group once per batch. With old statistics PostgreSQL can scan all drafts per workflow.
			const stale = await manager
				.createQueryBuilder(WorkflowEntity, 'workflow')
				.leftJoin(
					(qb) =>
						qb
							.from(WorkflowDependency, 'dep')
							.select('dep.workflowId', 'id')
							.addSelect('MIN(dep.workflowVersionId)', 'version')
							.where('dep.workflowId IN (:...ids)', { ids })
							.andWhere('dep.publishedVersionId IS NULL')
							.groupBy('dep.workflowId')
							.having('MIN(dep.workflowVersionId) = MAX(dep.workflowVersionId)')
							.andHaving('MIN(dep.indexVersionId) >= :indexVersion', {
								indexVersion: WORKFLOW_DEPENDENCY_INDEX_VERSION,
							}),
					'draft',
					'draft.id = workflow.id AND draft.version = workflow.versionCounter',
				)
				.select('workflow.id', 'id')
				.addSelect('workflow.versionCounter', 'versionCounter')
				.where('workflow.id IN (:...ids)', { ids })
				.andWhere('draft.id IS NULL')
				.getRawMany<{ id: string; versionCounter: number }>();
			if (stale.length === 0) continue;

			await manager.delete(WorkflowDependency, {
				workflowId: In(stale.map(({ id }) => id)),
				publishedVersionId: IsNull(),
			});
			for (const { id, versionCounter } of stale) versions.set(id, versionCounter);
		}
		return versions;
	}

	/** The caller has locked each workflow and set its new active version in this transaction. */
	async clearPublishedDependenciesForLockedWorkflows(workflowIds: string[], ctx: OperationContext) {
		const manager = this.table.managerFor(ctx);
		for (const ids of chunk(workflowIds, 500)) {
			await manager.delete(WorkflowDependency, {
				workflowId: In(ids),
				publishedVersionId: Not(IsNull()),
			});
		}
	}

	/** Insert one row per use. Type usage counts depend on this format. */
	async insertBatchDependencies(rows: WorkflowDependency[], ctx: OperationContext) {
		const manager = this.table.managerFor(ctx);
		const table = this.getTableName(manager, 'workflow_dependency');
		// Bind one JSON array per batch. A workflow can have thousands of dependency rows.
		const records =
			this.databaseConfig.type === 'postgresdb'
				? `SELECT * FROM json_to_recordset($1::json) AS r(
						"workflowId" text, "workflowVersionId" int, "publishedVersionId" text, "dependencyType" text,
						"dependencyKey" text, "dependencyInfo" json, "indexVersionId" smallint)`
				: `SELECT json_extract(value, '$.workflowId'), json_extract(value, '$.workflowVersionId'),
						json_extract(value, '$.publishedVersionId'), json_extract(value, '$.dependencyType'), json_extract(value, '$.dependencyKey'),
						json_extract(value, '$.dependencyInfo'), json_extract(value, '$.indexVersionId')
					FROM json_each(?)`;
		const query = `INSERT INTO ${table} (
			"workflowId", "workflowVersionId", "publishedVersionId", "dependencyType", "dependencyKey", "dependencyInfo", "indexVersionId"
		) ${records}`;
		for (const batch of chunk(rows, 4_000)) {
			await manager.query(query, [JSON.stringify(batch)]);
		}
	}

	/**
	 * Replace the dependencies for a given workflow.
	 * Uses the workflowVersionId to ensure consistency between the workflow and dependency tables.
	 * @param workflowId the id of the workflow
	 * @param dependencies the new dependencies to be written
	 * @returns whether the update was applied
	 */
	async updateDependenciesForWorkflow(
		workflowId: string,
		dependencies: WorkflowDependencies,
		ctx: OperationContext,
	): Promise<boolean> {
		return await this.table.runInTransaction(ctx, async (tx) => {
			return await this.executeUpdate(workflowId, dependencies, tx);
		});
	}

	private async executeUpdate(
		workflowId: string,
		dependencies: WorkflowDependencies,
		tx: EntityManager,
	): Promise<boolean> {
		// NOTE: this relies on the fact that we only want to track the latest published version or draft dependencies.
		// If we're updating published dependencies, checking for Not Null works because we don't actually
		// care about the specific previous published version id.
		const publishedVersionCondition = dependencies.publishedVersionId ? Not(IsNull()) : IsNull();

		await this.lockWorkflowRow(workflowId, tx);

		// Read the workflow after the lock, so that a publish that commits before this
		// point is visible here.
		const workflow = await tx.findOne(WorkflowEntity, {
			select: { id: true, versionCounter: true, activeVersionId: true },
			where: { id: workflowId },
		});

		// Published index writes run after the publish transaction. Reject a write for a
		// version that is no longer active: a delayed write for a replaced version must not
		// remove the rows of the live version.
		if (
			dependencies.publishedVersionId !== null &&
			workflow?.activeVersionId !== dependencies.publishedVersionId
		) {
			return false;
		}

		// Replace rows from an older workflow version, and rows an older indexer
		// version wrote for the current workflow version.
		const outdatedVersionResult = await tx.delete(WorkflowDependency, {
			workflowId,
			workflowVersionId: LessThan(dependencies.workflowVersionId),
			publishedVersionId: publishedVersionCondition,
		});
		// The workflow version bound stops a stale request from replacing rows a
		// newer workflow version wrote before this indexer version deployed.
		const isCurrentVersion = workflow?.versionCounter === dependencies.workflowVersionId;
		const outdatedIndexResult = await tx.delete(WorkflowDependency, {
			workflowId,
			...(isCurrentVersion
				? {}
				: { workflowVersionId: LessThanOrEqual(dependencies.workflowVersionId) }),
			indexVersionId: LessThan(WORKFLOW_DEPENDENCY_INDEX_VERSION),
			publishedVersionId: publishedVersionCondition,
		});
		let deletedCount = (outdatedVersionResult.affected ?? 0) + (outdatedIndexResult.affected ?? 0);

		// Rows for a version above the current version are stale: an older import lowered the
		// version counter. Replace them, and the rows of the current version with them, so that
		// the insert below does not add a second set.
		if (isCurrentVersion) {
			const staleNewerResult = await tx.delete(WorkflowDependency, {
				workflowId,
				workflowVersionId: MoreThan(dependencies.workflowVersionId),
				publishedVersionId: publishedVersionCondition,
			});
			if ((staleNewerResult.affected ?? 0) > 0) {
				const currentResult = await tx.delete(WorkflowDependency, {
					workflowId,
					workflowVersionId: Equal(dependencies.workflowVersionId),
					publishedVersionId: publishedVersionCondition,
				});
				deletedCount += (staleNewerResult.affected ?? 0) + (currentResult.affected ?? 0);
			}
		}

		// If we deleted something, the incoming rows are newer - proceed with insert
		if (deletedCount > 0) {
			// NOTE: we cast to any[] because TypeORM doesn't like the JSON column.
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			await tx.insert(WorkflowDependency, dependencies.dependencies as any[]);
			return true;
		}

		// Nothing was deleted - either no existing data, or existing data is newer/same version
		const hasData = await tx.existsBy(WorkflowDependency, {
			workflowId,
			publishedVersionId: dependencies.publishedVersionId ?? IsNull(),
		});

		if (!hasData) {
			// There's no existing data, so we can safely insert the new dependencies.
			const entities = dependencies.dependencies.map((dep) => tx.create(WorkflowDependency, dep));
			// NOTE: we cast to any[] because TypeORM doesn't like the JSON column.
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			await tx.insert(WorkflowDependency, entities as any[]);
			return true;
		}

		// Existing data has same or newer version - skip update
		return false;
	}

	/**
	 * Remove dependencies for a given workflow.
	 *
	 * This removes both draft and published dependencies.
	 *
	 * NOTE: there's a possible race in case of an update and delete happening concurrently.
	 * The delete could be reflected in the database, but the update could be reflected in the index.
	 * To prevent this we would need to implement some tombstone mechanism. However, since we don't
	 * do this for the workflow itself, it would be inconsistent to do it only for the dependencies.
	 * The chance of this happening in practice is also very low.
	 *
	 * @param workflowId The ID of the workflow
	 * @returns Whether any dependencies were removed
	 */
	async removeDependenciesForWorkflow(workflowId: string, ctx: OperationContext): Promise<boolean> {
		return await this.table.runInTransaction(ctx, async (tx) => {
			const deleteResult = await tx.delete(WorkflowDependency, { workflowId });

			return (
				deleteResult.affected !== undefined &&
				deleteResult.affected !== null &&
				deleteResult.affected > 0
			);
		});
	}

	async removePublishedDependenciesForUnpublishedWorkflow(
		workflowId: string,
		ctx: OperationContext,
	): Promise<boolean> {
		return await this.table.runInTransaction(ctx, async (tx) => {
			await this.lockWorkflowRow(workflowId, tx);
			const workflow = await tx.findOne(WorkflowEntity, {
				select: { id: true, activeVersionId: true },
				where: { id: workflowId },
			});
			if (workflow?.activeVersionId) return false;

			const deleteResult = await tx.delete(WorkflowDependency, {
				workflowId,
				publishedVersionId: Not(IsNull()),
			});

			return (deleteResult.affected ?? 0) > 0;
		});
	}

	async findUnpublishedWorkflowIdsWithPublishedDependencies(
		ctx: OperationContext,
	): Promise<string[]> {
		const rows = await this.table
			.managerFor(ctx)
			.createQueryBuilder(WorkflowDependency, 'dependency')
			.innerJoin(WorkflowEntity, 'workflow', 'workflow.id = dependency.workflowId')
			.where('dependency.publishedVersionId IS NOT NULL')
			.andWhere('workflow.activeVersionId IS NULL')
			.select('dependency.workflowId', 'workflowId')
			.distinct(true)
			.getRawMany<{ workflowId: string }>();

		return rows.map((row) => row.workflowId);
	}

	/**
	 * Lock the workflow row until the transaction ends. Writers of the same workflow's
	 * index rows, and writers of its `activeVersionId`, wait for the lock.
	 *
	 * Take this lock before you touch any dependency row. A dependency insert checks
	 * its foreign key against the workflow row, so a writer that holds dependency rows
	 * and then waits for the workflow row can deadlock with one that does the reverse.
	 */
	private async lockWorkflowRow(workflowId: string, tx: EntityManager): Promise<void> {
		if (this.databaseConfig.type === 'sqlite') return;

		const placeholder = this.databaseConfig.type === 'postgresdb' ? '$1' : '?';
		const tableName = this.getTableName(tx, 'workflow_entity');
		await tx.query(`SELECT id FROM ${tableName} WHERE id = ${placeholder} FOR UPDATE`, [
			workflowId,
		]);
	}

	private getTableName(tx: EntityManager, name: string): string {
		const { tablePrefix } = this.databaseConfig;
		return tx.connection.driver.escape(`${tablePrefix}${name}`);
	}
}
