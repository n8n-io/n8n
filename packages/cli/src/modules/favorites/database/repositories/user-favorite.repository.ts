import type { FavoriteResourceType } from '@n8n/api-types';
import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In } from '@n8n/typeorm';

import { UserFavorite } from '../entities/user-favorite.entity';

class UserFavoriteTable extends BaseRepository<UserFavorite> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(UserFavorite, dataSource.manager, transactionRunner);
	}
}

@Service()
export class UserFavoriteRepository {
	private readonly table: UserFavoriteTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new UserFavoriteTable(dataSource, transactionRunner);
	}

	async findByUser(userId: string, ctx: OperationContext): Promise<UserFavorite[]> {
		return await this.table.managerFor(ctx).find(UserFavorite, {
			where: { userId },
			order: { id: 'DESC' },
		});
	}

	async findByUserAndResource(
		userId: string,
		resourceId: string,
		resourceType: FavoriteResourceType,
		ctx: OperationContext,
	): Promise<UserFavorite | null> {
		return await this.table.managerFor(ctx).findOne(UserFavorite, {
			where: { userId, resourceId, resourceType },
		});
	}

	async countByUser(userId: string, ctx: OperationContext): Promise<number> {
		return await this.table.managerFor(ctx).count(UserFavorite, {
			where: { userId },
		});
	}

	async createFavorite(
		userId: string,
		resourceId: string,
		resourceType: FavoriteResourceType,
		ctx: OperationContext,
	): Promise<UserFavorite> {
		const manager = this.table.managerFor(ctx);
		const favorite = manager.create(UserFavorite, { userId, resourceId, resourceType });
		return await manager.save(UserFavorite, favorite);
	}

	async removeFavorite(favorite: UserFavorite, ctx: OperationContext): Promise<void> {
		await this.table.managerFor(ctx).remove(UserFavorite, favorite);
	}

	async deleteByResourceId(
		resourceId: string,
		resourceType: FavoriteResourceType,
		ctx: OperationContext,
	): Promise<void> {
		await this.table.managerFor(ctx).delete(UserFavorite, { resourceId, resourceType });
	}

	async deleteByResourceIds(
		resourceIds: string[],
		resourceType: FavoriteResourceType,
		ctx: OperationContext,
	): Promise<void> {
		if (resourceIds.length === 0) return;
		await this.table
			.managerFor(ctx)
			.delete(UserFavorite, { resourceId: In(resourceIds), resourceType });
	}
}
