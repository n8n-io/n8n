import { BaseRepository, type OperationContext, TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { InstalledNodes } from './installed-nodes.entity';

export type NewInstalledNode = {
	name: string;
	type: string;
	latestVersion: number;
	packageName: string;
};

class InstalledNodesTable extends BaseRepository<InstalledNodes> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(InstalledNodes, dataSource.manager, transactionRunner);
	}
}

@Service()
export class InstalledNodesRepository {
	private readonly table: InstalledNodesTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new InstalledNodesTable(dataSource, transactionRunner);
	}

	async saveForPackage(node: NewInstalledNode, ctx: OperationContext): Promise<InstalledNodes> {
		const manager = this.table.managerFor(ctx);
		return await manager.save(
			InstalledNodes,
			manager.create(InstalledNodes, {
				name: node.name,
				type: node.type,
				latestVersion: node.latestVersion,
				package: { packageName: node.packageName },
			}),
		);
	}

	async deleteByType(type: string, ctx: OperationContext): Promise<void> {
		await this.table.managerFor(ctx).delete(InstalledNodes, { type });
	}
}
