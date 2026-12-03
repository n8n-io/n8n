import type { AnnotationTagEntity, AnnotationTagRepository } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { AnnotationTagService } from '../annotation-tag.service.ee';

describe('AnnotationTagService', () => {
	const tagRepository = mock<AnnotationTagRepository>();
	const service = new AnnotationTagService(tagRepository);

	beforeEach(() => {
		vi.resetAllMocks();
	});

	it('sums usageCount across v1 and v2 annotation tag mappings', async () => {
		const now = new Date('2026-01-01T00:00:00.000Z');
		tagRepository.find.mockResolvedValue([
			{
				id: 'tag-1',
				name: 'shared',
				createdAt: now,
				updatedAt: now,
				annotationMappings: [{}, {}],
				annotationMappingsV2: [{}],
			} as unknown as AnnotationTagEntity,
			{
				id: 'tag-2',
				name: 'v2-only',
				createdAt: now,
				updatedAt: now,
				annotationMappings: [],
				annotationMappingsV2: [{}, {}],
			} as unknown as AnnotationTagEntity,
		]);

		const tags = await service.getAll({ withUsageCount: true });

		expect(tagRepository.find).toHaveBeenCalledWith({
			select: ['id', 'name', 'createdAt', 'updatedAt'],
			relations: ['annotationMappings', 'annotationMappingsV2'],
		});
		expect(tags).toEqual([
			{ id: 'tag-1', name: 'shared', createdAt: now, updatedAt: now, usageCount: 3 },
			{ id: 'tag-2', name: 'v2-only', createdAt: now, updatedAt: now, usageCount: 2 },
		]);
	});
});
