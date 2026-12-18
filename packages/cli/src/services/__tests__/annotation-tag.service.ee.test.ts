import type { Logger } from '@n8n/backend-common';
import { AnnotationTagEntity, type AnnotationTagRepository, type TransactionRunner } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { EngineV2AnnotationService } from '@/executions/engine-v2-annotation.service';

import { AnnotationTagService } from '../annotation-tag.service.ee';

describe('AnnotationTagService', () => {
	const tagRepository = mock<AnnotationTagRepository>();
	const engineV2Annotations = mock<EngineV2AnnotationService>();
	const transactions = mock<TransactionRunner>();
	const service = new AnnotationTagService(
		tagRepository,
		engineV2Annotations,
		transactions,
		mock<Logger>(),
	);

	beforeEach(() => {
		vi.resetAllMocks();
		transactions.run.mockImplementation(async (ctx, callback) => await callback(ctx));
	});

	it('adds the engine v2 uses of each tag to its usage count', async () => {
		const now = new Date('2026-01-01T00:00:00.000Z');
		tagRepository.find.mockResolvedValue([
			{ id: 'tag-1', name: 'both', createdAt: now, updatedAt: now, annotationMappings: [{}, {}] },
			{ id: 'tag-2', name: 'v2-only', createdAt: now, updatedAt: now, annotationMappings: [] },
			{ id: 'tag-3', name: 'v1-only', createdAt: now, updatedAt: now, annotationMappings: [{}] },
		] as unknown as AnnotationTagEntity[]);
		engineV2Annotations.countTagUsage.mockResolvedValue(
			new Map([
				['tag-1', 1],
				['tag-2', 2],
			]),
		);

		const tags = await service.getAll({ withUsageCount: true });

		expect(tags).toEqual([
			{ id: 'tag-1', name: 'both', createdAt: now, updatedAt: now, usageCount: 3 },
			{ id: 'tag-2', name: 'v2-only', createdAt: now, updatedAt: now, usageCount: 2 },
			{ id: 'tag-3', name: 'v1-only', createdAt: now, updatedAt: now, usageCount: 1 },
		]);
	});

	it('removes a deleted tag from the engine v2 executions', async () => {
		engineV2Annotations.removeTag.mockImplementationOnce(async () => {
			expect(tagRepository.deleteAfterMetadataCleanup).not.toHaveBeenCalled();
		});

		await service.delete('tag-1');

		expect(tagRepository.deleteAfterMetadataCleanup).toHaveBeenCalledWith('tag-1', {});
		expect(engineV2Annotations.removeTag).toHaveBeenCalledWith('tag-1');
	});

	it('returns tags with v1 usage counts when the data plane is unavailable', async () => {
		const now = new Date('2026-01-01T00:00:00.000Z');
		tagRepository.find.mockResolvedValue([
			Object.assign(new AnnotationTagEntity(), {
				id: 'tag-1',
				name: 'shared',
				createdAt: now,
				updatedAt: now,
				annotationMappings: [mock()],
			}),
		]);
		engineV2Annotations.countTagUsage.mockRejectedValue(new Error('Data plane unavailable'));

		await expect(service.getAll({ withUsageCount: true })).resolves.toEqual([
			{ id: 'tag-1', name: 'shared', createdAt: now, updatedAt: now, usageCount: 1 },
		]);
	});

	it('keeps the tag available for retry when data-plane cleanup fails', async () => {
		engineV2Annotations.removeTag.mockRejectedValue(new Error('Data plane unavailable'));

		await expect(service.delete('tag-1')).rejects.toThrow('Data plane unavailable');

		expect(tagRepository.deleteAfterMetadataCleanup).not.toHaveBeenCalled();
	});
});
