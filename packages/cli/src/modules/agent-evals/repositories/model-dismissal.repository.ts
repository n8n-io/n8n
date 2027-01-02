import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { AgentModelDismissal } from '../entities/agent-model-dismissal.entity';

class ModelDismissalTable extends BaseRepository<AgentModelDismissal> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(AgentModelDismissal, dataSource.manager, transactionRunner);
	}
}

export type DismissalRow = AgentModelDismissal;

export interface DismissalInput {
	agentId: string;
	baselineKey: string;
	modelKey: string;
	comparisonId: string;
	userId: string;
}

@Service()
export class ModelDismissalRepository {
	private readonly table: ModelDismissalTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new ModelDismissalTable(dataSource, transactionRunner);
	}

	/** One row for each agent, baseline and model. A second call changes the comparison, the user and the time. */
	async upsert(input: DismissalInput, ctx: OperationContext = {}): Promise<void> {
		const now = new Date();
		await this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.insert()
			.into(AgentModelDismissal)
			.values({ ...input, createdAt: now, updatedAt: now })
			.orUpdate(['comparisonId', 'userId', 'updatedAt'], ['agentId', 'baselineKey', 'modelKey'])
			.execute();
	}

	async remove(
		agentId: string,
		baselineKey: string,
		modelKey: string,
		ctx: OperationContext = {},
	): Promise<void> {
		await this.table
			.managerFor(ctx)
			.delete(AgentModelDismissal, { agentId, baselineKey, modelKey });
	}

	async listByAgent(agentId: string, ctx: OperationContext = {}): Promise<DismissalRow[]> {
		return await this.table.managerFor(ctx).find(AgentModelDismissal, {
			where: { agentId },
			order: { createdAt: 'ASC', baselineKey: 'ASC', modelKey: 'ASC' },
		});
	}
}
