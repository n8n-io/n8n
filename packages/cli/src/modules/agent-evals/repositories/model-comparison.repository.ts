import type {
	ModelComparisonStatus,
	ModelComparisonTrigger,
	ModelRef,
	SkippedCase,
} from '@n8n/api-types';
import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In, LessThan, Not } from '@n8n/typeorm';
import { validate as isUuid, v7 as uuidv7 } from 'uuid';

import { AgentModelComparison } from '../entities/agent-model-comparison.entity';
import { AgentModelComparisonRun } from '../entities/agent-model-comparison-run.entity';

class ModelComparisonTable extends BaseRepository<AgentModelComparison> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(AgentModelComparison, dataSource.manager, transactionRunner);
	}
}

export type ComparisonRow = AgentModelComparison;

export interface NewComparison {
	agentId: string;
	createdBy: string;
	baseline: ModelRef;
	models: ModelRef[];
	repeats: number;
	skipped: SkippedCase[];
	/** Defaults to `manual`. */
	trigger?: ModelComparisonTrigger;
	/** The cap of a scheduled check. Defaults to `null`: no cap. */
	spendCapUsd?: number | null;
}

export type ComparisonPatch = Partial<
	Pick<ComparisonRow, 'status' | 'error' | 'startedAt' | 'finishedAt' | 'skipped'>
>;

/** A comparison that has no result yet. Its job runs in one instance, and a restart ends it. */
const UNFINISHED: ModelComparisonStatus[] = ['queued', 'running'];

@Service()
export class ModelComparisonRepository {
	private readonly table: ModelComparisonTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new ModelComparisonTable(dataSource, transactionRunner);
	}

	async create(input: NewComparison, ctx: OperationContext = {}): Promise<ComparisonRow> {
		const manager = this.table.managerFor(ctx);
		const id = uuidv7();
		await manager.insert(AgentModelComparison, {
			id,
			...input,
			trigger: input.trigger ?? 'manual',
			spendCapUsd: input.spendCapUsd ?? null,
			status: 'queued',
			error: null,
			startedAt: null,
			finishedAt: null,
		});
		return await manager.findOneByOrFail(AgentModelComparison, { id });
	}

	/** `null` also for an id that is not a UUID: the id comes from the URL. */
	async find(
		agentId: string,
		id: string,
		ctx: OperationContext = {},
	): Promise<ComparisonRow | null> {
		if (!isUuid(id)) return null;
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

	/** The heartbeat of a running job: it shows that an instance still runs the comparison. */
	async touch(id: string, ctx: OperationContext = {}): Promise<void> {
		await this.table
			.managerFor(ctx)
			.update(AgentModelComparison, { id, status: In(UNFINISHED) }, { updatedAt: new Date() });
	}

	/**
	 * Ends the unfinished comparisons with no heartbeat since `cutoff`: no instance runs their job. Each
	 * comparison is ended in its own transaction. The update checks the heartbeat again, so a
	 * comparison whose job wrote a heartbeat after the read stays, with its runs. Only an ended
	 * comparison gets its queued and running runs cancelled. Returns how many comparisons it ended.
	 */
	async markStaleAsFailed(
		cutoff: Date,
		error: string,
		ctx: OperationContext = {},
	): Promise<number> {
		const stale = await this.table.managerFor(ctx).find(AgentModelComparison, {
			select: { id: true },
			where: { status: In(UNFINISHED), updatedAt: LessThan(cutoff) },
		});
		let ended = 0;
		for (const { id } of stale) {
			const claimed = await this.table.runInTransaction(ctx, async (manager) => {
				const finishedAt = new Date();
				const result = await manager.update(
					AgentModelComparison,
					{ id, status: In(UNFINISHED), updatedAt: LessThan(cutoff) },
					{ status: 'failed', error, finishedAt },
				);
				if ((result.affected ?? 0) === 0) return false;
				await manager.update(
					AgentModelComparisonRun,
					{ comparisonId: id, status: In(UNFINISHED) },
					{ status: 'cancelled', finishedAt },
				);
				return true;
			});
			if (claimed) ended += 1;
		}
		return ended;
	}

	/** `true` when the agent has a comparison that is queued or running. */
	async hasUnfinished(agentId: string, ctx: OperationContext = {}): Promise<boolean> {
		return await this.table
			.managerFor(ctx)
			.exists(AgentModelComparison, { where: { agentId, status: In(UNFINISHED) } });
	}

	/** The ended scheduled comparisons of the agent, other than `keepId`. A new check replaces them. */
	async listScheduledIdsBefore(
		agentId: string,
		keepId: string,
		ctx: OperationContext = {},
	): Promise<string[]> {
		const rows = await this.table.managerFor(ctx).find(AgentModelComparison, {
			select: { id: true },
			where: { agentId, trigger: 'schedule', id: Not(keepId), status: Not(In(UNFINISHED)) },
		});
		return rows.map(({ id }) => id);
	}

	/** The runs and the recordings go with it (foreign key cascade). */
	async remove(agentId: string, id: string, ctx: OperationContext = {}): Promise<boolean> {
		if (!isUuid(id)) return false;
		const result = await this.table.managerFor(ctx).delete(AgentModelComparison, { id, agentId });
		return (result.affected ?? 0) > 0;
	}
}
