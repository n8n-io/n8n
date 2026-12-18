import { Service } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';
import { DataSource, In, Repository } from '@n8n/typeorm';

import { AnnotationTagEntity } from '../entities';
import type { OperationContext } from '../services/transaction';
import { entityManagerOf } from '../services/typeorm-transaction';

@Service()
export class AnnotationTagRepository extends Repository<AnnotationTagEntity> {
	constructor(dataSource: DataSource) {
		super(AnnotationTagEntity, dataSource.manager);
	}

	/** The tags with the given ids. A missing id has no tag in the result. */
	async findManyById(ids: string[]): Promise<AnnotationTagEntity[]> {
		if (ids.length === 0) return [];
		return await this.findBy({ id: In(ids) });
	}

	/** Locks tags until the annotation write or tag deletion finishes. */
	async findManyByIdForUpdate(
		ids: string[],
		ctx: OperationContext,
	): Promise<AnnotationTagEntity[]> {
		if (!ctx.trx) throw new UnexpectedError('Tag locks require a transaction');
		if (ids.length === 0) return [];
		const manager = entityManagerOf(ctx.trx);
		const query = manager
			.createQueryBuilder(AnnotationTagEntity, 'tag')
			.where('tag.id IN (:...ids)', { ids })
			.orderBy('tag.id', 'ASC');
		// SQLite transactions hold the only write connection.
		if (manager.connection.options.type === 'postgres') query.setLock('pessimistic_write');
		return await query.getMany();
	}

	/** Deletes a tag after its data-plane metadata has been removed. */
	async deleteAfterMetadataCleanup(id: string, ctx: OperationContext): Promise<void> {
		if (!ctx.trx) throw new UnexpectedError('Tag deletion requires a transaction');
		await entityManagerOf(ctx.trx).delete(AnnotationTagEntity, { id });
	}
}
