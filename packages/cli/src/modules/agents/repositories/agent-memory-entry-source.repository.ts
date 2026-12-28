import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In } from '@n8n/typeorm';

import { AgentMemoryEntrySourceEntity } from '../entities/agent-memory-entry-source.entity';

class AgentMemoryEntrySourceTable extends BaseRepository<AgentMemoryEntrySourceEntity> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(AgentMemoryEntrySourceEntity, dataSource.manager, transactionRunner);
	}
}

@Service()
export class AgentMemoryEntrySourceRepository {
	private readonly table: AgentMemoryEntrySourceTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new AgentMemoryEntrySourceTable(dataSource, transactionRunner);
	}

	/** Oldest first. */
	async findByEntryIds(
		agentId: string,
		entryIds: string[],
		ctx: OperationContext,
	): Promise<AgentMemoryEntrySourceEntity[]> {
		if (entryIds.length === 0) return [];
		return await this.table.managerFor(ctx).find(AgentMemoryEntrySourceEntity, {
			where: { agentId, memoryEntryId: In(entryIds) },
			order: { createdAt: 'ASC', id: 'ASC' },
		});
	}

	/** Oldest first. */
	async findByCandidateIds(
		agentId: string,
		candidateIds: string[],
		ctx: OperationContext,
	): Promise<AgentMemoryEntrySourceEntity[]> {
		if (candidateIds.length === 0) return [];
		return await this.table.managerFor(ctx).find(AgentMemoryEntrySourceEntity, {
			where: { agentId, candidateId: In(candidateIds) },
			order: { createdAt: 'ASC', id: 'ASC' },
		});
	}
}
