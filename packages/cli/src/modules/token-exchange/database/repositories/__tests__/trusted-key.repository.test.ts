import type { OperationContext, TransactionRunner } from '@n8n/db';
import type { DataSource, EntityManager } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import { TrustedKeyEntity } from '../../entities/trusted-key.entity';
import { TrustedKeyRepository } from '../trusted-key.repository';

const ROOT: OperationContext = {};

const makeKey = (overrides: Partial<TrustedKeyEntity> = {}): TrustedKeyEntity =>
	Object.assign(new TrustedKeyEntity(), {
		sourceId: 'source-1',
		kid: 'key-1',
		data: '{}',
		createdAt: new Date('2026-01-01T00:00:00.000Z'),
		...overrides,
	});

function createRepository() {
	const entityManager = mock<EntityManager>();
	const dataSource = mock<DataSource>({ manager: entityManager });
	const repository = new TrustedKeyRepository(dataSource, mock<TransactionRunner>());

	return { entityManager, repository };
}

describe('TrustedKeyRepository', () => {
	describe('findAll', () => {
		it('returns all TrustedKeyEntity rows', async () => {
			const { entityManager, repository } = createRepository();
			const keys = [makeKey({ kid: 'key-1' }), makeKey({ kid: 'key-2' })];
			entityManager.find.mockResolvedValueOnce(keys);

			const result = await repository.findAll(ROOT);

			expect(result).toBe(keys);
			expect(entityManager.find).toHaveBeenCalledWith(TrustedKeyEntity);
		});
	});

	describe('findBySourceAndKid', () => {
		it('queries TrustedKeyEntity filtered by sourceId and kid', async () => {
			const { entityManager, repository } = createRepository();
			const key = makeKey({ sourceId: 'jwks-1', kid: 'kid-42' });
			entityManager.findOneBy.mockResolvedValueOnce(key);

			const result = await repository.findBySourceAndKid('jwks-1', 'kid-42', ROOT);

			expect(result).toBe(key);
			expect(entityManager.findOneBy).toHaveBeenCalledWith(TrustedKeyEntity, {
				sourceId: 'jwks-1',
				kid: 'kid-42',
			});
		});

		it('returns null when no key matches the sourceId and kid', async () => {
			const { entityManager, repository } = createRepository();
			entityManager.findOneBy.mockResolvedValueOnce(null);

			await expect(repository.findBySourceAndKid('jwks-1', 'missing', ROOT)).resolves.toBeNull();
		});
	});

	describe('findAllByKid', () => {
		it('queries TrustedKeyEntity filtered by kid', async () => {
			const { entityManager, repository } = createRepository();
			const keys = [
				makeKey({ sourceId: 'src-a', kid: 'shared-kid' }),
				makeKey({ sourceId: 'src-b', kid: 'shared-kid' }),
			];
			entityManager.findBy.mockResolvedValueOnce(keys);

			const result = await repository.findAllByKid('shared-kid', ROOT);

			expect(result).toBe(keys);
			expect(entityManager.findBy).toHaveBeenCalledWith(TrustedKeyEntity, {
				kid: 'shared-kid',
			});
		});
	});
});
