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
		data: JSON.stringify({
			algorithms: ['RS256'],
			keyMaterial: '-----BEGIN PUBLIC KEY-----\ntest\n-----END PUBLIC KEY-----',
			issuer: 'https://issuer.example.com',
		}),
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
		it('should return all trusted keys', async () => {
			const { entityManager, repository } = createRepository();
			const keys = [makeKey({ kid: 'key-1' }), makeKey({ kid: 'key-2' })];
			entityManager.find.mockResolvedValueOnce(keys);

			const result = await repository.findAll(ROOT);

			expect(result).toBe(keys);
			expect(entityManager.find).toHaveBeenCalledWith(TrustedKeyEntity);
		});
	});

	describe('findBySourceAndKid', () => {
		it('should find a key by sourceId and kid', async () => {
			const { entityManager, repository } = createRepository();
			const key = makeKey({ sourceId: 'src-a', kid: 'shared-kid' });
			entityManager.findOneBy.mockResolvedValueOnce(key);

			const result = await repository.findBySourceAndKid('src-a', 'shared-kid', ROOT);

			expect(result).toBe(key);
			expect(entityManager.findOneBy).toHaveBeenCalledWith(TrustedKeyEntity, {
				sourceId: 'src-a',
				kid: 'shared-kid',
			});
		});

		it('should return null when no key matches sourceId and kid', async () => {
			const { entityManager, repository } = createRepository();
			entityManager.findOneBy.mockResolvedValueOnce(null);

			const result = await repository.findBySourceAndKid('src-a', 'unknown-kid', ROOT);

			expect(result).toBeNull();
			expect(entityManager.findOneBy).toHaveBeenCalledWith(TrustedKeyEntity, {
				sourceId: 'src-a',
				kid: 'unknown-kid',
			});
		});
	});

	describe('findAllByKid', () => {
		it('should find all keys matching kid', async () => {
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
