import { BaseRepository, OperationContext, TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, LessThan } from '@n8n/typeorm';

import { AssistantUsageEvent } from './assistant-usage-event.entity';

class AssistantUsageEventTable extends BaseRepository<AssistantUsageEvent> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(AssistantUsageEvent, dataSource.manager, transactionRunner);
	}
}

type NewAssistantUsageEvent = Pick<
	AssistantUsageEvent,
	'type' | 'userId' | 'threadId' | 'projectId'
> &
	Partial<Pick<AssistantUsageEvent, 'resourceType' | 'resourceId' | 'data'>>;

type NewAssistantResourceEvent = Pick<AssistantUsageEvent, 'userId' | 'threadId' | 'projectId'> & {
	type: 'resource-created' | 'resource-modified';
	resourceType: string;
	resourceId: string;
};

/** The tokens of the model calls of one model, in one thread. */
export type NewAssistantTokenUsage = Pick<
	AssistantUsageEvent,
	'userId' | 'threadId' | 'projectId'
> & {
	model: string;
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
};

@Service()
export class AssistantUsageRepository {
	private readonly table: AssistantUsageEventTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new AssistantUsageEventTable(dataSource, transactionRunner);
	}

	async addEvent(row: NewAssistantUsageEvent, ctx: OperationContext) {
		// A copy, because the insert writes the generated ID back to the values.
		await this.table.managerFor(ctx).insert(AssistantUsageEvent, { ...row });
	}

	/**
	 * Adds an event that names only the thread. Its project is the project of
	 * the latest message of the thread, or `null` when the thread has none.
	 */
	async addThreadEvent(row: Omit<NewAssistantUsageEvent, 'projectId'>, ctx: OperationContext) {
		const manager = this.table.managerFor(ctx);
		const message = await manager.findOne(AssistantUsageEvent, {
			select: { projectId: true },
			where: { threadId: row.threadId, type: 'message-sent' },
			order: { id: 'DESC' },
		});
		await manager.insert(AssistantUsageEvent, { ...row, projectId: message?.projectId ?? null });
	}

	/**
	 * Does nothing when the event is already recorded: a creation once for each
	 * resource, and a change once for each resource and thread.
	 */
	async addResourceEvent(row: NewAssistantResourceEvent, ctx: OperationContext) {
		await this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.insert()
			.into(AssistantUsageEvent)
			.values({ ...row })
			.orIgnore()
			.execute();
	}

	async addTokenUsage(rows: NewAssistantTokenUsage[], ctx: OperationContext) {
		if (rows.length === 0) return;
		await this.table.managerFor(ctx).insert(
			AssistantUsageEvent,
			rows.map((row) => ({ ...row, type: 'tokens-used' as const })),
		);
	}

	/** Deletes the events created before the date, and returns how many it deleted. */
	async deleteCreatedBefore(date: Date, ctx: OperationContext): Promise<number> {
		const result = await this.table
			.managerFor(ctx)
			.delete(AssistantUsageEvent, { createdAt: LessThan(date) });
		return result.affected ?? 0;
	}
}
