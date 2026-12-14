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

function createFixture() {
	const entityManager = mock<EntityManager>();
	const dataSource = mock<DataSource>({ manager: entityManager });
	const transactionRunner = mock<TransactionRunner>();
	const repository = new TrustedKeyRepository(dataSource, transactionRunner);

	return { repository, entityManager, dataSource, transactionRunner };
}

describe('TrustedKeyRepository', () => {
	describe('findAll', () => {
		it('should return all trusted keys', async () => {
			const { repository, entityManager } = createFixture();
			const keys = [makeKey({ kid: 'key-a' }), makeKey({ kid: 'key-b' })];
			entityManager.find.mockResolvedValueOnce(keys);

			const result = await repository.findAll(ROOT);

			expect(result).toBe(keys);
			expect(entityManager.find).toHaveBeenCalledWith(TrustedKeyEntity);
		});
	});

	describe('findBySourceAndKid', () => {
		it('should find a trusted key matching both sourceId and kid', async () => {
			const { repository, entityManager } = createFixture();
			const key = makeKey({ sourceId: 'source-1', kid: 'key-1' });
			entityManager.findOneBy.mockResolvedValueOnce(key);

			const result = await repository.findBySourceAndKid('source-1', 'key-1', ROOT);

			expect(result).toBe(key);
			expect(entityManager.findOneBy).toHaveBeenCalledWith(TrustedKeyEntity, {
				sourceId: 'source-1',
				kid: 'key-1',
			});
		});

		it('should return null when no key matches sourceId and kid', async () => {
			const { repository, entityManager } = createFixture();
			entityManager.findOneBy.mockResolvedValueOnce(null);

			const result = await repository.findBySourceAndKid('source-1', 'missing', ROOT);

			expect(result).toBeNull();
			expect(entityManager.findOneBy).toHaveBeenCalledWith(TrustedKeyEntity, {
				sourceId: 'source-1',
				kid: 'missing',
			});
		});
	});

	describe('findAllByKid', () => {
		it('should find all trusted keys matching kid', async () => {
			const { repository, entityManager } = createFixture();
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
