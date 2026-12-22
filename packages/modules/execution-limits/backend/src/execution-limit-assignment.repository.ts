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
	ExecutionLimitPolicyValues,
	ExecutionLimits,
	Page,
	PageRequest,
	ProjectOfPolicy,
} from './execution-limits.types';

/** A policy with its values. */
export type PolicyLimitsRow = ExecutionLimits & {
	policyId: string;
	name: string | null;
};

/** The named policy of a scope: its values and its description. */
export type ScopePolicyRow = PolicyLimitsRow & { description: string | null };

/** One assignment of a policy to a project, with the values of the policy. */
export type PolicyAssignmentRow = PolicyLimitsRow & { projectId: string };

class AssignmentTable extends BaseRepository<ExecutionLimitPolicyAssignment> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(ExecutionLimitPolicyAssignment, dataSource.manager, transactionRunner);
	}
}

/**
 * Reads and writes where the limits of a project or a scope come from: a shared policy, or the
 * scoped limits (project or instance). Each of these is a policy with no name and one assignment,
 * and this repository writes and deletes the two together.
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

	/**
	 * Gives each project this policy only, and deletes the project-specific limits it had.
	 * Returns the assignments that it replaced.
	 */
	async assignSharedPolicyToProjects(
		policyId: string,
		projectIds: string[],
		ctx: OperationContext,
	): Promise<PolicyAssignmentRow[]> {
		const before = await this.findAssignmentsOfProjects(projectIds, ctx);
		await this.deletePolicies(
			before.filter(({ name }) => name === null).map((row) => row.policyId),
			ctx,
		);

		const manager = this.table.managerFor(ctx);
		for (const batch of chunkIds(projectIds)) {
			await manager.delete(ExecutionLimitPolicyAssignment, { projectId: In(batch) });
			await manager.insert(
				ExecutionLimitPolicyAssignment,
				batch.map((projectId) => ({ policyId, projectId })),
			);
		}

		return before.filter((row) => row.policyId !== policyId);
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
		const policyId = await this.writePolicyWithNoName(currentId ?? null, limits, ctx);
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

	/** The named policy of the scope, with its limits. A scope has one policy. */
	async findScopePolicy(
		scope: ExecutionLimitPolicyScope,
		ctx: OperationContext,
	): Promise<ScopePolicyRow | null> {
		const row = await this.table
			.managerFor(ctx)
			.createQueryBuilder(ExecutionLimitPolicyScopeAssignment, 'assignment')
			.innerJoin(ExecutionLimitPolicy, 'policy', 'policy.id = assignment.policyId')
			.select('policy.id', 'policyId')
			.addSelect('policy.name', 'name')
			.addSelect('policy.description', 'description')
			.addSelect('policy.periodUnit', 'periodUnit')
			.addSelect('policy.maxExecutions', 'maxExecutions')
			.where('assignment.scope = :scope', { scope })
			.andWhere('policy.name IS NOT NULL')
			.getRawOne<ScopePolicyRow>();

		return row ?? null;
	}

	async findInstanceLimits(ctx: OperationContext): Promise<ExecutionLimits | null> {
		const row = await this.table
			.managerFor(ctx)
			.createQueryBuilder(ExecutionLimitPolicyScopeAssignment, 'scope')
			.innerJoin(ExecutionLimitPolicy, 'policy', 'policy.id = scope.policyId')
			.select('policy.periodUnit', 'periodUnit')
			.addSelect('policy.maxExecutions', 'maxExecutions')
			.where('scope.scope = :scope', { scope: 'instance' })
			.getRawOne<ExecutionLimits>();

		return row ?? null;
	}

	/**
	 * Writes the period and the maximum of the instance policy, a policy with no name. Creates the
	 * policy when the instance has none. Returns the id of the policy.
	 */
	async setInstanceLimits(limits: ExecutionLimits, ctx: OperationContext): Promise<string> {
		const currentId = await this.findScopePolicyId('instance', ctx);
		const policyId = await this.writePolicyWithNoName(currentId, limits, ctx);
		// Stryker disable next-line ConditionalExpression: a second replace writes the same scope row.
		if (!currentId) await this.replaceScopeAssignment(policyId, 'instance', ctx);

		return policyId;
	}

	/** Reads a shared policy, or scoped limits (project or instance): a `null` name. */
	async findPolicyRef(
		policyId: string,
		ctx: OperationContext,
	): Promise<(ExecutionLimitPolicyValues & { id: string; description: string | null }) | null> {
		const row = await this.table.managerFor(ctx).findOne(ExecutionLimitPolicy, {
			where: { id: policyId },
			select: { id: true, name: true, description: true, periodUnit: true, maxExecutions: true },
		});

		return (
			row && {
				id: row.id,
				name: row.name,
				description: row.description,
				periodUnit: row.periodUnit,
				maxExecutions: row.maxExecutions,
			}
		);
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

	private async writePolicyWithNoName(
		currentId: string | null,
		limits: ExecutionLimits,
		ctx: OperationContext,
	): Promise<string> {
		const manager = this.table.managerFor(ctx);
		const values = { name: null, ...limits };
		if (currentId) {
			await manager.update(ExecutionLimitPolicy, { id: currentId }, values);
			return currentId;
		}

		const policyId = uuidv7();
		await manager.insert(ExecutionLimitPolicy, { id: policyId, ...values });
		return policyId;
	}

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
			.orderBy('assignment.projectId', 'ASC')
			.addOrderBy('policy.id', 'ASC');
		if (projectIds) query.where('assignment.projectId IN (:...projectIds)', { projectIds });

		return await query.getRawMany<PolicyAssignmentRow>();
	}
}
