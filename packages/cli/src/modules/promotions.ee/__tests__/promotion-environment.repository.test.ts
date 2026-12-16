import type { OperationContext, TransactionRunner } from '@n8n/db';
import { In, type DataSource, type EntityManager } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import { PromotionEnvironment } from '../database/entities/promotion-environment.entity';
import { PromotionEnvironmentRepository } from '../database/repositories/promotion-environment.repository';

const ROOT: OperationContext = {};

const makeEnvironment = (overrides: Partial<PromotionEnvironment> = {}): PromotionEnvironment =>
	Object.assign(new PromotionEnvironment(), {
		id: 'env-1',
		name: 'Staging',
		providerId: 'prov-1',
		direction: 'promote' as const,
		scope: 'projects' as const,
		remote: { schemaVersion: 1 as const, remoteUrl: 'https://example.com/org/repo.git' },
		settings: { schemaVersion: 1 as const, baseBranchName: 'main', createBranchOnPromotion: false },
		createdAt: new Date('2026-01-01T00:00:00.000Z'),
		updatedAt: new Date('2026-01-01T00:00:00.000Z'),
		...overrides,
	});

const createFixture = () => {
	const entityManager = mock<EntityManager>();
	const dataSource = mock<DataSource>({
		manager: entityManager,
	});
	const repository = new PromotionEnvironmentRepository(dataSource, mock<TransactionRunner>());

	return { repository, entityManager };
};

describe('PromotionEnvironmentRepository', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('updateEnvironment', () => {
		it('scopes updates to id and expectedProviderId and reports whether a row was updated', async () => {
			const { repository, entityManager } = createFixture();
			entityManager.update
				.mockResolvedValueOnce({ generatedMaps: [], raw: [], affected: 1 })
				.mockResolvedValueOnce({ generatedMaps: [], raw: [], affected: 0 });

			await expect(
				repository.updateEnvironment('env-1', 'prov-1', { name: 'Production' }, ROOT),
			).resolves.toBe(true);
			await expect(
				repository.updateEnvironment('env-1', 'stale-prov', { name: 'Production' }, ROOT),
			).resolves.toBe(false);

			expect(entityManager.update).toHaveBeenNthCalledWith(
				1,
				PromotionEnvironment,
				{ id: 'env-1', providerId: 'prov-1' },
				{ name: 'Production' },
			);
			expect(entityManager.update).toHaveBeenNthCalledWith(
				2,
				PromotionEnvironment,
				{ id: 'env-1', providerId: 'stale-prov' },
				{ name: 'Production' },
			);
		});
	});

	describe('deleteEnvironment', () => {
		it('scopes deletion to the requested id and reports whether a row was deleted', async () => {
			const { repository, entityManager } = createFixture();
			entityManager.delete
				.mockResolvedValueOnce({ raw: [], affected: 1 })
				.mockResolvedValueOnce({ raw: [], affected: 0 });

			await expect(repository.deleteEnvironment('env-1', ROOT)).resolves.toBe(true);
			await expect(repository.deleteEnvironment('missing-id', ROOT)).resolves.toBe(false);

			expect(entityManager.delete).toHaveBeenNthCalledWith(1, PromotionEnvironment, {
				id: 'env-1',
			});
			expect(entityManager.delete).toHaveBeenNthCalledWith(2, PromotionEnvironment, {
				id: 'missing-id',
			});
		});
	});

	describe('hasProjectEnvironments', () => {
		it('checks existence only for project-scoped environments', async () => {
			const { repository, entityManager } = createFixture();
			entityManager.existsBy.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

			await expect(repository.hasProjectEnvironments(ROOT)).resolves.toBe(true);
			await expect(repository.hasProjectEnvironments(ROOT)).resolves.toBe(false);

			expect(entityManager.existsBy).toHaveBeenNthCalledWith(1, PromotionEnvironment, {
				scope: 'projects',
			});
			expect(entityManager.existsBy).toHaveBeenNthCalledWith(2, PromotionEnvironment, {
				scope: 'projects',
			});
		});
	});

	describe('countByProviderId', () => {
		it('counts only environments linked to the requested providerId', async () => {
			const { repository, entityManager } = createFixture();
			entityManager.count.mockResolvedValueOnce(2);

			await expect(repository.countByProviderId('prov-1', ROOT)).resolves.toBe(2);

			expect(entityManager.count).toHaveBeenCalledWith(PromotionEnvironment, {
				where: { providerId: 'prov-1' },
			});
		});
	});

	describe('findExistingIds', () => {
		it('queries only the requested ids and returns the ones that exist', async () => {
			const { repository, entityManager } = createFixture();
			entityManager.find.mockResolvedValueOnce([makeEnvironment({ id: 'env-1' })]);

			const result = await repository.findExistingIds(['env-1', 'env-missing'], ROOT);

			expect(result).toEqual(new Set(['env-1']));
			expect(entityManager.find).toHaveBeenCalledWith(PromotionEnvironment, {
				select: { id: true },
				where: { id: In(['env-1', 'env-missing']) },
			});
		});

		it('returns an empty set without querying when given no ids', async () => {
			const { repository, entityManager } = createFixture();

			const result = await repository.findExistingIds([], ROOT);

			expect(result).toEqual(new Set());
			expect(entityManager.find).not.toHaveBeenCalled();
		});
	});

	describe('findIdsWithRepositoryPathByProvider', () => {
		it('queries id and remote scoped to providerId and keeps only repositoryPath remotes', async () => {
			const { repository, entityManager } = createFixture();
			entityManager.find.mockResolvedValueOnce([
				makeEnvironment({
					id: 'env-path',
					providerId: 'prov-1',
					remote: { schemaVersion: 1, repositoryPath: 'platform/workflows' },
				}),
				makeEnvironment({
					id: 'env-url',
					providerId: 'prov-1',
					remote: { schemaVersion: 1, remoteUrl: 'https://gitlab.example.com/platform/legacy.git' },
				}),
			]);

			const result = await repository.findIdsWithRepositoryPathByProvider('prov-1', ROOT);

			expect(result).toEqual(['env-path']);
			expect(entityManager.find).toHaveBeenCalledWith(PromotionEnvironment, {
				select: ['id', 'remote'],
				where: { providerId: 'prov-1' },
			});
		});
	});

	describe('listEnvironments', () => {
		it.each([0, -1])(
			'returns filtered count with an empty page without querying rows when limit is %i',
			async (limit) => {
				const { repository, entityManager } = createFixture();
				entityManager.count.mockResolvedValueOnce(3);

				const result = await repository.listEnvironments(
					{ offset: 0, limit, filter: { scope: 'projects', providerId: 'prov-1' } },
					ROOT,
				);

				expect(result).toEqual({ count: 3, data: [] });
				expect(entityManager.count).toHaveBeenCalledWith(PromotionEnvironment, {
					where: { scope: 'projects', providerId: 'prov-1' },
				});
				expect(entityManager.findAndCount).not.toHaveBeenCalled();
			},
		);

		it('paginates environments ordered by id ascending when limit is positive', async () => {
			const { repository, entityManager } = createFixture();
			const environment = makeEnvironment({ id: 'env-2' });
			entityManager.findAndCount.mockResolvedValueOnce([[environment], 3]);

			const result = await repository.listEnvironments(
				{ offset: 1, limit: 1, filter: { direction: 'promote' } },
				ROOT,
			);

			expect(result).toEqual({ count: 3, data: [environment] });
			expect(entityManager.findAndCount).toHaveBeenCalledWith(PromotionEnvironment, {
				where: { direction: 'promote' },
				relations: { provider: true },
				order: { id: 'ASC' },
				skip: 1,
				take: 1,
			});
			expect(entityManager.count).not.toHaveBeenCalled();
		});
	});
});
