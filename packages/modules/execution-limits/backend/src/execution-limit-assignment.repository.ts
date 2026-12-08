import {
	BaseRepository,
	chunkIds,
	Project,
	TransactionRunner,
	type OperationContext,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In, Not } from '@n8n/typeorm';
import { v7 as uuidv7 } from 'uuid';

import { ExecutionLimitPolicyAssignment } from './execution-limit-policy-assignment.entity';
import {
	ExecutionLimitPolicyScopeAssignment,
	type ExecutionLimitPolicyScope,
} from './execution-limit-policy-scope-assignment.entity';
import { ExecutionLimitPolicy } from './execution-limit-policy.entity';
import type {
	ExecutionLimits,
	LimitPolicyRef,
	Page,
	PageRequest,
	ProjectOfPolicy,
} from './execution-limits.types';

/** One assignment of a policy to a project, with the values of the policy. */
export type PolicyAssignmentRow = ExecutionLimits & {
	projectId: string;
	policyId: string;
	name: string | null;
};

class AssignmentTable extends BaseRepository<ExecutionLimitPolicyAssignment> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(ExecutionLimitPolicyAssignment, dataSource.manager, transactionRunner);
	}
}

/**
 * Reads and writes where the limits of a project or a scope come from: a shared policy, or the
 * project-specific limits. Those limits are a policy with no name and one assignment, and this
 * repository writes and deletes the two together.
 */
@Service()
export class ExecutionLimitAssignmentRepository {
	private readonly table: AssignmentTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new AssignmentTable(dataSource, transactionRunner);
	}

	async findAllAssignments(ctx: OperationContext): Promise<PolicyAssignmentRow[]> {
		return await this.queryAssignments(ctx);
	}

	/** One row for each assignment of the given projects. */
	async findAssignmentsOfProjects(
		projectIds: string[],
		ctx: OperationContext,
	): Promise<PolicyAssignmentRow[]> {
		const rows: PolicyAssignmentRow[] = [];
		for (const batch of chunkIds(projectIds)) {
			rows.push(...(await this.queryAssignments(ctx, batch)));
		}
		return rows;
	}

	/** The IDs of the projects that have a policy, sorted by ID, so a page is stable across requests. */
	async findPageOfProjectsWithPolicy(
		{ offset, limit }: PageRequest,
		ctx: OperationContext,
	): Promise<Page<string>> {
		const manager = this.table.managerFor(ctx);
		const [rows, total] = await Promise.all([
			manager
				.createQueryBuilder(ExecutionLimitPolicyAssignment, 'assignment')
				.select('assignment.projectId', 'projectId')
				.distinct(true)
				.orderBy('assignment.projectId', 'ASC')
				.offset(offset)
				.limit(limit)
				.getRawMany<{ projectId: string }>(),
			manager
				.createQueryBuilder(ExecutionLimitPolicyAssignment, 'assignment')
				.select('COUNT(DISTINCT assignment.projectId)', 'count')
				.getRawOne<{ count: number | string }>(),
		]);

		// Postgres returns a count as a string.
		return { items: rows.map(({ projectId }) => projectId), count: Number(total?.count ?? 0) };
	}

	async findProjectSpecificLimits(
		projectId: string,
		ctx: OperationContext,
	): Promise<ExecutionLimits | null> {
		const rows = await this.findAssignmentsOfProjects([projectId], ctx);
		const row = rows.find(({ name }) => name === null);

		return row ? { periodUnit: row.periodUnit, maxExecutions: row.maxExecutions } : null;
	}

	/** Sorted by name, so a page is stable across requests. */
	async findProjectsOfPolicy(
		policyId: string,
		{ offset, limit }: PageRequest,
		ctx: OperationContext,
	): Promise<Page<ProjectOfPolicy>> {
		const manager = this.table.managerFor(ctx);
		const [items, count] = await Promise.all([
			manager
				.createQueryBuilder(ExecutionLimitPolicyAssignment, 'assignment')
				.innerJoin(Project, 'project', 'project.id = assignment.projectId')
				.select('project.id', 'id')
				.addSelect('project.name', 'name')
				.where('assignment.policyId = :policyId', { policyId })
				.orderBy('project.name', 'ASC')
				.addOrderBy('project.id', 'ASC')
				.offset(offset)
				.limit(limit)
				.getRawMany<ProjectOfPolicy>(),
			manager.countBy(ExecutionLimitPolicyAssignment, { policyId }),
		]);

		return { items, count };
	}

	/** Gives each project this policy only, and deletes the project-specific limits it had. */
	async assignSharedPolicyToProjects(
		policyId: string,
		projectIds: string[],
		ctx: OperationContext,
	): Promise<void> {
		await this.deletePolicies(await this.findProjectSpecificPolicyIds(projectIds, ctx), ctx);

		const manager = this.table.managerFor(ctx);
		for (const batch of chunkIds(projectIds)) {
			await manager.delete(ExecutionLimitPolicyAssignment, { projectId: In(batch) });
			await manager.insert(
				ExecutionLimitPolicyAssignment,
				batch.map((projectId) => ({ policyId, projectId })),
			);
		}
	}

	/** Projects with a different policy keep it. */
	async unassignSharedPolicyFromProjects(
		policyId: string,
		projectIds: string[],
		ctx: OperationContext,
	): Promise<void> {
		const manager = this.table.managerFor(ctx);

		for (const batch of chunkIds(projectIds)) {
			await manager.delete(ExecutionLimitPolicyAssignment, { policyId, projectId: In(batch) });
		}
	}

	/** Writes the policy with no name of the project, makes it the only assignment, returns its id. */
	async setProjectSpecificLimits(
		projectId: string,
		limits: ExecutionLimits,
		ctx: OperationContext,
	): Promise<string> {
		const manager = this.table.managerFor(ctx);
		const [currentId, ...extraIds] = await this.findProjectSpecificPolicyIds([projectId], ctx);
		const policyId = currentId ?? uuidv7();
		const values = { name: null, ...limits };

		if (currentId) {
			await manager.update(ExecutionLimitPolicy, { id: policyId }, values);
		} else {
			await manager.insert(ExecutionLimitPolicy, { id: policyId, ...values });
		}
		await this.deletePolicies(extraIds, ctx);
		await manager.delete(ExecutionLimitPolicyAssignment, { projectId, policyId: Not(policyId) });
		if (!currentId) await manager.insert(ExecutionLimitPolicyAssignment, { policyId, projectId });

		return policyId;
	}

	/** The database also deletes the assignments of those policies. */
	async removeProjectSpecificLimits(projectIds: string[], ctx: OperationContext): Promise<void> {
		await this.deletePolicies(await this.findProjectSpecificPolicyIds(projectIds, ctx), ctx);
	}

	/** Deletes the project-specific limits and every shared policy assignment of the project. */
	async removeAllAssignmentsOfProject(projectId: string, ctx: OperationContext): Promise<void> {
		await this.removeProjectSpecificLimits([projectId], ctx);
		await this.table.managerFor(ctx).delete(ExecutionLimitPolicyAssignment, { projectId });
	}

	/** Gives the scope this policy only. */
	async replaceScopeAssignment(
		policyId: string,
		scope: ExecutionLimitPolicyScope,
		ctx: OperationContext,
	): Promise<void> {
		await this.deleteScopeAssignment(scope, ctx);
		await this.table
			.managerFor(ctx)
			.insert(ExecutionLimitPolicyScopeAssignment, { policyId, scope });
	}

	async findScopePolicyId(
		scope: ExecutionLimitPolicyScope,
		ctx: OperationContext,
	): Promise<string | null> {
		const row = await this.table.managerFor(ctx).findOne(ExecutionLimitPolicyScopeAssignment, {
			where: { scope },
			select: { policyId: true },
		});

		return row?.policyId ?? null;
	}

	/** `null` when no policy has the instance scope. */
	async findInstanceLimits(ctx: OperationContext): Promise<ExecutionLimits | null> {
		return (await this.findInstancePolicy(ctx))?.limits ?? null;
	}

	/**
	 * Writes the period and the maximum of the instance policy, a policy with no name. Creates the
	 * policy when the instance has none. Returns the limits before the write.
	 */
	async setInstanceLimits(
		limits: ExecutionLimits,
		ctx: OperationContext,
	): Promise<ExecutionLimits | null> {
		const manager = this.table.managerFor(ctx);
		const current = await this.findInstancePolicy(ctx);

		if (current) {
			await manager.update(ExecutionLimitPolicy, { id: current.id }, { ...limits });
		} else {
			const id = uuidv7();
			await manager.insert(ExecutionLimitPolicy, { id, name: null, ...limits });
			await manager.insert(ExecutionLimitPolicyScopeAssignment, {
				policyId: id,
				scope: 'instance',
			});
		}

		return current?.limits ?? null;
	}

	/** Reads a shared policy or the project-specific limits of a project: a `null` name. */
	async findPolicyRef(policyId: string, ctx: OperationContext): Promise<LimitPolicyRef | null> {
		const row = await this.table.managerFor(ctx).findOne(ExecutionLimitPolicy, {
			where: { id: policyId },
			select: { id: true, name: true },
		});

		return row && { id: row.id, name: row.name };
	}

	async deleteScopeAssignment(
		scope: ExecutionLimitPolicyScope,
		ctx: OperationContext,
	): Promise<void> {
		await this.table.managerFor(ctx).delete(ExecutionLimitPolicyScopeAssignment, { scope });
	}

	private async findProjectSpecificPolicyIds(
		projectIds: string[],
		ctx: OperationContext,
	): Promise<string[]> {
		const rows = await this.findAssignmentsOfProjects(projectIds, ctx);

		return rows.filter(({ name }) => name === null).map(({ policyId }) => policyId);
	}

	private async deletePolicies(ids: string[], ctx: OperationContext): Promise<void> {
		const manager = this.table.managerFor(ctx);

		for (const batch of chunkIds(ids)) {
			await manager.delete(ExecutionLimitPolicy, { id: In(batch) });
		}
	}

	private async findInstancePolicy(
		ctx: OperationContext,
	): Promise<{ id: string; limits: ExecutionLimits } | null> {
		const row = await this.table
			.managerFor(ctx)
			.createQueryBuilder(ExecutionLimitPolicyScopeAssignment, 'scope')
			.innerJoin(ExecutionLimitPolicy, 'policy', 'policy.id = scope.policyId')
			.select('policy.id', 'id')
			.addSelect('policy.periodUnit', 'periodUnit')
			.addSelect('policy.maxExecutions', 'maxExecutions')
			.where('scope.scope = :scope', { scope: 'instance' })
			.getRawOne<{ id: string } & ExecutionLimits>();
		if (!row) return null;

		const { id, periodUnit, maxExecutions } = row;
		return { id, limits: { periodUnit, maxExecutions } };
	}

	/**
	 * A policy with no name is the own limits of a project only when it has no scope and no
	 * other project. Other policies with no name, such as the instance policy, are left out,
	 * so no project reads them as its own limits and no project write deletes them.
	 */
	private async queryAssignments(
		ctx: OperationContext,
		projectIds?: string[],
	): Promise<PolicyAssignmentRow[]> {
		const query = this.table
			.managerFor(ctx)
			.createQueryBuilder(ExecutionLimitPolicyAssignment, 'assignment')
			.innerJoin(ExecutionLimitPolicy, 'policy', 'policy.id = assignment.policyId')
			.select('assignment.projectId', 'projectId')
			.addSelect('policy.id', 'policyId')
			.addSelect('policy.name', 'name')
			.addSelect('policy.periodUnit', 'periodUnit')
			.addSelect('policy.maxExecutions', 'maxExecutions')
			.where((qb) => {
				const scopeRow = qb
					.subQuery()
					.select(
						// Stryker disable next-line StringLiteral: EXISTS ignores the select list.
						'1',
					)
					.from(ExecutionLimitPolicyScopeAssignment, 'scope')
					.where('scope.policyId = policy.id')
					.getQuery();
				const otherProjectRow = qb
					.subQuery()
					.select(
						// Stryker disable next-line StringLiteral: EXISTS ignores the select list.
						'1',
					)
					.from(ExecutionLimitPolicyAssignment, 'other')
					.where('other.policyId = policy.id')
					.andWhere('other.projectId <> assignment.projectId')
					.getQuery();
				return `(policy.name IS NOT NULL OR (NOT EXISTS ${scopeRow} AND NOT EXISTS ${otherProjectRow}))`;
			})
			.orderBy('assignment.projectId', 'ASC')
			.addOrderBy('policy.id', 'ASC');
		if (projectIds) query.andWhere('assignment.projectId IN (:...projectIds)', { projectIds });

		return await query.getRawMany<PolicyAssignmentRow>();
	}
}
