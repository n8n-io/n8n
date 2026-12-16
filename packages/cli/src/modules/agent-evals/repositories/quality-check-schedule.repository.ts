import type { QualityCheckOutcome } from '@n8n/api-types';
import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In, Not } from '@n8n/typeorm';

import { AgentQualityCheckSchedule } from '../entities/agent-quality-check-schedule.entity';

class QualityCheckScheduleTable extends BaseRepository<AgentQualityCheckSchedule> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(AgentQualityCheckSchedule, dataSource.manager, transactionRunner);
	}
}

export type QualityCheckScheduleRow = AgentQualityCheckSchedule;

export type NewQualityCheckSchedule = Pick<
	QualityCheckScheduleRow,
	| 'agentId'
	| 'projectId'
	| 'cadence'
	| 'spendCapUsd'
	| 'runAsUserId'
	| 'baseline'
	| 'models'
	| 'repeats'
>;

export interface QualityCheckOutcomePatch {
	lastRunAt: Date;
	lastOutcome: QualityCheckOutcome;
	lastError: string | null;
	lastComparisonId?: string;
}

@Service()
export class QualityCheckScheduleRepository {
	private readonly table: QualityCheckScheduleTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new QualityCheckScheduleTable(dataSource, transactionRunner);
	}

	async find(agentId: string, ctx: OperationContext = {}): Promise<QualityCheckScheduleRow | null> {
		return await this.table.managerFor(ctx).findOneBy(AgentQualityCheckSchedule, { agentId });
	}

	/** Saves the schedule of the agent. A save keeps the outcome of the last check. */
	async upsert(
		input: NewQualityCheckSchedule,
		ctx: OperationContext = {},
	): Promise<QualityCheckScheduleRow> {
		const manager = this.table.managerFor(ctx);
		await manager.upsert(AgentQualityCheckSchedule, input, ['agentId']);
		return await manager.findOneByOrFail(AgentQualityCheckSchedule, { agentId: input.agentId });
	}

	async recordOutcome(
		agentId: string,
		patch: QualityCheckOutcomePatch,
		ctx: OperationContext = {},
	): Promise<void> {
		await this.table.managerFor(ctx).update(AgentQualityCheckSchedule, { agentId }, patch);
	}

	async remove(agentId: string, ctx: OperationContext = {}): Promise<void> {
		await this.table.managerFor(ctx).delete(AgentQualityCheckSchedule, { agentId });
	}

	/** The agents of `agentIds` that still have a schedule, enabled or not. */
	async findExistingAgentIds(agentIds: string[], ctx: OperationContext = {}): Promise<Set<string>> {
		if (agentIds.length === 0) return new Set();
		const rows = await this.table.managerFor(ctx).find(AgentQualityCheckSchedule, {
			select: { agentId: true },
			where: { agentId: In(agentIds) },
		});
		return new Set(rows.map(({ agentId }) => agentId));
	}

	/** The schedules that run checks. */
	async listActive(ctx: OperationContext = {}): Promise<QualityCheckScheduleRow[]> {
		return await this.table
			.managerFor(ctx)
			.find(AgentQualityCheckSchedule, { where: { cadence: Not('disabled') } });
	}
}
