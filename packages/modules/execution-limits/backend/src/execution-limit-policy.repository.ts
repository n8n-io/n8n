import { BaseRepository, chunkIds, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In, Not, IsNull } from '@n8n/typeorm';

import { ExecutionLimitPolicy } from './execution-limit-policy.entity';
import type { SharedPolicy, SharedPolicyInput } from './execution-limits.types';

class PolicyTable extends BaseRepository<ExecutionLimitPolicy> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(ExecutionLimitPolicy, dataSource.manager, transactionRunner);
	}
}

/**
 * Reads and writes the shared policies. A policy with no name holds the limits of one
 * project, so these reads ignore it. `ExecutionLimitAssignmentRepository` owns those rows.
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

		const { name, periodUnit, maxExecutions } = row;
		return { id: row.id, name, periodUnit, maxExecutions };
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
}
