import type { AnnotationTagEntity } from '@n8n/db';
import { AnnotationTagRepository } from '@n8n/db';
import { Service } from '@n8n/di';

import { EngineV2AnnotationService } from '@/executions/engine-v2-annotation.service';
import { validateEntity } from '@/generic-helpers';

type IAnnotationTagDb = Pick<AnnotationTagEntity, 'id' | 'name' | 'createdAt' | 'updatedAt'>;

type IAnnotationTagWithCountDb = IAnnotationTagDb & { usageCount: number };

type GetAllResult<T> = T extends { withUsageCount: true }
	? IAnnotationTagWithCountDb[]
	: IAnnotationTagDb[];

@Service()
export class AnnotationTagService {
	constructor(
		private tagRepository: AnnotationTagRepository,
		private engineV2Annotations: EngineV2AnnotationService,
	) {}

	toEntity(attrs: { name: string; id?: string }) {
		attrs.name = attrs.name.trim();

		return this.tagRepository.create(attrs);
	}

	async save(tag: AnnotationTagEntity) {
		await validateEntity(tag);

		return await this.tagRepository.save(tag, { transaction: false });
	}

	async delete(id: string) {
		const result = await this.tagRepository.delete(id);
		// The engine v2 data plane has no foreign key to the tag. Remove its uses
		// there too, so that executions with no other annotation can be pruned.
		await this.engineV2Annotations.removeTag(id);
		return result;
	}

	async getAll<T extends { withUsageCount: boolean }>(options?: T): Promise<GetAllResult<T>> {
		if (options?.withUsageCount) {
			const [allTags, v2UsageCounts] = await Promise.all([
				this.tagRepository.find({
					select: ['id', 'name', 'createdAt', 'updatedAt'],
					relations: ['annotationMappings'],
				}),
				this.engineV2Annotations.countTagUsage(),
			]);

			return allTags.map(({ annotationMappings, ...rest }) => {
				return {
					...rest,
					usageCount: annotationMappings.length + (v2UsageCounts.get(rest.id) ?? 0),
				};
			});
		}

		const allTags = (await this.tagRepository.find({
			select: ['id', 'name', 'createdAt', 'updatedAt'],
		})) as IAnnotationTagDb[];

		return allTags as GetAllResult<T>;
	}
}
