import type { TransactionRunner } from '@n8n/db';
import type { DataSource, DeleteResult, EntityManager } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import { UserFavorite } from '../database/entities/user-favorite.entity';
import { UserFavoriteRepository } from '../database/repositories/user-favorite.repository';

const makeEntity = (overrides: Partial<UserFavorite> = {}): UserFavorite => ({
	id: 1,
	userId: 'user1',
	resourceId: 'res1',
	resourceType: 'workflow',
	user: undefined as never,
	...overrides,
});

describe('UserFavoriteRepository', () => {
	const mockManager = mock<EntityManager>();
	const mockDataSource = mock<DataSource>({ manager: mockManager });

	let repo: UserFavoriteRepository;

	beforeEach(() => {
		vi.clearAllMocks();
		repo = new UserFavoriteRepository(mockDataSource, mock<TransactionRunner>());
		mockManager.find.mockResolvedValue([]);
		mockManager.delete.mockResolvedValue({ affected: 1 } as DeleteResult);
	});

	describe('findByUser', () => {
		it('should query favorites for a user ordered by id DESC', async () => {
			const favorites = [makeEntity({ id: 2 }), makeEntity({ id: 1 })];
			mockManager.find.mockResolvedValue(favorites);

			const result = await repo.findByUser('user1', {});

			expect(mockManager.find).toHaveBeenCalledWith(UserFavorite, {
				where: { userId: 'user1' },
				order: { id: 'DESC' },
			});
			expect(result).toEqual(favorites);
		});

		it('should return empty array when user has no favorites', async () => {
			mockManager.find.mockResolvedValue([]);

			const result = await repo.findByUser('user1', {});

			expect(result).toEqual([]);
		});
	});

	describe('deleteByResourceId', () => {
		it('should delete favorites matching resourceId and resourceType', async () => {
			await repo.deleteByResourceId('res1', 'workflow', {});

			expect(mockManager.delete).toHaveBeenCalledWith(UserFavorite, {
				resourceId: 'res1',
				resourceType: 'workflow',
			});
		});
	});

	describe('deleteByResourceIds', () => {
		it('should skip deletion when resourceIds array is empty', async () => {
			await repo.deleteByResourceIds([], 'workflow', {});

			expect(mockManager.delete).not.toHaveBeenCalled();
		});

		it('should delete favorites matching any of the resourceIds and the resourceType', async () => {
			await repo.deleteByResourceIds(['res1', 'res2'], 'dataTable', {});

			expect(mockManager.delete).toHaveBeenCalledWith(
				UserFavorite,
				expect.objectContaining({ resourceType: 'dataTable' }),
			);
		});

		it('should handle single resourceId in array', async () => {
			await repo.deleteByResourceIds(['res1'], 'workflow', {});

			expect(mockManager.delete).toHaveBeenCalledWith(
				UserFavorite,
				expect.objectContaining({ resourceType: 'workflow' }),
			);
		});
	});
});
