import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { InstalledPackages } from '@/modules/community-packages/installed-packages.entity';

class PackagesTable extends BaseRepository<InstalledPackages> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(InstalledPackages, dataSource.manager, transactionRunner);
	}
}

@Service()
export class PackagesRepository {
	private readonly table: PackagesTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new PackagesTable(dataSource, transactionRunner);
	}

	async findAllWithInstalledNodes(ctx: OperationContext): Promise<InstalledPackages[]> {
		return await this.table.managerFor(ctx).find(InstalledPackages, {
			relations: ['installedNodes'],
		});
	}
}
