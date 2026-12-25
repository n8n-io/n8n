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

const createFixture = () => {
	const entityManager = mock<EntityManager>();
	const dataSource = mock<DataSource>({ manager: entityManager });
	Object.assign(entityManager, { connection: dataSource });
	const repository = new TrustedKeyRepository(dataSource, mock<TransactionRunner>());

	return { repository, entityManager };
};

describe('TrustedKeyRepository', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('findBySourceAndKid', () => {
		it('queries TrustedKeyEntity filtered by sourceId and kid and returns the matching key', async () => {
			const { repository, entityManager } = createFixture();
			const key = makeKey({ sourceId: 'src-a', kid: 'key-1' });
			entityManager.findOneBy.mockResolvedValueOnce(key);

			const result = await repository.findBySourceAndKid('src-a', 'key-1', ROOT);

			expect(result).toBe(key);
			expect(entityManager.findOneBy).toHaveBeenCalledWith(TrustedKeyEntity, {
				sourceId: 'src-a',
				kid: 'key-1',
			});
		});

		it('returns null when no key matches sourceId and kid', async () => {
			const { repository, entityManager } = createFixture();
			entityManager.findOneBy.mockResolvedValueOnce(null);

			await expect(repository.findBySourceAndKid('src-a', 'missing-kid', ROOT)).resolves.toBeNull();
			expect(entityManager.findOneBy).toHaveBeenCalledWith(TrustedKeyEntity, {
				sourceId: 'src-a',
				kid: 'missing-kid',
			});
		});
	});

	describe('findAllByKid', () => {
		it('queries TrustedKeyEntity filtered by kid and returns matching keys', async () => {
			const { repository, entityManager } = createFixture();
			const keys = [
				makeKey({ sourceId: 'src-a', kid: 'shared-kid' }),
				makeKey({ sourceId: 'src-b', kid: 'shared-kid' }),
			];
			entityManager.findBy.mockResolvedValueOnce(keys);

			const result = await repository.findAllByKid('shared-kid', ROOT);

			expect(result).toEqual(keys);
			expect(entityManager.findBy).toHaveBeenCalledWith(TrustedKeyEntity, {
				kid: 'shared-kid',
			});
		});
	});
});
