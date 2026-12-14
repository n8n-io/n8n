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
		config: JSON.stringify({ type: 'static', kid: 'key-1', algorithms: ['RS256'] }),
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
		it('should find a source by id', async () => {
			const { entityManager, repository } = createRepository();
			const source = makeSource({ id: 'src-42' });
			entityManager.findOneBy.mockResolvedValueOnce(source);

			const result = await repository.findById('src-42', ROOT);

			expect(result).toBe(source);
			expect(entityManager.findOneBy).toHaveBeenCalledWith(TrustedKeySourceEntity, {
				id: 'src-42',
			});
		});

		it('should return null when no source matches the id', async () => {
			const { entityManager, repository } = createRepository();
			entityManager.findOneBy.mockResolvedValueOnce(null);

			const result = await repository.findById('missing', ROOT);

			expect(result).toBeNull();
			expect(entityManager.findOneBy).toHaveBeenCalledWith(TrustedKeySourceEntity, {
				id: 'missing',
			});
		});
	});

	describe('findAll', () => {
		it('should return all trusted key sources', async () => {
			const { entityManager, repository } = createRepository();
			const sources = [makeSource({ id: 'src-1' }), makeSource({ id: 'src-2', type: 'jwks' })];
			entityManager.find.mockResolvedValueOnce(sources);

			const result = await repository.findAll(ROOT);

			expect(result).toBe(sources);
			expect(entityManager.find).toHaveBeenCalledWith(TrustedKeySourceEntity);
		});
	});

	describe('findAllLeastRecentlyUpdatedFirst', () => {
		it('should query sources ordered by updatedAt ascending', async () => {
			const { entityManager, repository } = createRepository();
			const sources = [makeSource({ id: 'older' }), makeSource({ id: 'newer' })];
			entityManager.find.mockResolvedValueOnce(sources);

			const result = await repository.findAllLeastRecentlyUpdatedFirst(ROOT);

			expect(result).toBe(sources);
			expect(entityManager.find).toHaveBeenCalledWith(TrustedKeySourceEntity, {
				order: { updatedAt: 'ASC' },
			});
		});
	});

	describe('markError', () => {
		it('should update source status to error with the failure message', async () => {
			const { entityManager, repository } = createRepository();

			await repository.markError('src-1', 'jwks endpoint unreachable', ROOT);

			expect(entityManager.update).toHaveBeenCalledWith(TrustedKeySourceEntity, 'src-1', {
				status: 'error',
				lastError: 'jwks endpoint unreachable',
			});
		});
	});
});
