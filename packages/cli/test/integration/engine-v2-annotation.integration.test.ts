import { Logger } from '@n8n/backend-common';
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
		annotations = new EngineV2AnnotationService(dataPlane, repository);
		tags = new AnnotationTagService(repository, annotations, transactions, mock<Logger>());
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

	it('deletes a tag while an annotation request is pending and removes the late write', async () => {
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
			expect(await Promise.race([deletion.then(() => true), sleep(1_000).then(() => false)])).toBe(
				true,
			);
			expect(await repository.findManyById([tag.id])).toEqual([]);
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

	it('does not hold a tag lock while data-plane cleanup is pending', async () => {
		const tag = await repository.save(repository.create({ name: 'unlocked' }));
		const cleaning = createDeferredPromise();
		const release = createDeferredPromise();
		dataPlane.deleteHostMetadataValue.mockImplementationOnce(async () => {
			cleaning.resolve();
			await release.promise;
			return 0;
		});

		const deletion = tags.delete(tag.id);
		await cleaning.promise;
		const concurrentRead = Container.get(TransactionRunner).run(
			{},
			async (ctx) => await repository.findManyByIdForUpdate([tag.id], ctx),
		);
		try {
			expect(await Promise.race([concurrentRead, sleep(1_000).then(() => [])])).toEqual([tag]);
		} finally {
			release.resolve();
			await Promise.all([deletion, concurrentRead]);
		}
		expect(await repository.findManyById([tag.id])).toEqual([]);
	});

	it('removes a tag written between the first cleanup and the control-plane deletion', async () => {
		const tag = await repository.save(repository.create({ name: 'between' }));
		dataPlane.replaceHostMetadata.mockImplementation(async () => {
			metadata = [{ executionId: id, key: 'tag', value: tag.id }];
			return metadata;
		});
		dataPlane.deleteHostMetadataValue.mockImplementationOnce(async () => {
			metadata = [];
			await annotations.update(id, { tags: [tag.id] });
			return 0;
		});

		await tags.delete(tag.id);

		expect(await repository.findManyById([tag.id])).toEqual([]);
		expect(metadata).toEqual([]);
	});
});
