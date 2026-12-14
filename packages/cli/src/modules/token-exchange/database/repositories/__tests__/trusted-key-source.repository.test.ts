import type { Logger } from '@n8n/backend-common';
import type { OperationContext, TransactionRunner } from '@n8n/db';
import type { DataSource, EntityManager } from '@n8n/typeorm';
import { createRequire } from 'node:module';
import { mock } from 'vitest-mock-extended';

import { TrustedKeySourceEntity } from '../../entities/trusted-key-source.entity';
import { TrustedKeySourceRepository } from '../trusted-key-source.repository';

// Share the transaction adapter loaded by the built BaseRepository.
const { TypeOrmTransactionRunner } = createRequire(__filename)(
	'@n8n/db/dist/services/typeorm-transaction',
) as typeof import('@n8n/db/dist/services/typeorm-transaction');

const ROOT: OperationContext = {};

function makeSource(overrides: Partial<TrustedKeySourceEntity> = {}): TrustedKeySourceEntity {
	return Object.assign(new TrustedKeySourceEntity(), {
		id: 'source-1',
		type: 'static' as const,
		config: '[]',
		status: 'pending' as const,
		lastError: null,
		lastRefreshedAt: null,
		...overrides,
	});
}

describe('TrustedKeySourceRepository', () => {
	let entityManager: ReturnType<typeof mock<EntityManager>>;
	let dataSource: ReturnType<typeof mock<DataSource>>;
	let repository: TrustedKeySourceRepository;

	beforeEach(() => {
		vi.clearAllMocks();
		entityManager = mock<EntityManager>();
		dataSource = mock<DataSource>({ manager: entityManager });
		repository = new TrustedKeySourceRepository(dataSource, mock<TransactionRunner>());
	});

	describe('findById', () => {
		it('queries TrustedKeySourceEntity by the requested id', async () => {
			const source = makeSource({ id: 'jwks-1', type: 'jwks' });
			entityManager.findOneBy.mockResolvedValueOnce(source);

			const result = await repository.findById('jwks-1', ROOT);

			expect(result).toBe(source);
			expect(entityManager.findOneBy).toHaveBeenCalledWith(TrustedKeySourceEntity, {
				id: 'jwks-1',
			});
		});

		it('returns null when no source matches the id', async () => {
			entityManager.findOneBy.mockResolvedValueOnce(null);

			await expect(repository.findById('missing', ROOT)).resolves.toBeNull();
		});
	});

	describe('findAll', () => {
		it('returns all TrustedKeySourceEntity rows', async () => {
			const sources = [makeSource({ id: 'src-a' }), makeSource({ id: 'src-b', type: 'jwks' })];
			entityManager.find.mockResolvedValueOnce(sources);

			const result = await repository.findAll(ROOT);

			expect(result).toBe(sources);
			expect(entityManager.find).toHaveBeenCalledWith(TrustedKeySourceEntity);
		});
	});

	describe('findAllLeastRecentlyUpdated', () => {
		it('queries TrustedKeySourceEntity ordered by updatedAt ascending', async () => {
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
			entityManager.update.mockResolvedValueOnce({ generatedMaps: [], raw: [], affected: 1 });

			await repository.recordError('jwks-1', 'jwks fetch timed out', ROOT);

			expect(entityManager.update).toHaveBeenCalledWith(TrustedKeySourceEntity, 'jwks-1', {
				status: 'error',
				lastError: 'jwks fetch timed out',
			});
		});
	});

	it('routes queries and updates through the active transaction manager', async () => {
		const txManager = mock<EntityManager>();
		const source = makeSource({ id: 'tx-source' });
		txManager.findOneBy.mockResolvedValueOnce(source);
		txManager.find.mockResolvedValueOnce([source]).mockResolvedValueOnce([source]);
		txManager.update.mockResolvedValueOnce({ generatedMaps: [], raw: [], affected: 1 });

		const transaction = vi.fn(
			async (fn: (manager: EntityManager) => Promise<unknown>) => await fn(txManager),
		);
		const txDataSource = mock<DataSource>();
		Object.assign(txDataSource, { manager: entityManager, transaction });

		const runner = new TypeOrmTransactionRunner(txDataSource, mock<Logger>());
		repository = new TrustedKeySourceRepository(txDataSource, runner);

		await runner.run(ROOT, async (ctx) => {
			expect(await repository.findById('tx-source', ctx)).toBe(source);
			expect(await repository.findAll(ctx)).toEqual([source]);
			expect(await repository.findAllLeastRecentlyUpdated(ctx)).toEqual([source]);
			await repository.recordError('tx-source', 'boom', ctx);
		});

		expect(txManager.findOneBy).toHaveBeenCalledWith(TrustedKeySourceEntity, { id: 'tx-source' });
		expect(txManager.find).toHaveBeenNthCalledWith(1, TrustedKeySourceEntity);
		expect(txManager.find).toHaveBeenNthCalledWith(2, TrustedKeySourceEntity, {
			order: { updatedAt: 'ASC' },
		});
		expect(txManager.update).toHaveBeenCalledWith(TrustedKeySourceEntity, 'tx-source', {
			status: 'error',
			lastError: 'boom',
		});
		expect(entityManager.findOneBy).not.toHaveBeenCalled();
		expect(entityManager.find).not.toHaveBeenCalled();
		expect(entityManager.update).not.toHaveBeenCalled();
	});
});
