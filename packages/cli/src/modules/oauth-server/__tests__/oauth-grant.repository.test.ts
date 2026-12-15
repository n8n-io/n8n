import { User, type OperationContext, type TransactionRunner } from '@n8n/db';
import type { DataSource, EntityManager } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import { OAuthGrantRepository } from '../database/repositories/oauth-grant.repository';

const ROOT: OperationContext = {};

describe('OAuthGrantRepository', () => {
	let entityManager: ReturnType<typeof mock<EntityManager>>;
	let repository: OAuthGrantRepository;

	beforeEach(() => {
		vi.clearAllMocks();
		entityManager = mock<EntityManager>();
		const dataSource = mock<DataSource>({ manager: entityManager });
		repository = new OAuthGrantRepository(dataSource, mock<TransactionRunner>());
	});

	describe('isActiveUser', () => {
		it('checks that the requested user exists and is not disabled', async () => {
			entityManager.existsBy.mockResolvedValueOnce(true);

			const result = await repository.isActiveUser('user-123', ROOT);

			expect(result).toBe(true);
			expect(entityManager.existsBy).toHaveBeenCalledWith(User, {
				id: 'user-123',
				disabled: false,
			});
		});

		it('returns false when the user is disabled or does not exist', async () => {
			entityManager.existsBy.mockResolvedValueOnce(false);

			const result = await repository.isActiveUser('user-123', ROOT);

			expect(result).toBe(false);
		});
	});
});
