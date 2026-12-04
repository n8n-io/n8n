import { BaseRepository, type OperationContext, TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, EntityManager, In } from '@n8n/typeorm';

import { DynamicCredentialUserEntry } from '../entities/dynamic-credential-user-entry';

class DynamicCredentialUserEntryTable extends BaseRepository<DynamicCredentialUserEntry> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(DynamicCredentialUserEntry, dataSource.manager, transactionRunner);
	}
}

@Service()
export class DynamicCredentialUserEntryRepository {
	private readonly table: DynamicCredentialUserEntryTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new DynamicCredentialUserEntryTable(dataSource, transactionRunner);
	}

	private resolveManager(context?: EntityManager | OperationContext): EntityManager {
		return context instanceof EntityManager ? context : this.table.managerFor(context ?? {});
	}

	async findByKey(
		credentialId: string,
		userId: string,
		resolverId: string,
		ctx: OperationContext = {},
	): Promise<DynamicCredentialUserEntry | null> {
		return await this.table.managerFor(ctx).findOne(DynamicCredentialUserEntry, {
			where: { credentialId, userId, resolverId },
		});
	}

	async saveEntry(
		entry: DynamicCredentialUserEntry,
		ctx: OperationContext = {},
	): Promise<DynamicCredentialUserEntry> {
		return await this.table.managerFor(ctx).save(DynamicCredentialUserEntry, entry);
	}

	async findUserConnections(
		userId: string,
		resolverId: string,
		credentialIds: string[],
		ctx: OperationContext = {},
	): Promise<Array<Pick<DynamicCredentialUserEntry, 'credentialId' | 'data'>>> {
		if (credentialIds.length === 0) return [];

		return await this.table.managerFor(ctx).find(DynamicCredentialUserEntry, {
			select: ['credentialId', 'data'],
			where: {
				userId,
				resolverId,
				credentialId: In(credentialIds),
			},
		});
	}

	async findPairsByUserIds(
		userIds: string[],
		credentialId?: string,
		context?: EntityManager | OperationContext,
	): Promise<Array<{ credentialId: string; userId: string }>> {
		if (userIds.length === 0) return [];

		const rows = await this.resolveManager(context).find(DynamicCredentialUserEntry, {
			select: ['credentialId', 'userId'],
			where: {
				userId: In(userIds),
				...(credentialId ? { credentialId } : {}),
			},
		});

		return rows.map((row) => ({ credentialId: row.credentialId, userId: row.userId }));
	}

	async countByCredentialId(credentialId: string, ctx: OperationContext = {}): Promise<number> {
		return await this.table.managerFor(ctx).countBy(DynamicCredentialUserEntry, { credentialId });
	}

	async countByCredentialAndUser(
		credentialId: string,
		userId: string,
		ctx: OperationContext = {},
	): Promise<number> {
		return await this.table
			.managerFor(ctx)
			.countBy(DynamicCredentialUserEntry, { credentialId, userId });
	}

	async deleteByKey(
		credentialId: string,
		userId: string,
		resolverId: string,
		ctx: OperationContext = {},
	): Promise<number> {
		const result = await this.table
			.managerFor(ctx)
			.delete(DynamicCredentialUserEntry, { credentialId, userId, resolverId });

		return result.affected ?? 0;
	}

	async deleteByResolverId(resolverId: string, ctx: OperationContext = {}): Promise<void> {
		await this.table.managerFor(ctx).delete(DynamicCredentialUserEntry, { resolverId });
	}

	async deleteByCredentialId(
		credentialId: string,
		context?: EntityManager | OperationContext,
	): Promise<void> {
		await this.resolveManager(context).delete(DynamicCredentialUserEntry, { credentialId });
	}

	async deleteByPairs(
		pairs: Array<{ credentialId: string; userId: string }>,
		context?: EntityManager | OperationContext,
	): Promise<void> {
		if (pairs.length === 0) return;

		const whereClauses = pairs.map((_, i) => `(credentialId = :cid${i} AND userId = :uid${i})`);
		const params = Object.fromEntries(
			pairs.flatMap(({ credentialId, userId }, i) => [
				[`cid${i}`, credentialId],
				[`uid${i}`, userId],
			]),
		);

		await this.resolveManager(context)
			.createQueryBuilder()
			.delete()
			.from(DynamicCredentialUserEntry)
			.where(whereClauses.join(' OR '), params)
			.execute();
	}
}
