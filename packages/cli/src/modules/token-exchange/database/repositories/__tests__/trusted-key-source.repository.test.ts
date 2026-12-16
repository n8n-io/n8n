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
		updatedAt: new Date('2026-01-01T00:00:00.000Z'),
		...overrides,
	});

const createFixture = () => {
	const entityManager = mock<EntityManager>();
	const dataSource = mock<DataSource>({ manager: entityManager });
	Object.assign(entityManager, { connection: dataSource });
	const repository = new TrustedKeySourceRepository(dataSource, mock<TransactionRunner>());

	return { repository, entityManager };
};

describe('TrustedKeySourceRepository', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('findById', () => {
		it('queries TrustedKeySourceEntity by id and returns the matching source', async () => {
			const { repository, entityManager } = createFixture();
			const source = makeSource({ id: 'source-42' });
			entityManager.findOneBy.mockResolvedValueOnce(source);

			const result = await repository.findById('source-42', ROOT);

			expect(result).toBe(source);
			expect(entityManager.findOneBy).toHaveBeenCalledWith(TrustedKeySourceEntity, {
				id: 'source-42',
			});
		});

		it('returns null when no source matches the id', async () => {
			const { repository, entityManager } = createFixture();
			entityManager.findOneBy.mockResolvedValueOnce(null);

			await expect(repository.findById('missing-source', ROOT)).resolves.toBeNull();
			expect(entityManager.findOneBy).toHaveBeenCalledWith(TrustedKeySourceEntity, {
				id: 'missing-source',
			});
		});
	});

	describe('findAll', () => {
		it('returns all trusted key sources', async () => {
			const { repository, entityManager } = createFixture();
			const sources = [makeSource({ id: 'src-a' }), makeSource({ id: 'src-b', type: 'jwks' })];
			entityManager.find.mockResolvedValueOnce(sources);

			const result = await repository.findAll(ROOT);

			expect(result).toEqual(sources);
			expect(entityManager.find).toHaveBeenCalledWith(TrustedKeySourceEntity);
		});
	});

	describe('findAllLeastRecentlyUpdated', () => {
		it('queries sources ordered by updatedAt ascending', async () => {
			const { repository, entityManager } = createFixture();
			const sources = [
				makeSource({ id: 'older', updatedAt: new Date('2026-01-01T00:00:00.000Z') }),
				makeSource({ id: 'newer', updatedAt: new Date('2026-01-02T00:00:00.000Z') }),
			];
			entityManager.find.mockResolvedValueOnce(sources);

			const result = await repository.findAllLeastRecentlyUpdated(ROOT);

			expect(result).toEqual(sources);
			expect(entityManager.find).toHaveBeenCalledWith(TrustedKeySourceEntity, {
				order: { updatedAt: 'ASC' },
			});
		});
	});

	describe('recordError', () => {
		it('marks the source as error with the failure message', async () => {
			const { repository, entityManager } = createFixture();
			entityManager.update.mockResolvedValueOnce({ generatedMaps: [], raw: [], affected: 1 });

			await repository.recordError('source-1', 'connection refused', ROOT);

			expect(entityManager.update).toHaveBeenCalledWith(TrustedKeySourceEntity, 'source-1', {
				status: 'error',
				lastError: 'connection refused',
			});
		});
	});
});
