import type { OperationContext, TransactionRunner } from '@n8n/db';
import type { DataSource, EntityManager } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import { AccessToken } from '../database/entities/oauth-access-token.entity';
import { AccessTokenRepository } from '../database/repositories/oauth-access-token.repository';

const ROOT: OperationContext = {};

const createFixture = () => {
	const entityManager = mock<EntityManager>();
	const dataSource = mock<DataSource>({ manager: entityManager });
	const repository = new AccessTokenRepository(dataSource, mock<TransactionRunner>());

	return { repository, entityManager };
};

describe('AccessTokenRepository', () => {
	describe('findByToken', () => {
		it('scopes lookup to the access token', async () => {
			const { repository, entityManager } = createFixture();
			const record = mock<AccessToken>({ token: 'access-token-1' });
			entityManager.findOne.mockResolvedValueOnce(record).mockResolvedValueOnce(null);

			await expect(repository.findByToken('access-token-1', ROOT)).resolves.toBe(record);
			await expect(repository.findByToken('missing-token', ROOT)).resolves.toBeNull();

			expect(entityManager.findOne).toHaveBeenNthCalledWith(1, AccessToken, {
				where: { token: 'access-token-1' },
			});
			expect(entityManager.findOne).toHaveBeenNthCalledWith(2, AccessToken, {
				where: { token: 'missing-token' },
			});
		});
	});

	describe('deleteByClientAndUser', () => {
		it('scopes deletion to client and user', async () => {
			const { repository, entityManager } = createFixture();
			entityManager.delete.mockResolvedValueOnce({ raw: [], affected: 1 });

			await repository.deleteByClientAndUser('client-456', 'user-789', ROOT);

			expect(entityManager.delete).toHaveBeenCalledTimes(1);
			expect(entityManager.delete).toHaveBeenCalledWith(AccessToken, {
				clientId: 'client-456',
				userId: 'user-789',
			});
		});
	});

	describe('deleteByTokenAndClient', () => {
		it('scopes deletion to token and client and returns whether a row was deleted', async () => {
			const { repository, entityManager } = createFixture();
			entityManager.delete
				.mockResolvedValueOnce({ raw: [], affected: 1 })
				.mockResolvedValueOnce({ raw: [], affected: 0 })
				.mockResolvedValueOnce({ raw: [], affected: undefined });

			await expect(
				repository.deleteByTokenAndClient('access-token-1', 'client-456', ROOT),
			).resolves.toBe(true);
			await expect(
				repository.deleteByTokenAndClient('missing-token', 'client-456', ROOT),
			).resolves.toBe(false);
			await expect(
				repository.deleteByTokenAndClient('unknown-token', 'client-456', ROOT),
			).resolves.toBe(false);

			expect(entityManager.delete).toHaveBeenNthCalledWith(1, AccessToken, {
				token: 'access-token-1',
				clientId: 'client-456',
			});
			expect(entityManager.delete).toHaveBeenNthCalledWith(2, AccessToken, {
				token: 'missing-token',
				clientId: 'client-456',
			});
			expect(entityManager.delete).toHaveBeenNthCalledWith(3, AccessToken, {
				token: 'unknown-token',
				clientId: 'client-456',
			});
		});
	});
});
