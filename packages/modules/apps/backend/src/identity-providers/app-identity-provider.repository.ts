import {
	BaseRepository,
	isForeignKeyConstraintError,
	isUniqueConstraintError,
	TransactionRunner,
	type OperationContext,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { ConflictError } from '@n8n/errors';
import { DataSource } from '@n8n/typeorm';
import { v7 as uuidv7 } from 'uuid';

import { AppIdentityProvider } from './app-identity-provider.entity';
import { App } from '../app.entity';

class AppIdentityProviderTable extends BaseRepository<AppIdentityProvider> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(AppIdentityProvider, dataSource.manager, transactionRunner);
	}
}

export type AppIdentityProviderFields = Pick<AppIdentityProvider, 'name' | 'type' | 'config'>;

export type AppUsingProvider = Pick<App, 'id' | 'name' | 'projectId'>;

const nameTaken = 'A sign-in provider with this name already exists. Choose another name.';

@Service()
export class AppIdentityProviderRepository {
	private readonly table: AppIdentityProviderTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new AppIdentityProviderTable(dataSource, transactionRunner);
	}

	async list(ctx: OperationContext = {}): Promise<AppIdentityProvider[]> {
		return await this.table.managerFor(ctx).find(AppIdentityProvider, { order: { name: 'ASC' } });
	}

	/** All providers by name, each with the number of apps that use it. */
	async listWithUsage(
		ctx: OperationContext = {},
	): Promise<Array<{ provider: AppIdentityProvider; usedByAppCount: number }>> {
		const providers = await this.list(ctx);
		const counts = await this.table
			.managerFor(ctx)
			.createQueryBuilder(App, 'app')
			.select('app.identityProviderId', 'id')
			.addSelect('COUNT(*)', 'count')
			.where('app.identityProviderId IS NOT NULL')
			.groupBy('app.identityProviderId')
			.getRawMany<{ id: string; count: string | number }>();
		const countById = new Map(counts.map(({ id, count }) => [id, Number(count)]));
		return providers.map((provider) => ({
			provider,
			usedByAppCount: countById.get(provider.id) ?? 0,
		}));
	}

	async findById(id: string, ctx: OperationContext = {}) {
		return await this.table.managerFor(ctx).findOneBy(AppIdentityProvider, { id });
	}

	async findAppsUsing(id: string, ctx: OperationContext = {}): Promise<AppUsingProvider[]> {
		return await this.table.managerFor(ctx).find(App, {
			select: { id: true, name: true, projectId: true },
			where: { identityProviderId: id },
			order: { name: 'ASC' },
		});
	}

	async create(
		fields: AppIdentityProviderFields,
		ctx: OperationContext = {},
	): Promise<AppIdentityProvider> {
		const manager = this.table.managerFor(ctx);
		const provider = manager.create(AppIdentityProvider, { ...fields, id: uuidv7() });
		try {
			await manager.insert(AppIdentityProvider, provider);
		} catch (error) {
			if (isUniqueConstraintError(error)) throw new ConflictError(nameTaken);
			throw error;
		}
		return provider;
	}

	/** Returns `null` when the provider does not exist. */
	async update(
		id: string,
		changes: Partial<AppIdentityProviderFields>,
		ctx: OperationContext = {},
	): Promise<AppIdentityProvider | null> {
		const manager = this.table.managerFor(ctx);
		try {
			const result = await manager.update(AppIdentityProvider, { id }, changes);
			if (!result.affected) return null;
		} catch (error) {
			if (isUniqueConstraintError(error)) throw new ConflictError(nameTaken);
			throw error;
		}
		return await manager.findOneBy(AppIdentityProvider, { id });
	}

	/** Returns `false` when the provider does not exist. The database refuses a provider in use. */
	async delete(id: string, ctx: OperationContext = {}): Promise<boolean> {
		try {
			const result = await this.table.managerFor(ctx).delete(AppIdentityProvider, { id });
			return result.affected === 1;
		} catch (error) {
			if (isForeignKeyConstraintError(error)) {
				throw new ConflictError('Apps use this sign-in provider. Change their sign-in first.');
			}
			throw error;
		}
	}
}
