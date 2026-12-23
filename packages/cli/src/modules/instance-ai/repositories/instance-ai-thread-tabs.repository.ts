import type { AssistantThreadTabsState } from '@n8n/api-types';
import { BaseRepository, type OperationContext, TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { InstanceAiThreadTabs } from '../entities/instance-ai-thread-tabs.entity';

class InstanceAiThreadTabsTable extends BaseRepository<InstanceAiThreadTabs> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(InstanceAiThreadTabs, dataSource.manager, transactionRunner);
	}
}

@Service()
export class InstanceAiThreadTabsRepository {
	private readonly table: InstanceAiThreadTabsTable;

	constructor(
		dataSource: DataSource,
		private readonly transactionRunner: TransactionRunner,
	) {
		this.table = new InstanceAiThreadTabsTable(dataSource, transactionRunner);
	}

	/** The stored tabs of this user in this thread, as saved. `null` when none are stored. */
	async findState(threadId: string, userId: string, ctx: OperationContext): Promise<unknown> {
		const row = await this.table
			.managerFor(ctx)
			.findOne(InstanceAiThreadTabs, { where: { threadId, userId }, select: ['state'] });
		return row?.state ?? null;
	}

	/** Replace the stored tabs. The composite PK makes concurrent saves last-write-wins. */
	async saveState(
		threadId: string,
		userId: string,
		state: AssistantThreadTabsState,
		ctx: OperationContext,
	): Promise<void> {
		await this.table
			.managerFor(ctx)
			.upsert(InstanceAiThreadTabs, { threadId, userId, state, updatedAt: new Date() }, [
				'threadId',
				'userId',
			]);
	}

	/**
	 * Read the stored tabs, as saved or `null`, and write the state that `update`
	 * returns. `update` returns `null` to keep the stored tabs as they are.
	 */
	async updateState(
		threadId: string,
		userId: string,
		update: (stored: unknown) => AssistantThreadTabsState | null,
		ctx: OperationContext,
	): Promise<void> {
		await this.transactionRunner.run(ctx, async (txCtx) => {
			const manager = this.table.managerFor(txCtx);
			const row = await manager.findOne(InstanceAiThreadTabs, {
				where: { threadId, userId },
				select: ['state'],
				lock:
					manager.connection.options.type === 'postgres'
						? { mode: 'pessimistic_write' }
						: undefined,
			});
			const state = update(row?.state ?? null);
			if (state === null) return;
			await manager.upsert(
				InstanceAiThreadTabs,
				{ threadId, userId, state, updatedAt: new Date() },
				['threadId', 'userId'],
			);
		});
	}
}
