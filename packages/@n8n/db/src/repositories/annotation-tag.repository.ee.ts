import { Service } from '@n8n/di';
import { DataSource, In, Repository } from '@n8n/typeorm';

import { AnnotationTagEntity } from '../entities';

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
}
