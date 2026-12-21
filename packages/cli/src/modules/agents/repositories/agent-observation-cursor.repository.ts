import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { AgentObservationCursorEntity } from '../entities/agent-observation-cursor.entity';

class AgentObservationCursorTable extends BaseRepository<AgentObservationCursorEntity> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(AgentObservationCursorEntity, dataSource.manager, transactionRunner);
	}
}

@Service()
export class AgentObservationCursorRepository {
	private readonly table: AgentObservationCursorTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new AgentObservationCursorTable(dataSource, transactionRunner);
	}

	async findByAgentAndScope(
		agentId: string,
		observationScopeId: string,
		ctx: OperationContext,
	): Promise<AgentObservationCursorEntity | null> {
		return await this.table.managerFor(ctx).findOneBy(AgentObservationCursorEntity, {
			agentId,
			observationScopeId,
		});
	}

	async upsertForScope(
		cursor: Pick<
			AgentObservationCursorEntity,
			'agentId' | 'observationScopeId' | 'lastObservedMessageId' | 'lastObservedAt' | 'updatedAt'
		> &
			Partial<Pick<AgentObservationCursorEntity, 'workingSet'>>,
		ctx: OperationContext,
	): Promise<void> {
		await this.table.managerFor(ctx).upsert(AgentObservationCursorEntity, cursor, {
			conflictPaths: ['agentId', 'observationScopeId'],
			skipUpdateIfNoValuesChanged: false,
		});
	}

	async updateResumeStateForScope(
		agentId: string,
		observationScopeId: string,
		updatedAt: Date,
		resumeColumns: Pick<
			AgentObservationCursorEntity,
			'resumeFromMessageId' | 'resumeFromAt' | 'resumeNotes' | 'lastRequestTokens' | 'lastModelId'
		>,
		ctx: OperationContext,
	): Promise<void> {
		// Keep updatedAt: the Observer commit matches the cursor row on it.
		await this.table
			.managerFor(ctx)
			.update(
				AgentObservationCursorEntity,
				{ agentId, observationScopeId, updatedAt },
				{ ...resumeColumns, updatedAt },
			);
	}
}
