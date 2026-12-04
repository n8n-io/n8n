import type { ModelComparisonStatus, ModelRef, SkippedCase } from '@n8n/api-types';
import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';

import { AgentModelComparison } from '../entities/agent-model-comparison.entity';

class ModelComparisonTable extends BaseRepository<AgentModelComparison> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(AgentModelComparison, dataSource.manager, transactionRunner);
	}
}

export type ComparisonRow = AgentModelComparison;

export interface NewComparison {
	agentId: string;
	projectId: string;
	createdBy: string;
	baseline: ModelRef;
	models: ModelRef[];
	repeats: number;
	skipped: SkippedCase[];
}

export type ComparisonPatch = Partial<
	Pick<ComparisonRow, 'status' | 'error' | 'startedAt' | 'finishedAt'>
>;

/** A comparison that has no result yet. A restart ends its job. */
const UNFINISHED: ModelComparisonStatus[] = ['queued', 'running'];

@Service()
export class ModelComparisonRepository {
	private readonly table: ModelComparisonTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new ModelComparisonTable(dataSource, transactionRunner);
	}

	async create(input: NewComparison, ctx: OperationContext = {}): Promise<ComparisonRow> {
		const manager = this.table.managerFor(ctx);
		const id = randomUUID();
		await manager.insert(AgentModelComparison, {
			id,
			...input,
			status: 'queued',
			error: null,
			startedAt: null,
			finishedAt: null,
		});
		return await manager.findOneByOrFail(AgentModelComparison, { id });
	}

	async find(
		agentId: string,
		id: string,
		ctx: OperationContext = {},
	): Promise<ComparisonRow | null> {
		return await this.table.managerFor(ctx).findOneBy(AgentModelComparison, { id, agentId });
	}

	async listByAgent(agentId: string, ctx: OperationContext = {}): Promise<ComparisonRow[]> {
		return await this.table
			.managerFor(ctx)
			.find(AgentModelComparison, { where: { agentId }, order: { createdAt: 'DESC', id: 'DESC' } });
	}

	async update(id: string, patch: ComparisonPatch, ctx: OperationContext = {}): Promise<void> {
		await this.table.managerFor(ctx).update(AgentModelComparison, { id }, patch);
	}

	/** Ends the comparisons whose job a restart lost. Returns how many it ended. */
	async markRunningAsFailed(error: string, ctx: OperationContext = {}): Promise<number> {
		const result = await this.table
			.managerFor(ctx)
			.update(
				AgentModelComparison,
				{ status: In(UNFINISHED) },
				{ status: 'failed', error, finishedAt: new Date() },
			);
		return result.affected ?? 0;
	}

	/** The runs and the recordings go with it (foreign key cascade). */
	async remove(agentId: string, id: string, ctx: OperationContext = {}): Promise<boolean> {
		const result = await this.table.managerFor(ctx).delete(AgentModelComparison, { id, agentId });
		return (result.affected ?? 0) > 0;
	}
}
