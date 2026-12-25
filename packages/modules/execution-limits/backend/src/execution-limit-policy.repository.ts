import { BaseRepository, chunkIds, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In, Not, IsNull } from '@n8n/typeorm';

import { ExecutionLimitPolicyAssignment } from './execution-limit-policy-assignment.entity';
import {
	ExecutionLimitPolicyScopeAssignment,
	type ExecutionLimitPolicyScope,
} from './execution-limit-policy-scope-assignment.entity';
import { ExecutionLimitPolicy } from './execution-limit-policy.entity';
import type {
	AssignablePolicyScope,
	Page,
	PageRequest,
	SharedPolicy,
	SharedPolicyInput,
	SharedPolicyWithProjectCount,
} from './execution-limits.types';

// Postgres returns COUNT as a string.
type PolicyWithProjectCountRow = SharedPolicy & { projectCount: number | string };

const isAssignableScope = (scope: ExecutionLimitPolicyScope): scope is AssignablePolicyScope =>
	scope !== 'instance';

const toPolicyWithProjectCount = (
	{ projectCount, ...policy }: PolicyWithProjectCountRow,
	scopesByPolicy: Map<string, AssignablePolicyScope[]>,
): SharedPolicyWithProjectCount => ({
	...policy,
	projectCount: Number(projectCount),
	scopes: scopesByPolicy.get(policy.id) ?? [],
});

class PolicyTable extends BaseRepository<ExecutionLimitPolicy> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(ExecutionLimitPolicy, dataSource.manager, transactionRunner);
	}
}

/**
 * Reads and writes the shared policies. A policy with no name holds the limits of one project
 * or the instance limit, so these reads ignore it. `ExecutionLimitAssignmentRepository` owns
 * those rows.
 */
@Service()
export class ExecutionLimitPolicyRepository {
	private readonly table: PolicyTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new PolicyTable(dataSource, transactionRunner);
	}

	async findSharedPolicy(id: string, ctx: OperationContext): Promise<SharedPolicy | null> {
		const row = await this.table
			.managerFor(ctx)
			.findOneBy(ExecutionLimitPolicy, { id, name: Not(IsNull()) });
		if (!row?.name) return null;

		const { name, description, periodUnit, maxExecutions } = row;
		return { id: row.id, name, description, periodUnit, maxExecutions };
	}

	async isPolicyNameUsed(name: string, ctx: OperationContext): Promise<boolean> {
		return await this.table.managerFor(ctx).existsBy(ExecutionLimitPolicy, { name });
	}

	async insertSharedPolicy(policy: SharedPolicy, ctx: OperationContext): Promise<void> {
		await this.table.managerFor(ctx).insert(ExecutionLimitPolicy, { ...policy });
	}

	async updateSharedPolicy(
		id: string,
		values: SharedPolicyInput,
		ctx: OperationContext,
	): Promise<void> {
		await this.table
			.managerFor(ctx)
			.update(ExecutionLimitPolicy, { id, name: Not(IsNull()) }, { ...values });
	}

	/** The database also deletes the assignments of the policies. */
	async deleteSharedPolicies(ids: string[], ctx: OperationContext): Promise<void> {
		const manager = this.table.managerFor(ctx);

		for (const batch of chunkIds(ids)) {
			await manager.delete(ExecutionLimitPolicy, { id: In(batch), name: Not(IsNull()) });
		}
	}

	async countPolicyUses(
		id: string,
		ctx: OperationContext,
	): Promise<{ projects: number; scopes: number }> {
		const manager = this.table.managerFor(ctx);
		const projects = await manager.countBy(ExecutionLimitPolicyAssignment, { policyId: id });
		const scopes = await manager.countBy(ExecutionLimitPolicyScopeAssignment, { policyId: id });

		return { projects, scopes };
	}

	async findSharedPoliciesWithProjectCount(
		{ offset, limit }: PageRequest,
		ctx: OperationContext,
	): Promise<Page<SharedPolicyWithProjectCount>> {
		// Do the reads one after the other: in a transaction, they all use the same connection.
		const rows = await this.queryWithProjectCount(ctx)
			.orderBy('policy.name', 'ASC')
			.offset(offset)
			.limit(limit)
			.getRawMany<PolicyWithProjectCountRow>();
		const count = await this.table
			.managerFor(ctx)
			.countBy(ExecutionLimitPolicy, { name: Not(IsNull()) });
		const scopesByPolicy = await this.findScopesByPolicy(ctx);

		return { items: rows.map((row) => toPolicyWithProjectCount(row, scopesByPolicy)), count };
	}

	async findSharedPolicyWithProjectCount(
		id: string,
		ctx: OperationContext,
	): Promise<SharedPolicyWithProjectCount | null> {
		const row = await this.queryWithProjectCount(ctx)
			.andWhere('policy.id = :id', { id })
			.getRawOne<PolicyWithProjectCountRow>();

		if (!row) return null;

		return toPolicyWithProjectCount(row, await this.findScopesByPolicy(ctx));
	}

	// The scope has a unique index and the scopes are few, so one read gets every row.
	private async findScopesByPolicy(ctx: OperationContext) {
		const rows = await this.table.managerFor(ctx).find(ExecutionLimitPolicyScopeAssignment, {
			select: { policyId: true, scope: true },
			order: { scope: 'ASC' },
		});

		const scopesByPolicy = new Map<string, AssignablePolicyScope[]>();
		for (const { policyId, scope } of rows) {
			if (!isAssignableScope(scope)) continue;
			scopesByPolicy.set(policyId, [...(scopesByPolicy.get(policyId) ?? []), scope]);
		}

		return scopesByPolicy;
	}

	private queryWithProjectCount(ctx: OperationContext) {
		return this.table
			.managerFor(ctx)
			.createQueryBuilder(ExecutionLimitPolicy, 'policy')
			.select('policy.id', 'id')
			.addSelect('policy.name', 'name')
			.addSelect('policy.description', 'description')
			.addSelect('policy.periodUnit', 'periodUnit')
			.addSelect('policy.maxExecutions', 'maxExecutions')
			.addSelect(
				(count) =>
					count
						.select('COUNT(*)')
						.from(ExecutionLimitPolicyAssignment, 'assignment')
						.where('assignment.policyId = policy.id'),
				'projectCount',
			)
			.where('policy.name IS NOT NULL');
	}
}
