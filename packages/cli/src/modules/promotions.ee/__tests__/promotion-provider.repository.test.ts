import type { OperationContext, TransactionRunner } from '@n8n/db';
import type { DataSource, EntityManager, UpdateQueryBuilder } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import { PromotionProvider } from '../database/entities/promotion-provider.entity';
import { PromotionProviderRepository } from '../database/repositories/promotion-provider.repository';

const ROOT: OperationContext = {};

const makeProvider = (overrides: Partial<PromotionProvider> = {}): PromotionProvider =>
	Object.assign(new PromotionProvider(), {
		id: 'prov-1',
		name: 'GitLab',
		type: 'gitlab' as const,
		authType: 'token' as const,
		config: { schemaVersion: 1 as const, baseUrl: 'https://gitlab.example.com' },
		auth: 'encrypted-token',
		createdAt: new Date('2026-01-01T00:00:00.000Z'),
		updatedAt: new Date('2026-01-01T00:00:00.000Z'),
		...overrides,
	});

const createFixture = (dbType: 'postgres' | 'sqlite' = 'sqlite') => {
	const entityManager = mock<EntityManager>();
	const dataSource = mock<DataSource>({
		manager: entityManager,
		options: mock<DataSource['options']>({ type: dbType }),
	});
	Object.assign(entityManager, { connection: dataSource });
	const repository = new PromotionProviderRepository(dataSource, mock<TransactionRunner>());

	return { repository, entityManager, dataSource };
};

describe('PromotionProviderRepository', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('findById', () => {
		it('queries PromotionProvider with the requested id filter', async () => {
			const { repository, entityManager } = createFixture();
			const provider = makeProvider({ id: 'prov-42' });
			entityManager.findOne.mockResolvedValueOnce(provider);

			const result = await repository.findById('prov-42', ROOT);

			expect(result).toBe(provider);
			expect(entityManager.findOne).toHaveBeenCalledWith(PromotionProvider, {
				where: { id: 'prov-42' },
			});
		});
	});

	describe('updateProvider', () => {
		it('scopes updates to the requested id with the provided changes', async () => {
			const { repository, entityManager } = createFixture();
			entityManager.update.mockResolvedValueOnce({ generatedMaps: [], raw: [], affected: 1 });

			await repository.updateProvider(
				'prov-42',
				{ name: 'Renamed GitLab', auth: 'new-encrypted-token' },
				ROOT,
			);

			expect(entityManager.update).toHaveBeenCalledWith(
				PromotionProvider,
				{ id: 'prov-42' },
				{ name: 'Renamed GitLab', auth: 'new-encrypted-token' },
			);
		});
	});

	describe('updateProviderIfUnchanged', () => {
		const setupQueryBuilder = (entityManager: ReturnType<typeof mock<EntityManager>>) => {
			const queryBuilder = mock<UpdateQueryBuilder<PromotionProvider>>();
			queryBuilder.update.mockReturnValue(queryBuilder);
			queryBuilder.set.mockReturnValue(queryBuilder);
			queryBuilder.where.mockReturnValue(queryBuilder);
			queryBuilder.andWhere.mockReturnValue(queryBuilder);
			queryBuilder.execute.mockResolvedValue({ generatedMaps: [], raw: [], affected: 1 });
			entityManager.createQueryBuilder.mockReturnValue(queryBuilder as never);
			return queryBuilder;
		};

		it('casts config to jsonb when comparing expected config on postgres', async () => {
			const { repository, entityManager } = createFixture('postgres');
			const queryBuilder = setupQueryBuilder(entityManager);
			const expectedConfig = { schemaVersion: 1 as const, baseUrl: 'https://gitlab.example.com' };

			const updated = await repository.updateProviderIfUnchanged(
				'prov-1',
				{ config: expectedConfig, auth: 'old-auth' },
				{ auth: 'new-auth' },
				ROOT,
			);

			expect(updated).toBe(true);
			expect(queryBuilder.andWhere).toHaveBeenCalledWith(
				'CAST("config" AS jsonb) = CAST(:expectedConfig AS jsonb)',
				{ expectedConfig: JSON.stringify(expectedConfig) },
			);
		});

		it('compares serialized config text directly on non-postgres databases', async () => {
			const { repository, entityManager } = createFixture('sqlite');
			const queryBuilder = setupQueryBuilder(entityManager);
			const expectedConfig = { schemaVersion: 1 as const, baseUrl: 'https://gitlab.example.com' };

			const updated = await repository.updateProviderIfUnchanged(
				'prov-1',
				{ config: expectedConfig, auth: 'old-auth' },
				{ auth: 'new-auth' },
				ROOT,
			);

			expect(updated).toBe(true);
			expect(queryBuilder.andWhere).toHaveBeenCalledWith('"config" = :expectedConfig', {
				expectedConfig: JSON.stringify(expectedConfig),
			});
		});
	});

	describe('deleteProvider', () => {
		it('scopes deletion to the requested id and reports whether a row was deleted', async () => {
			const { repository, entityManager } = createFixture();
			entityManager.delete
				.mockResolvedValueOnce({ raw: [], affected: 1 })
				.mockResolvedValueOnce({ raw: [], affected: 0 });

			await expect(repository.deleteProvider('prov-1', ROOT)).resolves.toBe(true);
			await expect(repository.deleteProvider('missing-id', ROOT)).resolves.toBe(false);

			expect(entityManager.delete).toHaveBeenNthCalledWith(1, PromotionProvider, { id: 'prov-1' });
			expect(entityManager.delete).toHaveBeenNthCalledWith(2, PromotionProvider, {
				id: 'missing-id',
			});
		});
	});

	describe('listProviders', () => {
		it.each([0, -1])(
			'returns total count with an empty page without querying rows when limit is %i',
			async (limit) => {
				const { repository, entityManager } = createFixture();
				entityManager.count.mockResolvedValueOnce(4);

				const result = await repository.listProviders({ offset: 0, limit }, ROOT);

				expect(result).toEqual({ count: 4, data: [] });
				expect(entityManager.count).toHaveBeenCalledWith(PromotionProvider);
				expect(entityManager.findAndCount).not.toHaveBeenCalled();
			},
		);

		it('paginates providers ordered by id ascending when limit is positive', async () => {
			const { repository, entityManager } = createFixture();
			const provider = makeProvider({ id: 'prov-2' });
			entityManager.findAndCount.mockResolvedValueOnce([[provider], 4]);

			const result = await repository.listProviders({ offset: 1, limit: 1 }, ROOT);

			expect(result).toEqual({ count: 4, data: [provider] });
			expect(entityManager.findAndCount).toHaveBeenCalledWith(PromotionProvider, {
				order: { id: 'ASC' },
				skip: 1,
				take: 1,
			});
			expect(entityManager.count).not.toHaveBeenCalled();
		});
	});
});
