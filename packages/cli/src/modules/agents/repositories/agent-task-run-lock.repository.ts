import { BaseRepository, type OperationContext, TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { AgentTaskRunLock } from '../entities/agent-task-run-lock.entity';

export type AgentTaskRunLockHandle = Pick<
	AgentTaskRunLock,
	'agentId' | 'taskId' | 'holderId' | 'heldUntil'
>;

class AgentTaskRunLockTable extends BaseRepository<AgentTaskRunLock> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(AgentTaskRunLock, dataSource.manager, transactionRunner);
	}
}

@Service()
export class AgentTaskRunLockRepository {
	private readonly table: AgentTaskRunLockTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new AgentTaskRunLockTable(dataSource, transactionRunner);
	}

	async acquire(
		agentId: string,
		taskId: string,
		opts: { ttlMs: number; holderId: string },
		ctx: OperationContext,
	): Promise<AgentTaskRunLockHandle | null> {
		const now = new Date();
		const heldUntil = new Date(now.getTime() + opts.ttlMs);
		const manager = this.table.managerFor(ctx);

		const updateResult = await manager
			.createQueryBuilder()
			.update(AgentTaskRunLock)
			.set({ holderId: opts.holderId, heldUntil })
			.where('"agentId" = :agentId')
			.andWhere('"taskId" = :taskId')
			.andWhere('("holderId" = :holderId OR "heldUntil" <= :now)')
			.setParameters({
				agentId,
				taskId,
				holderId: opts.holderId,
				now,
			})
			.execute();

		if ((updateResult.affected ?? 0) > 0) {
			return { agentId, taskId, holderId: opts.holderId, heldUntil };
		}

		await manager
			.createQueryBuilder()
			.insert()
			.into(AgentTaskRunLock)
			.values({ agentId, taskId, holderId: opts.holderId, heldUntil })
			.orIgnore()
			.execute();

		const claimed = await manager.findOneBy(AgentTaskRunLock, {
			agentId,
			taskId,
			holderId: opts.holderId,
		});
		if (!claimed) return null;

		return { agentId, taskId, holderId: opts.holderId, heldUntil };
	}

	async renew(
		handle: AgentTaskRunLockHandle,
		ttlMs: number,
		ctx: OperationContext,
	): Promise<boolean> {
		const heldUntil = new Date(Date.now() + ttlMs);
		const result = await this.table.managerFor(ctx).update(
			AgentTaskRunLock,
			{
				agentId: handle.agentId,
				taskId: handle.taskId,
				holderId: handle.holderId,
			},
			{ heldUntil },
		);
		return (result.affected ?? 0) > 0;
	}

	async release(handle: AgentTaskRunLockHandle, ctx: OperationContext): Promise<void> {
		await this.table.managerFor(ctx).delete(AgentTaskRunLock, {
			agentId: handle.agentId,
			taskId: handle.taskId,
			holderId: handle.holderId,
		});
	}
}
