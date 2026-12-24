import { BaseRepository, type OperationContext, TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { InstanceAiThreadGrant } from '../entities/instance-ai-thread-grant.entity';

class InstanceAiThreadGrantTable extends BaseRepository<InstanceAiThreadGrant> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(InstanceAiThreadGrant, dataSource.manager, transactionRunner);
	}
}

@Service()
export class InstanceAiThreadGrantRepository {
	private readonly table: InstanceAiThreadGrantTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new InstanceAiThreadGrantTable(dataSource, transactionRunner);
	}

	/**
	 * Persist an "always allow" grant. Idempotent across mains via the composite
	 * PK — a concurrent duplicate is ignored rather than erroring.
	 */
	async grant(
		threadId: string,
		userId: string,
		grantKey: string,
		ctx: OperationContext,
	): Promise<void> {
		await this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.insert()
			.into(InstanceAiThreadGrant)
			.values({ threadId, userId, grantKey })
			.orIgnore()
			.execute();
	}

	/** Drop a grant. A no-op when the key was never granted. */
	async revoke(
		threadId: string,
		userId: string,
		grantKey: string,
		ctx: OperationContext,
	): Promise<void> {
		await this.table.managerFor(ctx).delete(InstanceAiThreadGrant, { threadId, userId, grantKey });
	}

	/** The grant keys this user holds in this thread. */
	async findKeys(threadId: string, userId: string, ctx: OperationContext): Promise<Set<string>> {
		const rows = await this.table.managerFor(ctx).find(InstanceAiThreadGrant, {
			where: { threadId, userId },
			select: ['grantKey'],
		});
		return new Set(rows.map((row) => row.grantKey));
	}
}
