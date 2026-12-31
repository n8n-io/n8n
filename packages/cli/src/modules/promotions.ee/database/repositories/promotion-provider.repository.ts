import {
	BaseRepository,
	isForeignKeyConstraintError,
	type OperationContext,
	TransactionRunner,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { PromotionProvider } from '../entities/promotion-provider.entity';
import { PromotionConflictError } from '../promotion-conflict.error';

type NewPromotionProvider = Pick<
	PromotionProvider,
	'name' | 'type' | 'authType' | 'config' | 'auth'
>;

// File-private. Never exported, never registered with DI.
class PromotionProviderTable extends BaseRepository<PromotionProvider> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(PromotionProvider, dataSource.manager, transactionRunner);
	}
}

@Service()
export class PromotionProviderRepository {
	private readonly table: PromotionProviderTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new PromotionProviderTable(dataSource, transactionRunner);
	}

	async findById(id: string, ctx: OperationContext): Promise<PromotionProvider | null> {
		return await this.table.managerFor(ctx).findOne(PromotionProvider, { where: { id } });
	}

	/** Makes other requests that assign this provider wait until the transaction ends. */
	async lockProvider(id: string, ctx: OperationContext): Promise<void> {
		const manager = this.table.managerFor(ctx);
		await manager.findOne(PromotionProvider, {
			select: { id: true },
			where: { id },
			lock:
				manager.connection.options.type === 'postgres' ? { mode: 'pessimistic_write' } : undefined,
		});
	}

	async insertProvider(
		provider: NewPromotionProvider,
		ctx: OperationContext,
	): Promise<PromotionProvider> {
		const manager = this.table.managerFor(ctx);
		return await manager.save(PromotionProvider, manager.create(PromotionProvider, provider));
	}

	/** Replaces name and credentials. Type and auth type are immutable. */
	async updateProvider(
		id: string,
		changes: Partial<Pick<PromotionProvider, 'name' | 'config' | 'auth'>>,
		ctx: OperationContext,
	): Promise<void> {
		await this.table.managerFor(ctx).update(PromotionProvider, { id }, changes);
	}

	async updateProviderIfUnchanged(
		id: string,
		expected: Pick<PromotionProvider, 'config' | 'auth'>,
		changes: Partial<Pick<PromotionProvider, 'name' | 'config' | 'auth'>>,
		ctx: OperationContext,
	): Promise<boolean> {
		const manager = this.table.managerFor(ctx);
		// PostgreSQL json needs jsonb equality. SQLite stores serialized JSON text.
		const configUnchanged =
			manager.connection.options.type === 'postgres'
				? 'CAST("config" AS jsonb) = CAST(:expectedConfig AS jsonb)'
				: '"config" = :expectedConfig';
		const result = await manager
			.createQueryBuilder()
			.update(PromotionProvider)
			.set(changes)
			.where('"id" = :id', { id })
			.andWhere('"auth" = :expectedAuth', { expectedAuth: expected.auth })
			.andWhere(configUnchanged, { expectedConfig: JSON.stringify(expected.config) })
			.execute();
		return result.affected === 1;
	}

	/**
	 * The foreign key from `promotion_environment` is the final guard, so an
	 * environment created after the caller's check still cannot lose its provider.
	 */
	/** Returns false when no row was deleted, for example after a concurrent delete. */
	async deleteProvider(id: string, ctx: OperationContext): Promise<boolean> {
		try {
			const result = await this.table.managerFor(ctx).delete(PromotionProvider, { id });
			return (result.affected ?? 0) > 0;
		} catch (error) {
			if (isForeignKeyConstraintError(error)) {
				throw new PromotionConflictError('This provider is used by a promotion environment');
			}
			throw error;
		}
	}

	async listProviders(options: { offset: number; limit: number }, ctx: OperationContext) {
		const manager = this.table.managerFor(ctx);
		// TypeORM omits the LIMIT clause when `take` is falsy, so `take: 0` would
		// return every row instead of none. Short-circuit to honor the limit.
		if (options.limit <= 0) return { count: await manager.count(PromotionProvider), data: [] };

		const [data, count] = await manager.findAndCount(PromotionProvider, {
			order: { id: 'ASC' },
			skip: options.offset,
			take: options.limit,
		});
		return { count, data };
	}
}
