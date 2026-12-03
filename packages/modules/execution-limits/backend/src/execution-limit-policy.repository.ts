import { BaseRepository, chunkIds, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In } from '@n8n/typeorm';

import { ExecutionLimitPolicyAssignment } from './execution-limit-policy-assignment.entity';
import {
	ExecutionLimitPolicyScopeAssignment,
	type ExecutionLimitPolicyScope,
} from './execution-limit-policy-scope-assignment.entity';
import { ExecutionLimitPolicy } from './execution-limit-policy.entity';
import type { ExecutionLimits } from './execution-limits.types';

/** A stored policy. A `null` name holds the project-specific limits of one project. */
export type PolicyRow = ExecutionLimits & { id: string; name: string | null };

export type PolicyRowValues = Omit<PolicyRow, 'id'>;

/** One assignment of a policy to a project, with the values of the policy. */
export type PolicyAssignmentRow = ExecutionLimits & {
	projectId: string;
	policyId: string;
	name: string | null;
};

class PolicyTable extends BaseRepository<ExecutionLimitPolicy> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(ExecutionLimitPolicy, dataSource.manager, transactionRunner);
	}
}

function toPolicyRow({ id, name, periodUnit, maxExecutions }: ExecutionLimitPolicy): PolicyRow {
	return { id, name, periodUnit, maxExecutions };
}

/** The only reader and writer of the execution limit policies and their assignments. */
@Service()
export class ExecutionLimitPolicyRepository {
	private readonly table: PolicyTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new PolicyTable(dataSource, transactionRunner);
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

	async findPolicy(id: string, ctx: OperationContext): Promise<PolicyRow | null> {
		const row = await this.table.managerFor(ctx).findOneBy(ExecutionLimitPolicy, { id });

		return row ? toPolicyRow(row) : null;
	}

	async isPolicyNameUsed(name: string, ctx: OperationContext): Promise<boolean> {
		return await this.table.managerFor(ctx).existsBy(ExecutionLimitPolicy, { name });
	}

	async insertPolicy(policy: PolicyRow, ctx: OperationContext): Promise<void> {
		await this.table.managerFor(ctx).insert(ExecutionLimitPolicy, { ...policy });
	}

	async updatePolicy(id: string, values: PolicyRowValues, ctx: OperationContext): Promise<void> {
		await this.table.managerFor(ctx).update(ExecutionLimitPolicy, { id }, { ...values });
	}

	/** The database also deletes the assignments of the policies. */
	async deletePolicies(ids: string[], ctx: OperationContext): Promise<void> {
		const manager = this.table.managerFor(ctx);

		for (const batch of chunkIds(ids)) {
			await manager.delete(ExecutionLimitPolicy, { id: In(batch) });
		}
	}

	/** Gives each project this policy only. */
	async replaceAssignmentsOfProjects(
		policyId: string,
		projectIds: string[],
		ctx: OperationContext,
	): Promise<void> {
		await this.deleteAssignmentsOfProjects(projectIds, ctx);

		const manager = this.table.managerFor(ctx);
		for (const batch of chunkIds(projectIds)) {
			await manager.insert(
				ExecutionLimitPolicyAssignment,
				batch.map((projectId) => ({ policyId, projectId })),
			);
		}
	}

	async deleteAssignmentsOfProjects(projectIds: string[], ctx: OperationContext): Promise<void> {
		const manager = this.table.managerFor(ctx);

		for (const batch of chunkIds(projectIds)) {
			await manager.delete(ExecutionLimitPolicyAssignment, { projectId: In(batch) });
		}
	}

	async deleteAssignmentsOfPolicy(
		policyId: string,
		projectIds: string[],
		ctx: OperationContext,
	): Promise<void> {
		const manager = this.table.managerFor(ctx);

		for (const batch of chunkIds(projectIds)) {
			await manager.delete(ExecutionLimitPolicyAssignment, { policyId, projectId: In(batch) });
		}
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

	async deleteScopeAssignment(
		scope: ExecutionLimitPolicyScope,
		ctx: OperationContext,
	): Promise<void> {
		await this.table.managerFor(ctx).delete(ExecutionLimitPolicyScopeAssignment, { scope });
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
