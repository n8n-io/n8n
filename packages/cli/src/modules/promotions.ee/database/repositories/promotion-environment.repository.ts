import type { PromotionDirection, PromotionEnvironmentScope } from '@n8n/api-types';
import {
	BaseRepository,
	isUniqueConstraintError,
	type OperationContext,
	TransactionRunner,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { isRecord } from '@n8n/utils/is-record';
import { DataSource, In, type FindOptionsWhere } from '@n8n/typeorm';

import { PromotionEnvironment } from '../entities/promotion-environment.entity';
import { PromotionConflictError } from '../promotion-conflict.error';

type NewPromotionEnvironment = Pick<
	PromotionEnvironment,
	'name' | 'scope' | 'providerId' | 'remote' | 'direction' | 'settings'
>;

export type PromotionEnvironmentFilter = {
	scope?: PromotionEnvironmentScope;
	direction?: PromotionDirection;
	providerId?: string;
};

@Service()
export class PromotionEnvironmentRepository extends BaseRepository<PromotionEnvironment> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(PromotionEnvironment, dataSource.manager, transactionRunner);
	}

	/**
	 * Loads the provider alongside the environment in one query, so an edit that
	 * lands between two reads cannot pair old credentials with a new remote.
	 */
	async findByIdWithProvider(id: string): Promise<PromotionEnvironment | null> {
		return await this.findOne({
			where: { id },
			relations: { provider: true },
		});
	}

	async findInstanceEnvironment(
		direction: PromotionDirection,
	): Promise<PromotionEnvironment | null> {
		return await this.findOne({
			where: { scope: 'instance', direction },
			relations: { provider: true },
		});
	}

	/**
	 * Only one instance environment may exist for each direction, so a second one
	 * loses to the partial unique index rather than to a count check.
	 */
	async insertEnvironment(
		environment: NewPromotionEnvironment,
		ctx: OperationContext = {},
	): Promise<PromotionEnvironment> {
		const manager = this.managerFor(ctx);
		try {
			return await manager.save(manager.create(PromotionEnvironment, environment));
		} catch (error) {
			if (isUniqueConstraintError(error)) {
				throw new PromotionConflictError(
					`The instance already has a ${environment.direction} promotion environment`,
				);
			}
			throw error;
		}
	}

	/** A remote must use the provider it was resolved against. */
	async updateEnvironment(
		id: string,
		expectedProviderId: string,
		changes: Partial<Pick<PromotionEnvironment, 'name' | 'providerId' | 'remote' | 'settings'>>,
		ctx: OperationContext,
	): Promise<boolean> {
		const result = await this.managerFor(ctx).update(
			PromotionEnvironment,
			{ id, providerId: expectedProviderId },
			changes,
		);
		return result.affected === 1;
	}

	/**
	 * Locks the environment row on Postgres until the transaction ends, so a link insert waits in
	 * its foreign key check and then fails.
	 */
	async lockEnvironmentForDelete(id: string, ctx: OperationContext): Promise<void> {
		const manager = this.managerFor(ctx);
		await manager.findOne(PromotionEnvironment, {
			select: { id: true },
			where: { id },
			// Stryker disable next-line ConditionalExpression,EqualityOperator,StringLiteral,ObjectLiteral: SQLite cannot lock rows, and the default test run uses SQLite
			lock:
				manager.connection.options.type === 'postgres' ? { mode: 'pessimistic_write' } : undefined,
		});
	}

	/** Cascades to this environment's project links only. */
	/** Returns false when no row was deleted, for example after a concurrent delete. */
	async deleteEnvironment(id: string, ctx: OperationContext): Promise<boolean> {
		const result = await this.managerFor(ctx).delete(PromotionEnvironment, { id });
		return (result.affected ?? 0) > 0;
	}

	async hasProjectEnvironments(ctx: OperationContext = {}): Promise<boolean> {
		return await this.managerFor(ctx).existsBy(PromotionEnvironment, { scope: 'projects' });
	}

	async countByProviderId(providerId: string): Promise<number> {
		return await this.count({ where: { providerId } });
	}

	async findExistingIds(ids: string[]): Promise<Set<string>> {
		if (ids.length === 0) return new Set();
		const rows = await this.find({ select: { id: true }, where: { id: In(ids) } });
		return new Set(rows.map((row) => row.id));
	}

	async findIdsWithRepositoryPathByProvider(providerId: string): Promise<string[]> {
		// The object form of `select` does not accept a JSON column, so use the list form.
		const rows = await this.find({ select: ['id', 'remote'], where: { providerId } });
		return rows
			.filter((row) => isRecord(row.remote) && 'repositoryPath' in row.remote)
			.map((row) => row.id);
	}

	async listEnvironments(options: {
		offset: number;
		limit: number;
		filter: PromotionEnvironmentFilter;
	}) {
		const where: FindOptionsWhere<PromotionEnvironment> = {};
		if (options.filter.scope) where.scope = options.filter.scope;
		if (options.filter.direction) where.direction = options.filter.direction;
		if (options.filter.providerId) where.providerId = options.filter.providerId;

		// TypeORM omits the LIMIT clause when `take` is falsy, so `take: 0` would
		// return every row instead of none. Short-circuit to honor the limit.
		if (options.limit <= 0) return { count: await this.count({ where }), data: [] };

		const [data, count] = await this.findAndCount({
			where,
			relations: { provider: true },
			order: { id: 'ASC' },
			skip: options.offset,
			take: options.limit,
		});
		return { count, data };
	}
}
