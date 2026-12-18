import { testDb } from '@n8n/backend-test-utils';
import { AnnotationTagRepository, TransactionRunner } from '@n8n/db';
import { Container } from '@n8n/di';
import type { ExecutionMetadataEntry } from '@n8n/engine';
import { NotFoundError } from '@n8n/errors';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { sleep } from '@n8n/utils/sleep';
import { mock } from 'vitest-mock-extended';

import { EngineV2AnnotationService } from '@/executions/engine-v2-annotation.service';
import type { ExecutionIdV2 } from '@/executions/execution-id';
import { AnnotationTagService } from '@/services/annotation-tag.service.ee';
import type { EngineDataPlaneProxyService } from '@/services/engine-data-plane-proxy.service';

describe('engine v2 annotation tag changes', () => {
	const id = '01a038ae-c4a8-7799-8a3e-e3c2ca055cfa' as ExecutionIdV2;
	const dataPlane = mock<EngineDataPlaneProxyService>();
	let repository: AnnotationTagRepository;
	let annotations: EngineV2AnnotationService;
	let tags: AnnotationTagService;
	let metadata: ExecutionMetadataEntry[];

	beforeAll(async () => {
		await testDb.init();
		repository = Container.get(AnnotationTagRepository);
		const transactions = Container.get(TransactionRunner);
		annotations = new EngineV2AnnotationService(dataPlane, repository, transactions);
		tags = new AnnotationTagService(repository, annotations, transactions);
	});

	beforeEach(() => {
		vi.resetAllMocks();
		metadata = [];
		dataPlane.deleteHostMetadataValue.mockImplementation(async (_, value) => {
			const count = metadata.filter((entry) => entry.value === value).length;
			metadata = metadata.filter((entry) => entry.value !== value);
			return count;
		});
	});

	afterEach(async () => {
		await testDb.truncate(['AnnotationTagEntity']);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	it('keeps a tag after cleanup fails and completes a retry', async () => {
		const tag = await repository.save(repository.create({ name: 'retry' }));
		metadata = [{ executionId: id, key: 'tag', value: tag.id }];
		dataPlane.deleteHostMetadataValue.mockRejectedValueOnce(new Error('Cleanup unavailable'));

		await expect(tags.delete(tag.id)).rejects.toThrow('Cleanup unavailable');
		expect(await repository.findManyById([tag.id])).toEqual([tag]);
		expect(metadata).toEqual([{ executionId: id, key: 'tag', value: tag.id }]);

		await tags.delete(tag.id);

		expect(await repository.findManyById([tag.id])).toEqual([]);
		expect(metadata).toEqual([]);
	});

	it('finishes an annotation write before deleting its tag', async () => {
		const tag = await repository.save(repository.create({ name: 'concurrent' }));
		const writing = createDeferredPromise();
		const release = createDeferredPromise();
		dataPlane.replaceHostMetadata.mockImplementation(async () => {
			writing.resolve();
			await release.promise;
			metadata = [{ executionId: id, key: 'tag', value: tag.id }];
			return metadata;
		});

		const update = annotations.update(id, { tags: [tag.id] });
		await writing.promise;
		const deletion = tags.delete(tag.id);
		try {
			// Give the competing transaction time to reach the locked tag.
			await sleep(100);
			expect(dataPlane.deleteHostMetadataValue).not.toHaveBeenCalled();
		} finally {
			release.resolve();
			await Promise.all([update, deletion]);
		}

		expect(await repository.findManyById([tag.id])).toEqual([]);
		expect(metadata).toEqual([]);
	});

	it('rejects an annotation write after the tag deletion completes', async () => {
		const tag = await repository.save(repository.create({ name: 'deleted' }));
		await tags.delete(tag.id);

		await expect(annotations.update(id, { tags: [tag.id] })).rejects.toThrow(NotFoundError);
		expect(metadata).toEqual([]);
		expect(dataPlane.replaceHostMetadata).not.toHaveBeenCalled();
	});
});
