import type { GoldCaseState } from '@n8n/api-types';
import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In, IsNull } from '@n8n/typeorm';
import { v7 as uuidv7 } from 'uuid';

import { AgentGoldCase } from '../entities/agent-gold-case.entity';

class GoldCaseTable extends BaseRepository<AgentGoldCase> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(AgentGoldCase, dataSource.manager, transactionRunner);
	}
}

export type GoldCaseRow = AgentGoldCase;

/** Keeps one `IN` list below the bound-parameter limit of SQLite. */
const THREAD_BATCH_SIZE = 500;

export interface GoldCaseInput {
	agentId: string;
	threadId: string;
	state: GoldCaseState;
	userMessages: string[];
	createdBy: string;
}

@Service()
export class GoldCaseRepository {
	private readonly table: GoldCaseTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new GoldCaseTable(dataSource, transactionRunner);
	}

	/** One row for each agent and session. A second call changes the state and the messages, not the goal. */
	async upsert(input: GoldCaseInput, ctx: OperationContext = {}): Promise<GoldCaseRow> {
		const manager = this.table.managerFor(ctx);
		const now = new Date();
		await manager
			.createQueryBuilder()
			.insert()
			.into(AgentGoldCase)
			.values({ id: uuidv7(), ...input, createdAt: now, updatedAt: now })
			.orUpdate(['state', 'userMessages', 'updatedAt'], ['agentId', 'threadId'])
			.execute();
		return await manager.findOneByOrFail(AgentGoldCase, {
			agentId: input.agentId,
			threadId: input.threadId,
		});
	}

	async listByAgent(agentId: string, ctx: OperationContext = {}): Promise<GoldCaseRow[]> {
		return await this.table
			.managerFor(ctx)
			.find(AgentGoldCase, { where: { agentId }, order: { createdAt: 'ASC', id: 'ASC' } });
	}

	/** The stored goal of each of these sessions of the agent. A session with no goal has no entry. */
	async findGoalsByThreads(
		agentId: string,
		threadIds: string[],
		ctx: OperationContext = {},
	): Promise<Map<string, string>> {
		const goals = new Map<string, string>();
		const manager = this.table.managerFor(ctx);
		for (let start = 0; start < threadIds.length; start += THREAD_BATCH_SIZE) {
			const rows = await manager.find(AgentGoldCase, {
				select: { threadId: true, goal: true },
				where: { agentId, threadId: In(threadIds.slice(start, start + THREAD_BATCH_SIZE)) },
			});
			for (const { threadId, goal } of rows) if (goal) goals.set(threadId, goal);
		}
		return goals;
	}

	/** Only rows of this agent: an id of another agent is ignored. */
	async findByIds(
		agentId: string,
		ids: string[],
		ctx: OperationContext = {},
	): Promise<GoldCaseRow[]> {
		if (ids.length === 0) return [];
		return await this.table.managerFor(ctx).find(AgentGoldCase, {
			where: { agentId, id: In(ids) },
			order: { createdAt: 'ASC', id: 'ASC' },
		});
	}

	async findByThread(
		agentId: string,
		threadId: string,
		ctx: OperationContext = {},
	): Promise<GoldCaseRow | null> {
		return await this.table.managerFor(ctx).findOneBy(AgentGoldCase, { agentId, threadId });
	}

	/** The sessions of the list that a gold case of the agent reads. */
	async findThreadIds(
		agentId: string,
		threadIds: string[],
		ctx: OperationContext = {},
	): Promise<Set<string>> {
		if (threadIds.length === 0) return new Set();
		const rows = await this.table.managerFor(ctx).find(AgentGoldCase, {
			where: { agentId, threadId: In(threadIds) },
			select: ['threadId'],
		});
		return new Set(rows.map(({ threadId }) => threadId));
	}

	async remove(agentId: string, threadId: string, ctx: OperationContext = {}): Promise<void> {
		await this.table.managerFor(ctx).delete(AgentGoldCase, { agentId, threadId });
	}

	/** Writes the goal only when the case has none. `true` when it wrote. */
	async setGoalIfEmpty(id: string, goal: string, ctx: OperationContext = {}): Promise<boolean> {
		const result = await this.table
			.managerFor(ctx)
			.update(AgentGoldCase, { id, goal: IsNull() }, { goal });
		return (result.affected ?? 0) > 0;
	}

	/**
	 * Replaces the user messages, but only of a case that is gold now. One conditional update, so a
	 * case that the user rejected at the same time stays as it is. `false` when no gold case matched.
	 */
	async updateGoldMessages(
		agentId: string,
		threadId: string,
		userMessages: string[],
		ctx: OperationContext = {},
	): Promise<boolean> {
		const result = await this.table
			.managerFor(ctx)
			.update(
				AgentGoldCase,
				{ agentId, threadId, state: 'gold' },
				{ userMessages, updatedAt: new Date() },
			);
		return (result.affected ?? 0) > 0;
	}

	/** Replaces the goal. `false` when the session has no gold case. */
	async updateGoal(
		agentId: string,
		threadId: string,
		goal: string,
		ctx: OperationContext = {},
	): Promise<boolean> {
		const result = await this.table
			.managerFor(ctx)
			.update(AgentGoldCase, { agentId, threadId }, { goal });
		return (result.affected ?? 0) > 0;
	}
}
