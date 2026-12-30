import { BaseRepository, type OperationContext, TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { AgentThreadGrant } from '../entities/agent-thread-grant.entity';

class AgentThreadGrantTable extends BaseRepository<AgentThreadGrant> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(AgentThreadGrant, dataSource.manager, transactionRunner);
	}
}

@Service()
export class AgentThreadGrantRepository {
	private readonly table: AgentThreadGrantTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new AgentThreadGrantTable(dataSource, transactionRunner);
	}

	async grant(threadId: string, grantKey: string, ctx: OperationContext): Promise<void> {
		await this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.insert()
			.into(AgentThreadGrant)
			.values({ threadId, grantKey })
			.orIgnore()
			.execute();
	}

	async revoke(threadId: string, grantKey: string, ctx: OperationContext): Promise<void> {
		await this.table.managerFor(ctx).delete(AgentThreadGrant, { threadId, grantKey });
	}

	async findKeys(threadId: string, ctx: OperationContext): Promise<Set<string>> {
		const grants = await this.table
			.managerFor(ctx)
			.find(AgentThreadGrant, { where: { threadId }, select: ['grantKey'] });
		return new Set(grants.map(({ grantKey }) => grantKey));
	}
}
