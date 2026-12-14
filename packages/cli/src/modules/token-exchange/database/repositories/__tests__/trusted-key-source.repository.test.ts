import type { OperationContext, TransactionRunner } from '@n8n/db';
import type { DataSource, EntityManager } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import { TrustedKeySourceEntity } from '../../entities/trusted-key-source.entity';
import { TrustedKeySourceRepository } from '../trusted-key-source.repository';

const ROOT: OperationContext = {};

const makeSource = (overrides: Partial<TrustedKeySourceEntity> = {}): TrustedKeySourceEntity =>
	Object.assign(new TrustedKeySourceEntity(), {
		id: 'source-1',
		type: 'static' as const,
		config: '[]',
		status: 'pending' as const,
		lastError: null,
		lastRefreshedAt: null,
		...overrides,
	});

function createRepository() {
	const entityManager = mock<EntityManager>();
	const dataSource = mock<DataSource>({ manager: entityManager });
	const repository = new TrustedKeySourceRepository(dataSource, mock<TransactionRunner>());

	return { entityManager, repository };
}

describe('TrustedKeySourceRepository', () => {
	describe('findById', () => {
		it('queries TrustedKeySourceEntity by id and returns the matching source', async () => {
			const { entityManager, repository } = createRepository();
			const source = makeSource({ id: 'jwks-1', type: 'jwks' });
			entityManager.findOneBy.mockResolvedValueOnce(source);

			const result = await repository.findById('jwks-1', ROOT);

			expect(result).toBe(source);
			expect(entityManager.findOneBy).toHaveBeenCalledWith(TrustedKeySourceEntity, {
				id: 'jwks-1',
			});
		});

		it('returns null when no source matches the id', async () => {
			const { entityManager, repository } = createRepository();
			entityManager.findOneBy.mockResolvedValueOnce(null);

			await expect(repository.findById('missing', ROOT)).resolves.toBeNull();
		});
	});

	describe('findAll', () => {
		it('returns all TrustedKeySourceEntity rows', async () => {
			const { entityManager, repository } = createRepository();
			const sources = [makeSource({ id: 'src-a' }), makeSource({ id: 'src-b', type: 'jwks' })];
			entityManager.find.mockResolvedValueOnce(sources);

			const result = await repository.findAll(ROOT);

			expect(result).toBe(sources);
			expect(entityManager.find).toHaveBeenCalledWith(TrustedKeySourceEntity);
		});
	});

	describe('findAllLeastRecentlyUpdated', () => {
		it('queries TrustedKeySourceEntity ordered by updatedAt ascending', async () => {
			const { entityManager, repository } = createRepository();
			const sources = [makeSource({ id: 'oldest' }), makeSource({ id: 'newest' })];
			entityManager.find.mockResolvedValueOnce(sources);

			const result = await repository.findAllLeastRecentlyUpdated(ROOT);

			expect(result).toBe(sources);
			expect(entityManager.find).toHaveBeenCalledWith(TrustedKeySourceEntity, {
				order: { updatedAt: 'ASC' },
			});
		});
	});

	describe('recordError', () => {
		it('updates the source status to error with the failure message', async () => {
			const { entityManager, repository } = createRepository();
			entityManager.update.mockResolvedValueOnce({ generatedMaps: [], raw: [], affected: 1 });

			await repository.recordError('jwks-1', 'jwks fetch timed out', ROOT);

			expect(entityManager.update).toHaveBeenCalledWith(TrustedKeySourceEntity, 'jwks-1', {
				status: 'error',
				lastError: 'jwks fetch timed out',
			});
		});
	});
});
