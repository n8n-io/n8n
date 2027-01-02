import type {
	ModelComparisonStatus,
	ModelComparisonTrigger,
	ModelRef,
	SkippedCase,
} from '@n8n/api-types';
import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In, LessThan, Not, type EntityManager } from '@n8n/typeorm';
import { validate as isUuid, v7 as uuidv7 } from 'uuid';

import { Agent } from '@/modules/agents/entities/agent.entity';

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
	Pick<ComparisonRow, 'status' | 'error' | 'startedAt' | 'finishedAt' | 'skipped' | 'replayedAt'>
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

	/**
	 * Records `at` as the first start of the candidate, only when the comparison has no start of it
	 * yet. A replay starts the runs again, but the first start stays. One conditional statement, so
	 * runs that start at the same time do not remove the start of another candidate.
	 */
	async recordCandidateStart(
		comparisonId: string,
		modelKey: string,
		at: Date,
		ctx: OperationContext = {},
	): Promise<void> {
		const manager = this.table.managerFor(ctx);
		const column = manager.connection.driver.escape('candidateStartedAt');
		const isPostgres = manager.connection.options.type === 'postgres';
		const starts = isPostgres
			? `COALESCE(${column}::jsonb, '{}'::jsonb)`
			: `COALESCE(${column}, '{}')`;
		// SQLite reads the key as a quoted label of the JSON path, so a `/` or a `@` in it is safe.
		const added = isPostgres
			? `(${starts} || jsonb_build_object(CAST(:modelKey AS text), CAST(:at AS text)))::json`
			: `json_set(${starts}, '$.' || json_quote(:modelKey), :at)`;
		const missing = isPostgres
			? `(${starts} -> CAST(:modelKey AS text)) IS NULL`
			: `json_extract(${starts}, '$.' || json_quote(:modelKey)) IS NULL`;
		await manager
			.createQueryBuilder()
			.update(AgentModelComparison)
			.set({ candidateStartedAt: () => added })
			.where('id = :comparisonId', { comparisonId })
			.andWhere(missing)
			.setParameters({ modelKey, at: at.toISOString() })
			.execute();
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

	/**
	 * Stores a new `queued` comparison when the agent has no unfinished one. `null` when it has one.
	 * The check and the insert hold the lock of the agent, so two mains cannot both start one.
	 */
	async createIfIdle(
		input: NewComparison,
		ctx: OperationContext = {},
	): Promise<ComparisonRow | null> {
		const id = uuidv7();
		const created = await this.withAgentLock(input.agentId, ctx, async (manager) => {
			if (await this.isBusy(manager, input.agentId)) return false;
			await manager.insert(AgentModelComparison, {
				id,
				...input,
				status: 'queued',
				error: null,
				startedAt: null,
				finishedAt: null,
			});
			return true;
		});
		if (!created) return null;
		return await this.table.managerFor(ctx).findOneByOrFail(AgentModelComparison, { id });
	}

	/**
	 * Sets a finished comparison of the agent back to `running` for a replay. `false` when the agent has
	 * an unfinished comparison: another replay or job runs. The check and the update hold the lock of
	 * the agent, so two mains cannot both claim one. The heartbeat is written too, so that a sweep does
	 * not end the comparison before its job starts.
	 */
	async claimForReplay(agentId: string, id: string, ctx: OperationContext = {}): Promise<boolean> {
		return await this.withAgentLock(agentId, ctx, async (manager) => {
			if (await this.isBusy(manager, agentId)) return false;
			const now = new Date();
			const result = await manager.update(
				AgentModelComparison,
				{ id, agentId, status: Not(In(UNFINISHED)) },
				{
					status: 'running',
					error: null,
					startedAt: now,
					finishedAt: null,
					replayedAt: now,
					updatedAt: now,
				},
			);
			return (result.affected ?? 0) > 0;
		});
	}

	/**
	 * Runs `work` in a transaction that locks the row of the agent on Postgres. A second main waits for
	 * the lock, and then reads what the first one wrote. SQLite runs on one main, where one write
	 * transaction runs at a time.
	 */
	private async withAgentLock<T>(
		agentId: string,
		ctx: OperationContext,
		work: (manager: EntityManager) => Promise<T>,
	): Promise<T> {
		return await this.table.runInTransaction(ctx, async (manager) => {
			if (manager.connection.options.type === 'postgres') {
				await manager.findOne(Agent, {
					select: { id: true },
					where: { id: agentId },
					lock: { mode: 'pessimistic_write' },
				});
			}
			return await work(manager);
		});
	}

	private async isBusy(manager: EntityManager, agentId: string): Promise<boolean> {
		return await manager.exists(AgentModelComparison, {
			where: { agentId, status: In(UNFINISHED) },
		});
	}

	/**
	 * Removes a comparison that is over. `false` when it is unfinished (a replay claimed it) or gone, so
	 * a delete cannot remove a comparison that runs. The runs and the recordings go with it.
	 */
	async removeIfFinished(
		agentId: string,
		id: string,
		ctx: OperationContext = {},
	): Promise<boolean> {
		if (!isUuid(id)) return false;
		const result = await this.table
			.managerFor(ctx)
			.delete(AgentModelComparison, { id, agentId, status: Not(In(UNFINISHED)) });
		return (result.affected ?? 0) > 0;
	}

	/** The runs and the recordings go with it (foreign key cascade). */
	async remove(agentId: string, id: string, ctx: OperationContext = {}): Promise<boolean> {
		if (!isUuid(id)) return false;
		const result = await this.table.managerFor(ctx).delete(AgentModelComparison, { id, agentId });
		return (result.affected ?? 0) > 0;
	}
}
