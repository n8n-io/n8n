import { User, type OperationContext, type TransactionRunner } from '@n8n/db';
import type { DataSource, EntityManager } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import { OAuthGrantRepository } from '../database/repositories/oauth-grant.repository';

const ROOT: OperationContext = {};

const createFixture = () => {
	const entityManager = mock<EntityManager>();
	const dataSource = mock<DataSource>({ manager: entityManager });
	const repository = new OAuthGrantRepository(dataSource, mock<TransactionRunner>());

	return { repository, entityManager };
};

describe('OAuthGrantRepository', () => {
	describe('isActiveUser', () => {
		it('checks that the user exists and is not disabled', async () => {
			const { repository, entityManager } = createFixture();
			entityManager.existsBy.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

			await expect(repository.isActiveUser('active-user', ROOT)).resolves.toBe(true);
			await expect(repository.isActiveUser('disabled-user', ROOT)).resolves.toBe(false);

			expect(entityManager.existsBy).toHaveBeenNthCalledWith(1, User, {
				id: 'active-user',
				disabled: false,
			});
			expect(entityManager.existsBy).toHaveBeenNthCalledWith(2, User, {
				id: 'disabled-user',
				disabled: false,
			});
		});
	});
});
