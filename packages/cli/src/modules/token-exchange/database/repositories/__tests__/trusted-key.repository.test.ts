import type { Logger } from '@n8n/backend-common';
import type { OperationContext, TransactionRunner } from '@n8n/db';
import type { DataSource, EntityManager } from '@n8n/typeorm';
import { createRequire } from 'node:module';
import { mock } from 'vitest-mock-extended';

import { TrustedKeyEntity } from '../../entities/trusted-key.entity';
import { TrustedKeyRepository } from '../trusted-key.repository';

// Share the transaction adapter loaded by the built BaseRepository.
const { TypeOrmTransactionRunner } = createRequire(__filename)(
	'@n8n/db/dist/services/typeorm-transaction',
) as typeof import('@n8n/db/dist/services/typeorm-transaction');

const ROOT: OperationContext = {};

function makeKey(overrides: Partial<TrustedKeyEntity> = {}): TrustedKeyEntity {
	return Object.assign(new TrustedKeyEntity(), {
		sourceId: 'source-1',
		kid: 'key-1',
		data: '{}',
		createdAt: new Date('2026-01-01T00:00:00.000Z'),
		...overrides,
	});
}

describe('TrustedKeyRepository', () => {
	let entityManager: ReturnType<typeof mock<EntityManager>>;
	let dataSource: ReturnType<typeof mock<DataSource>>;
	let repository: TrustedKeyRepository;

	beforeEach(() => {
		vi.clearAllMocks();
		entityManager = mock<EntityManager>();
		dataSource = mock<DataSource>({ manager: entityManager });
		repository = new TrustedKeyRepository(dataSource, mock<TransactionRunner>());
	});

	describe('findAll', () => {
		it('returns all TrustedKeyEntity rows', async () => {
			const keys = [makeKey({ kid: 'key-1' }), makeKey({ kid: 'key-2' })];
			entityManager.find.mockResolvedValueOnce(keys);

			const result = await repository.findAll(ROOT);

			expect(result).toBe(keys);
			expect(entityManager.find).toHaveBeenCalledWith(TrustedKeyEntity);
		});
	});

	describe('findBySourceAndKid', () => {
		it('queries TrustedKeyEntity filtered by both sourceId and kid', async () => {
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
			entityManager.findOneBy.mockResolvedValueOnce(null);

			await expect(repository.findBySourceAndKid('jwks-1', 'missing', ROOT)).resolves.toBeNull();
		});
	});

	describe('findAllByKid', () => {
		it('queries TrustedKeyEntity filtered by kid', async () => {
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

	it('routes queries through the active transaction manager', async () => {
		const txManager = mock<EntityManager>();
		const key = makeKey({ sourceId: 'tx-source', kid: 'tx-kid' });
		txManager.find.mockResolvedValueOnce([key]);
		txManager.findOneBy.mockResolvedValueOnce(key);
		txManager.findBy.mockResolvedValueOnce([key]);

		const transaction = vi.fn(
			async (fn: (manager: EntityManager) => Promise<unknown>) => await fn(txManager),
		);
		const txDataSource = mock<DataSource>();
		Object.assign(txDataSource, { manager: entityManager, transaction });

		const runner = new TypeOrmTransactionRunner(txDataSource, mock<Logger>());
		repository = new TrustedKeyRepository(txDataSource, runner);

		await runner.run(ROOT, async (ctx) => {
			expect(await repository.findAll(ctx)).toEqual([key]);
			expect(await repository.findBySourceAndKid('tx-source', 'tx-kid', ctx)).toBe(key);
			expect(await repository.findAllByKid('tx-kid', ctx)).toEqual([key]);
		});

		expect(txManager.find).toHaveBeenCalledWith(TrustedKeyEntity);
		expect(txManager.findOneBy).toHaveBeenCalledWith(TrustedKeyEntity, {
			sourceId: 'tx-source',
			kid: 'tx-kid',
		});
		expect(txManager.findBy).toHaveBeenCalledWith(TrustedKeyEntity, { kid: 'tx-kid' });
		expect(entityManager.find).not.toHaveBeenCalled();
		expect(entityManager.findOneBy).not.toHaveBeenCalled();
		expect(entityManager.findBy).not.toHaveBeenCalled();
	});
});
