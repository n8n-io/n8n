import {
	BaseRepository,
	chunkIds,
	Project,
	TransactionRunner,
	type OperationContext,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In } from '@n8n/typeorm';

import { ExecutionLimitPolicyAssignment } from './execution-limit-policy-assignment.entity';
import {
	ExecutionLimitPolicyScopeAssignment,
	type ExecutionLimitPolicyScope,
} from './execution-limit-policy-scope-assignment.entity';
import { ExecutionLimitPolicy } from './execution-limit-policy.entity';
import { isLowerLimit } from './execution-limit-rules';
import type { Policy, PolicyContent, ProjectPolicy } from './execution-limits.types';

class PolicyTable extends BaseRepository<ExecutionLimitPolicy> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(ExecutionLimitPolicy, dataSource.manager, transactionRunner);
	}
}

function toPolicy({ id, name, periodUnit, maxExecutions }: ExecutionLimitPolicy): Policy {
	return { id, name, periodUnit, maxExecutions };
}

/** The only reader and writer of the execution limit policies and their assignments. */
@Service()
export class ExecutionLimitPolicyRepository {
	private readonly table: PolicyTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new PolicyTable(dataSource, transactionRunner);
	}

	/**
	 * Holds the project row until the transaction of `ctx` ends. An assignment to the project
	 * then waits for that transaction, so it cannot commit between a read and the delete.
	 */
	async lockProject(projectId: string, ctx: OperationContext): Promise<void> {
		const manager = this.table.managerFor(ctx);
		// SQLite runs one write transaction at a time, so it needs no row lock.
		if (manager.connection.options.type !== 'postgres') return;

		await manager.findOne(Project, {
			select: { id: true },
			where: { id: projectId },
			lock: { mode: 'pessimistic_write' },
		});
	}

	/**
	 * Locks the projects that a write gives a policy. Take it before the settings lock: a
	 * project delete takes the project lock first too, so the two writes cannot deadlock.
	 */
	async lockProjectsForAssignment(projectIds: string[], ctx: OperationContext): Promise<void> {
		const manager = this.table.managerFor(ctx);
		if (manager.connection.options.type !== 'postgres') return;

		for (const batch of chunkIds(projectIds)) {
			await manager.find(Project, {
				select: { id: true },
				where: { id: In(batch) },
				lock: { mode: 'for_key_share' },
			});
		}
	}

	/** Each policy of each project, or of the given projects. One row for each assignment. */
	async findProjectPolicies(
		ctx: OperationContext,
		projectIds?: string[],
	): Promise<ProjectPolicy[]> {
		if (!projectIds) return await this.queryProjectPolicies(ctx);

		const rows: ProjectPolicy[] = [];
		for (const batch of chunkIds(projectIds)) {
			rows.push(...(await this.queryProjectPolicies(ctx, batch)));
		}
		return rows;
	}

	async findPolicy(id: string, ctx: OperationContext): Promise<Policy | null> {
		const row = await this.table.managerFor(ctx).findOneBy(ExecutionLimitPolicy, { id });

		return row ? toPolicy(row) : null;
	}

	async findPolicyByName(name: string, ctx: OperationContext): Promise<Policy | null> {
		const row = await this.table.managerFor(ctx).findOneBy(ExecutionLimitPolicy, { name });

		return row ? toPolicy(row) : null;
	}

	async insertPolicy(policy: Policy, ctx: OperationContext): Promise<void> {
		await this.table.managerFor(ctx).insert(ExecutionLimitPolicy, { ...policy });
	}

	async updatePolicy(id: string, values: PolicyContent, ctx: OperationContext): Promise<void> {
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
	async replacePoliciesOfProjects(
		policyId: string,
		projectIds: string[],
		ctx: OperationContext,
	): Promise<void> {
		await this.deletePoliciesOfProjects(projectIds, ctx);

		const manager = this.table.managerFor(ctx);
		for (const batch of chunkIds(projectIds)) {
			await manager.insert(
				ExecutionLimitPolicyAssignment,
				batch.map((projectId) => ({ policyId, projectId })),
			);
		}
	}

	async deletePoliciesOfProjects(projectIds: string[], ctx: OperationContext): Promise<void> {
		const manager = this.table.managerFor(ctx);

		for (const batch of chunkIds(projectIds)) {
			await manager.delete(ExecutionLimitPolicyAssignment, { projectId: In(batch) });
		}
	}

	async deletePolicyFromProjects(
		policyId: string,
		projectIds: string[],
		ctx: OperationContext,
	): Promise<void> {
		const manager = this.table.managerFor(ctx);

		for (const batch of chunkIds(projectIds)) {
			await manager.delete(ExecutionLimitPolicyAssignment, { policyId, projectId: In(batch) });
		}
	}

	/** The policy of the scope: the lowest maximum when the scope has several. */
	async findScopePolicyId(
		scope: ExecutionLimitPolicyScope,
		ctx: OperationContext,
	): Promise<string | null> {
		const rows = await this.table
			.managerFor(ctx)
			.createQueryBuilder(ExecutionLimitPolicyScopeAssignment, 'assignment')
			.innerJoin(ExecutionLimitPolicy, 'policy', 'policy.id = assignment.policyId')
			.select('policy.id', 'policyId')
			.addSelect('policy.maxExecutions', 'maxExecutions')
			.where('assignment.scope = :scope', { scope })
			.getRawMany<{ policyId: string; maxExecutions: number | null }>();

		const lowest = rows.reduce<(typeof rows)[number] | null>(
			(best, row) => (best === null || isLowerLimit(row, best) ? row : best),
			null,
		);
		return lowest?.policyId ?? null;
	}

	async findPolicyIdsOfScope(
		scope: ExecutionLimitPolicyScope,
		ctx: OperationContext,
	): Promise<string[]> {
		const rows = await this.table
			.managerFor(ctx)
			.find(ExecutionLimitPolicyScopeAssignment, { where: { scope }, order: { policyId: 'ASC' } });

		return rows.map(({ policyId }) => policyId);
	}

	async findProjectIdsOfPolicy(policyId: string, ctx: OperationContext): Promise<string[]> {
		const rows = await this.table.managerFor(ctx).find(ExecutionLimitPolicyAssignment, {
			where: { policyId },
			order: { projectId: 'ASC' },
		});

		return rows.map(({ projectId }) => projectId);
	}

	async findScopesOfPolicy(
		policyId: string,
		ctx: OperationContext,
	): Promise<ExecutionLimitPolicyScope[]> {
		const rows = await this.table.managerFor(ctx).find(ExecutionLimitPolicyScopeAssignment, {
			where: { policyId },
			order: { scope: 'ASC' },
		});

		return rows.map(({ scope }) => scope);
	}

	/** Gives the scope this policy only. */
	async replaceScopePolicy(
		policyId: string,
		scope: ExecutionLimitPolicyScope,
		ctx: OperationContext,
	): Promise<void> {
		await this.deleteScopePolicy(scope, ctx);
		await this.table
			.managerFor(ctx)
			.insert(ExecutionLimitPolicyScopeAssignment, { policyId, scope });
	}

	async deleteScopePolicy(scope: ExecutionLimitPolicyScope, ctx: OperationContext): Promise<void> {
		await this.table.managerFor(ctx).delete(ExecutionLimitPolicyScopeAssignment, { scope });
	}

	private async queryProjectPolicies(
		ctx: OperationContext,
		projectIds?: string[],
	): Promise<ProjectPolicy[]> {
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

		return await query.getRawMany<ProjectPolicy>();
	}
}
