import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { AgentTaskSnapshot } from '../entities/agent-task-snapshot.entity';

type AgentTaskSnapshotData = Pick<
	AgentTaskSnapshot,
	'versionId' | 'taskId' | 'enabled' | 'name' | 'objective' | 'cronExpression' | 'timezone'
>;

class AgentTaskSnapshotTable extends BaseRepository<AgentTaskSnapshot> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(AgentTaskSnapshot, dataSource.manager, transactionRunner);
	}
}

@Service()
export class AgentTaskSnapshotRepository {
	private readonly table: AgentTaskSnapshotTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new AgentTaskSnapshotTable(dataSource, transactionRunner);
	}

	async saveForVersion(snapshots: AgentTaskSnapshotData[], ctx: OperationContext): Promise<void> {
		if (snapshots.length === 0) return;
		await this.table.managerFor(ctx).insert(AgentTaskSnapshot, snapshots);
	}

	async findByVersionId(versionId: string, ctx: OperationContext): Promise<AgentTaskSnapshot[]> {
		return await this.table.managerFor(ctx).find(AgentTaskSnapshot, {
			where: { versionId },
			order: { createdAt: 'ASC' },
		});
	}

	async findEnabledByVersionId(
		versionId: string,
		ctx: OperationContext,
	): Promise<AgentTaskSnapshot[]> {
		return await this.table.managerFor(ctx).find(AgentTaskSnapshot, {
			where: { versionId, enabled: true },
			order: { createdAt: 'ASC' },
		});
	}

	async findByVersionAndTaskId(
		versionId: string,
		taskId: string,
		ctx: OperationContext,
	): Promise<AgentTaskSnapshot | null> {
		return await this.table
			.managerFor(ctx)
			.findOne(AgentTaskSnapshot, { where: { versionId, taskId } });
	}
}
