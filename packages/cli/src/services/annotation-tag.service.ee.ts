import { Logger } from '@n8n/backend-common';
import type { AnnotationTagEntity } from '@n8n/db';
import { AnnotationTagRepository, TransactionRunner } from '@n8n/db';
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
		private readonly transactions: TransactionRunner,
		private readonly logger: Logger,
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
		// Keep the tag if cleanup fails, so a retry can finish the deletion.
		await this.engineV2Annotations.removeTag(id);
		await this.transactions.run({}, async (ctx) => {
			await this.tagRepository.findManyByIdForUpdate([id], ctx);
			await this.tagRepository.deleteAfterMetadataCleanup(id, ctx);
		});
		// Catch writes that finished between the first cleanup and the tag deletion.
		// A later annotation write checks for deleted tags after its request finishes.
		await this.engineV2Annotations.removeTag(id);
	}

	async getAll<T extends { withUsageCount: boolean }>(options?: T): Promise<GetAllResult<T>> {
		if (options?.withUsageCount) {
			const [allTags, v2UsageCounts] = await Promise.all([
				this.tagRepository.find({
					select: ['id', 'name', 'createdAt', 'updatedAt'],
					relations: ['annotationMappings'],
				}),
				this.engineV2Annotations.countTagUsage().catch((error: unknown) => {
					this.logger.warn('Could not read engine v2 annotation tag usage counts', { error });
					return new Map<string, number>();
				}),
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
