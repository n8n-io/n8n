import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { AgentMemoryEntryLockEntity } from '../entities/agent-memory-entry-lock.entity';

class AgentMemoryEntryLockTable extends BaseRepository<AgentMemoryEntryLockEntity> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(AgentMemoryEntryLockEntity, dataSource.manager, transactionRunner);
	}
}

@Service()
export class AgentMemoryEntryLockRepository {
	private readonly table: AgentMemoryEntryLockTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new AgentMemoryEntryLockTable(dataSource, transactionRunner);
	}

	async updateIfAvailable(
		agentId: string,
		resourceId: string,
		holderId: string,
		heldUntil: Date,
		now: Date,
		ctx: OperationContext,
	): Promise<boolean> {
		const result = await this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.update(AgentMemoryEntryLockEntity)
			.set({ holderId, heldUntil })
			.where('"agentId" = :agentId')
			.andWhere('"resourceId" = :resourceId')
			.andWhere('("holderId" = :holderId OR "heldUntil" <= :now)')
			.setParameters({ agentId, resourceId, holderId, now })
			.execute();

		return (result.affected ?? 0) > 0;
	}

	async insertIfAbsent(
		agentId: string,
		resourceId: string,
		holderId: string,
		heldUntil: Date,
		ctx: OperationContext,
	): Promise<void> {
		await this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.insert()
			.into(AgentMemoryEntryLockEntity)
			.values({ agentId, resourceId, holderId, heldUntil })
			.orIgnore()
			.execute();
	}

	async findByAgentResourceAndHolder(
		agentId: string,
		resourceId: string,
		holderId: string,
		ctx: OperationContext,
	): Promise<AgentMemoryEntryLockEntity | null> {
		return await this.table.managerFor(ctx).findOneBy(AgentMemoryEntryLockEntity, {
			agentId,
			resourceId,
			holderId,
		});
	}

	async deleteByAgentResourceAndHolder(
		agentId: string,
		resourceId: string,
		holderId: string,
		ctx: OperationContext,
	): Promise<void> {
		await this.table.managerFor(ctx).delete(AgentMemoryEntryLockEntity, {
			agentId,
			resourceId,
			holderId,
		});
	}
}
