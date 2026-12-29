import { BaseRepository, type OperationContext, TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import type { PackageDirectoryLoader } from 'n8n-core';

import { InstalledNodesRepository } from './installed-nodes.repository';
import { InstalledPackages } from './installed-packages.entity';

class InstalledPackagesTable extends BaseRepository<InstalledPackages> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(InstalledPackages, dataSource.manager, transactionRunner);
	}
}

@Service()
export class InstalledPackagesRepository {
	private readonly table: InstalledPackagesTable;

	constructor(
		dataSource: DataSource,
		private readonly transactionRunner: TransactionRunner,
		private readonly installedNodesRepository: InstalledNodesRepository,
	) {
		this.table = new InstalledPackagesTable(dataSource, transactionRunner);
	}

	async findByPackageNameWithNodes(
		packageName: string,
		ctx: OperationContext,
	): Promise<InstalledPackages | null> {
		return await this.table.managerFor(ctx).findOne(InstalledPackages, {
			where: { packageName },
			relations: ['installedNodes'],
		});
	}

	async findAllWithNodes(ctx: OperationContext): Promise<InstalledPackages[]> {
		return await this.table.managerFor(ctx).find(InstalledPackages, {
			relations: ['installedNodes'],
		});
	}

	async removePackage(
		installedPackage: InstalledPackages,
		ctx: OperationContext,
	): Promise<InstalledPackages> {
		return await this.table.managerFor(ctx).remove(InstalledPackages, installedPackage);
	}

	async saveInstalledPackageWithNodes(
		packageLoader: PackageDirectoryLoader,
		ctx: OperationContext,
	): Promise<InstalledPackages> {
		return await this.persistPackageWithNodes(packageLoader, ctx);
	}

	async replaceInstalledPackageWithNodes(
		previousInstalledPackage: InstalledPackages,
		packageLoader: PackageDirectoryLoader,
		ctx: OperationContext,
	): Promise<InstalledPackages> {
		return await this.persistPackageWithNodes(packageLoader, ctx, previousInstalledPackage);
	}

	private async persistPackageWithNodes(
		packageLoader: PackageDirectoryLoader,
		ctx: OperationContext,
		previousInstalledPackage?: InstalledPackages,
	): Promise<InstalledPackages> {
		const { packageJson, nodeTypes, loadedNodes } = packageLoader;
		const { name: packageName, version: installedVersion, author } = packageJson;

		return await this.transactionRunner.run(ctx, async (txCtx) => {
			const manager = this.table.managerFor(txCtx);

			if (previousInstalledPackage) {
				await manager.remove(InstalledPackages, previousInstalledPackage);
			}

			const installedPackage = await manager.save(
				InstalledPackages,
				manager.create(InstalledPackages, {
					packageName,
					installedVersion,
					authorName: author?.name,
					authorEmail: author?.email,
				}),
			);

			installedPackage.installedNodes = [];

			for (const loadedNode of loadedNodes) {
				const installedNode = await this.installedNodesRepository.saveForPackage(
					{
						name: nodeTypes[loadedNode.name].type.description.displayName,
						type: `${packageName}.${loadedNode.name}`,
						latestVersion: loadedNode.version,
						packageName,
					},
					txCtx,
				);

				installedPackage.installedNodes.push(installedNode);
			}

			return installedPackage;
		});
	}
}
