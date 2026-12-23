import { BaseRepository, type OperationContext, TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In } from '@n8n/typeorm';

import { InstanceAiResource } from '../entities/instance-ai-resource.entity';

class InstanceAiResourceTable extends BaseRepository<InstanceAiResource> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(InstanceAiResource, dataSource.manager, transactionRunner);
	}
}

@Service()
export class InstanceAiResourceRepository {
	private readonly table: InstanceAiResourceTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new InstanceAiResourceTable(dataSource, transactionRunner);
	}

	async findById(id: string, ctx: OperationContext): Promise<InstanceAiResource | null> {
		return await this.table.managerFor(ctx).findOneBy(InstanceAiResource, { id });
	}

	async saveExistingWorkingMemory(
		resource: InstanceAiResource,
		content: string,
		ctx: OperationContext,
	): Promise<InstanceAiResource> {
		resource.workingMemory = content;
		return await this.table.managerFor(ctx).save(InstanceAiResource, resource);
	}

	async createWithWorkingMemory(
		id: string,
		content: string,
		scope: 'resource' | 'thread',
		ctx: OperationContext,
	): Promise<InstanceAiResource> {
		const manager = this.table.managerFor(ctx);
		const resource = manager.create(InstanceAiResource, {
			id,
			workingMemory: content,
			metadata: { scope },
		});
		return await manager.save(InstanceAiResource, resource);
	}

	async deleteByIds(ids: string[], ctx: OperationContext): Promise<void> {
		await this.table.managerFor(ctx).delete(InstanceAiResource, { id: In(ids) });
	}
}
