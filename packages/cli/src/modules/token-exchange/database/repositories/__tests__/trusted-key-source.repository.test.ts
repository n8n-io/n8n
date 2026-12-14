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
		config: JSON.stringify([]),
		status: 'pending' as const,
		lastError: null,
		lastRefreshedAt: null,
		...overrides,
	});

function createFixture() {
	const entityManager = mock<EntityManager>();
	const dataSource = mock<DataSource>({ manager: entityManager });
	const transactionRunner = mock<TransactionRunner>();
	const repository = new TrustedKeySourceRepository(dataSource, transactionRunner);

	return { repository, entityManager, dataSource, transactionRunner };
}

describe('TrustedKeySourceRepository', () => {
	describe('findById', () => {
		it('should find a trusted key source by id', async () => {
			const { repository, entityManager } = createFixture();
			const source = makeSource({ id: 'source-1' });
			entityManager.findOneBy.mockResolvedValueOnce(source);

			const result = await repository.findById('source-1', ROOT);

			expect(result).toBe(source);
			expect(entityManager.findOneBy).toHaveBeenCalledWith(TrustedKeySourceEntity, {
				id: 'source-1',
			});
		});

		it('should return null when no source matches id', async () => {
			const { repository, entityManager } = createFixture();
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
			const { repository, entityManager } = createFixture();
			const sources = [makeSource({ id: 'src-a' }), makeSource({ id: 'src-b', type: 'jwks' })];
			entityManager.find.mockResolvedValueOnce(sources);

			const result = await repository.findAll(ROOT);

			expect(result).toBe(sources);
			expect(entityManager.find).toHaveBeenCalledWith(TrustedKeySourceEntity);
		});
	});

	describe('findAllLeastRecentlyUpdated', () => {
		it('should query sources ordered by updatedAt ascending', async () => {
			const { repository, entityManager } = createFixture();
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
		it('should update source status to error with the failure message', async () => {
			const { repository, entityManager } = createFixture();

			await repository.recordError('source-1', 'jwks unreachable', ROOT);

			expect(entityManager.update).toHaveBeenCalledWith(TrustedKeySourceEntity, 'source-1', {
				status: 'error',
				lastError: 'jwks unreachable',
			});
		});
	});
});
