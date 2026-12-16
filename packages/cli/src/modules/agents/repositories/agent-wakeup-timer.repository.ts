import { BaseRepository, type OperationContext, TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In } from '@n8n/typeorm';

import {
	AgentWakeupTimer,
	type AgentWakeupTimerMode,
	type AgentWakeupTimerStatus,
} from '../entities/agent-wakeup-timer.entity';

class AgentWakeupTimerTable extends BaseRepository<AgentWakeupTimer> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(AgentWakeupTimer, dataSource.manager, transactionRunner);
	}
}

export interface CreateAgentWakeupTimerInput {
	id: string;
	threadId: string | null;
	agentId: string;
	projectId: string;
	resourceId: string;
	principalHash: string | null;
	executionId: string | null;
	wakeAt: Date;
	reason: string;
	mode?: AgentWakeupTimerMode;
	metadata?: Record<string, unknown> | null;
}

export interface AgentWakeupTimerListFilter {
	projectId: string;
	agentId?: string;
	threadId?: string;
	status?: AgentWakeupTimerStatus | 'all';
	from?: Date;
	to?: Date;
	limit?: number;
	callerUserId?: string;
	callerPrincipalHash?: string;
}

export interface UpdateAgentWakeupTimerInput {
	wakeAt?: Date;
	reason?: string;
	metadata?: Record<string, unknown> | null;
}

export interface ThreadNextWakeup {
	nextWakeAt: Date;
	count: number;
}

export type CancelledWakeupRow = Pick<
	AgentWakeupTimer,
	'id' | 'threadId' | 'projectId' | 'agentId' | 'executionId'
>;

const DEFAULT_FIRED_TIMELINE_LIMIT = 100;

@Service()
export class AgentWakeupTimerRepository {
	private readonly table: AgentWakeupTimerTable;

	constructor(
		dataSource: DataSource,
		private readonly transactionRunner: TransactionRunner,
	) {
		this.table = new AgentWakeupTimerTable(dataSource, transactionRunner);
	}

	async create(
		input: CreateAgentWakeupTimerInput,
		ctx: OperationContext = {},
	): Promise<AgentWakeupTimer> {
		const manager = this.table.managerFor(ctx);
		const entity = manager.create(AgentWakeupTimer, {
			...input,
			mode: input.mode ?? 'same_session',
			metadata: input.metadata ?? null,
			status: 'pending',
			firedAt: null,
			cancelledAt: null,
		});
		return await manager.save(AgentWakeupTimer, entity);
	}

	async findById(id: string, ctx: OperationContext = {}): Promise<AgentWakeupTimer | null> {
		return await this.table.managerFor(ctx).findOneBy(AgentWakeupTimer, { id });
	}

	async findByIdForAgent(
		id: string,
		projectId: string,
		agentId: string,
		ctx: OperationContext = {},
	): Promise<AgentWakeupTimer | null> {
		return await this.table.managerFor(ctx).findOneBy(AgentWakeupTimer, { id, projectId, agentId });
	}

	async findByFilter(
		filter: AgentWakeupTimerListFilter,
		ctx: OperationContext = {},
	): Promise<AgentWakeupTimer[]> {
		const qb = this.table
			.managerFor(ctx)
			.createQueryBuilder(AgentWakeupTimer, 'timer')
			.where('timer.projectId = :projectId', { projectId: filter.projectId });

		if (filter.agentId) qb.andWhere('timer.agentId = :agentId', { agentId: filter.agentId });
		if (filter.threadId) qb.andWhere('timer.threadId = :threadId', { threadId: filter.threadId });
		const status = filter.status ?? 'pending';
		if (status !== 'all') qb.andWhere('timer.status = :status', { status });
		if (filter.from) qb.andWhere('timer.wakeAt >= :from', { from: filter.from });
		if (filter.to) qb.andWhere('timer.wakeAt <= :to', { to: filter.to });

		if (filter.callerUserId) {
			qb.leftJoin('timer.thread', 'thread').andWhere(
				'((timer.threadId IS NOT NULL AND (thread.accessScope = :projectScope OR thread.ownerId = :callerUserId)) OR (timer.threadId IS NULL AND timer.principalHash = :callerPrincipalHash))',
				{
					projectScope: 'project',
					callerUserId: filter.callerUserId,
					callerPrincipalHash: filter.callerPrincipalHash ?? '',
				},
			);
		}

		qb.orderBy('timer.wakeAt', 'ASC').addOrderBy('timer.createdAt', 'ASC');
		if (filter.limit) qb.take(filter.limit);
		return await qb.getMany();
	}

	async findPendingByThread(
		threadId: string,
		ctx: OperationContext = {},
	): Promise<AgentWakeupTimer[]> {
		return await this.table.managerFor(ctx).find(AgentWakeupTimer, {
			where: { threadId, status: 'pending' },
			order: { wakeAt: 'ASC', createdAt: 'ASC' },
		});
	}

	async findFiredByThread(
		threadId: string,
		limit = DEFAULT_FIRED_TIMELINE_LIMIT,
		ctx: OperationContext = {},
	): Promise<AgentWakeupTimer[]> {
		const recent = await this.table.managerFor(ctx).find(AgentWakeupTimer, {
			where: { threadId, status: 'fired' },
			order: { firedAt: 'DESC', wakeAt: 'DESC' },
			take: limit,
		});
		return recent.reverse();
	}

	async countPendingByThread(threadId: string, ctx: OperationContext = {}): Promise<number> {
		return await this.table.managerFor(ctx).countBy(AgentWakeupTimer, {
			threadId,
			status: 'pending',
		});
	}

	async countPendingByAgent(agentId: string, ctx: OperationContext = {}): Promise<number> {
		return await this.table.managerFor(ctx).countBy(AgentWakeupTimer, {
			agentId,
			status: 'pending',
		});
	}

	async findNextPendingByThreadIds(
		threadIds: string[],
		ctx: OperationContext = {},
	): Promise<Map<string, ThreadNextWakeup>> {
		const result = new Map<string, ThreadNextWakeup>();
		if (threadIds.length === 0) return result;

		const rows = await this.table.managerFor(ctx).find(AgentWakeupTimer, {
			where: { threadId: In(threadIds), status: 'pending' },
			select: { threadId: true, wakeAt: true },
			order: { wakeAt: 'ASC' },
		});

		for (const row of rows) {
			if (!row.threadId) continue;
			const existing = result.get(row.threadId);
			if (!existing) {
				result.set(row.threadId, { nextWakeAt: row.wakeAt, count: 1 });
			} else {
				existing.count += 1;
				if (row.wakeAt.getTime() < existing.nextWakeAt.getTime()) {
					existing.nextWakeAt = row.wakeAt;
				}
			}
		}

		return result;
	}

	async findAllPending(ctx: OperationContext = {}): Promise<AgentWakeupTimer[]> {
		return await this.table.managerFor(ctx).find(AgentWakeupTimer, {
			where: { status: 'pending' },
			order: { wakeAt: 'ASC', createdAt: 'ASC' },
		});
	}

	async findPendingThreadIdsByProject(
		projectId: string,
		ctx: OperationContext = {},
	): Promise<string[]> {
		const rows = await this.table
			.managerFor(ctx)
			.createQueryBuilder(AgentWakeupTimer, 'timer')
			.select('DISTINCT timer.threadId', 'threadId')
			.where('timer.projectId = :projectId', { projectId })
			.andWhere('timer.status = :status', { status: 'pending' })
			.andWhere('timer.threadId IS NOT NULL')
			.getRawMany<{ threadId: string }>();
		return rows.map((row) => row.threadId);
	}

	async updatePending(
		id: string,
		projectId: string,
		agentId: string,
		patch: UpdateAgentWakeupTimerInput,
		ctx: OperationContext = {},
	): Promise<AgentWakeupTimer | null> {
		const updates: Partial<Pick<AgentWakeupTimer, 'wakeAt' | 'reason' | 'metadata'>> = {};
		if (patch.wakeAt !== undefined) updates.wakeAt = patch.wakeAt;
		if (patch.reason !== undefined) updates.reason = patch.reason;
		if (patch.metadata !== undefined) updates.metadata = patch.metadata;
		if (Object.keys(updates).length === 0) {
			const existing = await this.findByIdForAgent(id, projectId, agentId, ctx);
			return existing?.status === 'pending' ? existing : null;
		}

		const result = await this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.update(AgentWakeupTimer)
			.set(updates)
			.where('id = :id', { id })
			.andWhere('projectId = :projectId', { projectId })
			.andWhere('agentId = :agentId', { agentId })
			.andWhere('status = :status', { status: 'pending' })
			.execute();
		if ((result.affected ?? 0) === 0) return null;
		return await this.findByIdForAgent(id, projectId, agentId, ctx);
	}

	/**
	 * Atomically transitions a pending, due timer to `fired`. Returns `true` only
	 * for the first caller, preventing duplicate agent turns on retried delivery.
	 */
	async claimForFire(id: string, now: Date, ctx: OperationContext = {}): Promise<boolean> {
		const update = await this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.update(AgentWakeupTimer)
			.set({ status: 'fired', firedAt: now })
			.where('id = :id', { id })
			.andWhere('status = :status', { status: 'pending' })
			.andWhere('wakeAt <= :now', { now })
			.execute();
		return (update.affected ?? 0) > 0;
	}

	async releaseFireClaim(id: string, ctx: OperationContext = {}): Promise<void> {
		await this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.update(AgentWakeupTimer)
			.set({ status: 'pending', firedAt: null })
			.where('id = :id', { id })
			.andWhere('status = :status', { status: 'fired' })
			.execute();
	}

	async findPendingByAgent(
		agentId: string,
		options?: { publishedOnly?: boolean },
		ctx: OperationContext = {},
	): Promise<CancelledWakeupRow[]> {
		const qb = this.table
			.managerFor(ctx)
			.createQueryBuilder(AgentWakeupTimer, 'timer')
			.select([
				'timer.id',
				'timer.threadId',
				'timer.projectId',
				'timer.agentId',
				'timer.executionId',
			])
			.where('timer.agentId = :agentId AND timer.status = :status', { agentId, status: 'pending' });
		if (options?.publishedOnly) {
			qb.andWhere('timer.resourceId NOT LIKE :draftPrefix', { draftPrefix: 'draft-chat:%' });
		}
		return await qb.getMany();
	}

	async cancelById(
		id: string,
		threadId: string | null,
		now: Date,
		ctx: OperationContext = {},
	): Promise<boolean> {
		const qb = this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.update(AgentWakeupTimer)
			.set({ status: 'cancelled', cancelledAt: now })
			.where('id = :id', { id })
			.andWhere('status = :status', { status: 'pending' });
		if (threadId !== null) {
			qb.andWhere('threadId = :threadId', { threadId });
		} else {
			qb.andWhere('threadId IS NULL');
		}
		const update = await qb.execute();
		return (update.affected ?? 0) > 0;
	}

	async cancelByIdForAgent(
		id: string,
		projectId: string,
		agentId: string,
		now: Date,
		ctx: OperationContext = {},
	): Promise<boolean> {
		const update = await this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.update(AgentWakeupTimer)
			.set({ status: 'cancelled', cancelledAt: now })
			.where('id = :id', { id })
			.andWhere('projectId = :projectId', { projectId })
			.andWhere('agentId = :agentId', { agentId })
			.andWhere('status = :status', { status: 'pending' })
			.execute();
		return (update.affected ?? 0) > 0;
	}

	/**
	 * Cancels all pending wakeup timers for a thread and returns only the timer
	 * ids that were actually transitioned from `pending` to `cancelled`.
	 */
	async cancelAllPendingForThread(
		threadId: string,
		now: Date,
		ctx: OperationContext = {},
	): Promise<string[]> {
		return await this.transactionRunner.run(ctx, async (txCtx) => {
			const pending = await this.findPendingByThread(threadId, txCtx);
			const cancelled = await this.cancelPendingRows(pending, now, txCtx);
			return cancelled.map((timer) => timer.id);
		});
	}

	/**
	 * Cancels pending wakeup timers for an agent (optionally only published/non-draft ones)
	 * and returns the rows that transitioned from `pending` to `cancelled`.
	 */
	async cancelAllPendingForAgent(
		agentId: string,
		now: Date,
		options?: { publishedOnly?: boolean },
		ctx: OperationContext = {},
	): Promise<CancelledWakeupRow[]> {
		return await this.transactionRunner.run(ctx, async (txCtx) => {
			const pending = await this.findPendingByAgent(agentId, options, txCtx);
			return await this.cancelPendingRows(pending, now, txCtx);
		});
	}

	private async cancelPendingRows<T extends CancelledWakeupRow>(
		pending: T[],
		now: Date,
		txCtx: OperationContext,
	): Promise<T[]> {
		if (pending.length === 0) return [];
		const ids = pending.map((timer) => timer.id);
		const update = await this.table
			.managerFor(txCtx)
			.createQueryBuilder()
			.update(AgentWakeupTimer)
			.set({ status: 'cancelled', cancelledAt: now })
			.where('id IN (:...ids)', { ids })
			.andWhere('status = :status', { status: 'pending' })
			.execute();

		const affected = update.affected ?? 0;
		if (affected === 0) return [];
		if (affected === ids.length) return pending;

		const cancelledIds = new Set(
			(
				await this.table.managerFor(txCtx).find(AgentWakeupTimer, {
					where: { id: In(ids), status: 'cancelled', cancelledAt: now },
					select: { id: true },
				})
			).map((row) => row.id),
		);
		return pending.filter((row) => cancelledIds.has(row.id));
	}
}
