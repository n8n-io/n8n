import type { AnnotationTagEntity, AnnotationTagRepository, TransactionRunner } from '@n8n/db';
import { BadRequestError, NotFoundError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { EngineDataPlaneProxyService } from '@/services/engine-data-plane-proxy.service';

import { EngineV2AnnotationService } from '../engine-v2-annotation.service';
import type { ExecutionIdV2 } from '../execution-id';

const ID = '01a038ae-c4a8-7799-8a3e-e3c2ca055cfa' as ExecutionIdV2;
const OTHER_ID = '01a038ae-c4a8-7799-8a3e-e3c2ca055cfb' as ExecutionIdV2;
const now = new Date('2026-01-01T00:00:00.000Z');
const tag = (id: string, name: string) =>
	({ id, name, createdAt: now, updatedAt: now }) as AnnotationTagEntity;

describe('EngineV2AnnotationService', () => {
	const dataPlane = mock<EngineDataPlaneProxyService>();
	const tagRepository = mock<AnnotationTagRepository>();
	const transactions = mock<TransactionRunner>();
	const service = new EngineV2AnnotationService(dataPlane, tagRepository, transactions);

	beforeEach(() => {
		vi.resetAllMocks();
		transactions.run.mockImplementation(async (ctx, callback) => await callback(ctx));
		tagRepository.findManyByIdForUpdate.mockImplementation(async (ids) =>
			[tag('t1', 'first'), tag('t2', 'second')].filter((t) => ids.includes(t.id)),
		);
		tagRepository.findManyById.mockImplementation(async (ids) =>
			[tag('t1', 'first'), tag('t2', 'second')].filter((t) => ids.includes(t.id)),
		);
	});

	describe('toMetadataConditions', () => {
		it('needs every tag and the vote', () => {
			expect(
				service.toMetadataConditions({ annotationTags: ['t1', 't2', 't1'], vote: 'up' }),
			).toEqual([
				{ scope: 'host', key: 'tag', value: 't1' },
				{ scope: 'host', key: 'tag', value: 't2' },
				{ scope: 'host', key: 'vote', value: 'up' },
			]);
		});

		it('gives no conditions for no annotation filter', () => {
			expect(service.toMetadataConditions({ annotationTags: [] })).toBeUndefined();
		});

		it.each([
			{ annotationTags: Array.from({ length: 21 }, (_, i) => `tag-${i}`) },
			{ annotationTags: Array.from({ length: 20 }, (_, i) => `tag-${i}`), vote: 'up' as const },
		])('rejects more than 20 metadata conditions: %j', (filter) => {
			expect(() => service.toMetadataConditions(filter)).toThrow(BadRequestError);
		});

		it('accepts 20 conditions after removing duplicate tags', () => {
			const annotationTags = Array.from({ length: 19 }, (_, i) => `tag-${i}`);
			const conditions = service.toMetadataConditions({
				annotationTags: [...annotationTags, 'tag-0'],
				vote: 'up',
			});

			expect(conditions).toHaveLength(20);
			expect(conditions?.at(-1)).toEqual({ scope: 'host', key: 'vote', value: 'up' });
		});
	});

	describe('findMany', () => {
		it('groups the metadata by execution and names the tags', async () => {
			dataPlane.findHostMetadata.mockResolvedValue([
				{ executionId: ID, key: 'tag', value: 't1' },
				{ executionId: ID, key: 'vote', value: 'down' },
				{ executionId: OTHER_ID, key: 'tag', value: 't2' },
			]);

			const annotations = await service.findMany([ID, OTHER_ID]);

			expect(annotations.get(ID)).toEqual({ vote: 'down', tags: [tag('t1', 'first')] });
			expect(annotations.get(OTHER_ID)).toEqual({ vote: null, tags: [tag('t2', 'second')] });
		});

		it('leaves out a tag that no longer exists and a value that is not a vote', async () => {
			dataPlane.findHostMetadata.mockResolvedValue([
				{ executionId: ID, key: 'tag', value: 'deleted' },
				{ executionId: ID, key: 'vote', value: 'sideways' },
			]);

			expect((await service.findMany([ID])).get(ID)).toEqual({ vote: null, tags: [] });
		});

		it('reads at most 1000 executions in one request', async () => {
			dataPlane.findHostMetadata.mockResolvedValue([]);
			const ids = Array.from({ length: 2_500 }, () => ID);

			await service.findMany(ids);

			expect(dataPlane.findHostMetadata.mock.calls.map(([batch]) => batch.length)).toEqual([
				1_000, 1_000, 500,
			]);
		});
	});

	describe('update', () => {
		it('writes only the fields it is given', async () => {
			dataPlane.replaceHostMetadata.mockResolvedValue([
				{ executionId: ID, key: 'vote', value: 'up' },
			]);

			await expect(service.update(ID, { vote: 'up' })).resolves.toEqual({ vote: 'up', tags: [] });
			expect(dataPlane.replaceHostMetadata).toHaveBeenCalledWith(ID, { vote: ['up'] });
		});

		it('clears the vote with null, and sets each tag once', async () => {
			dataPlane.replaceHostMetadata.mockResolvedValue([]);

			await service.update(ID, { vote: null, tags: ['t1', 't1', 't2'] });

			expect(dataPlane.replaceHostMetadata).toHaveBeenCalledWith(ID, {
				vote: [],
				tag: ['t1', 't2'],
			});
		});

		it('refuses a tag that does not exist, and writes nothing', async () => {
			await expect(service.update(ID, { tags: ['t1', 'missing'] })).rejects.toThrow(NotFoundError);
			expect(dataPlane.replaceHostMetadata).not.toHaveBeenCalled();
		});

		it('returns undefined when the data plane does not have the execution', async () => {
			dataPlane.replaceHostMetadata.mockResolvedValue(undefined);

			await expect(service.update(ID, { vote: 'up' })).resolves.toBeUndefined();
		});
	});

	it('counts the uses of each tag', async () => {
		dataPlane.countHostMetadataValues.mockResolvedValue([{ value: 't1', count: 4 }]);

		expect(await service.countTagUsage()).toEqual(new Map([['t1', 4]]));
		expect(dataPlane.countHostMetadataValues).toHaveBeenCalledWith('tag');
	});

	it('removes a deleted tag from every execution', async () => {
		await service.removeTag('t1');

		expect(dataPlane.deleteHostMetadataValue).toHaveBeenCalledWith('tag', 't1');
	});
});
