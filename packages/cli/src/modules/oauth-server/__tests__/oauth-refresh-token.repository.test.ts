import type { OperationContext, TransactionRunner } from '@n8n/db';
import type { DataSource, EntityManager } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import { RefreshToken } from '../database/entities/oauth-refresh-token.entity';
import { RefreshTokenRepository } from '../database/repositories/oauth-refresh-token.repository';

const ROOT: OperationContext = {};

const createFixture = () => {
	const entityManager = mock<EntityManager>();
	const dataSource = mock<DataSource>({ manager: entityManager });
	const repository = new RefreshTokenRepository(dataSource, mock<TransactionRunner>());

	return { repository, entityManager };
};

describe('RefreshTokenRepository', () => {
	describe('findByToken', () => {
		it('scopes lookup to the refresh token and client', async () => {
			const { repository, entityManager } = createFixture();
			const record = mock<RefreshToken>({
				token: 'refresh-token-1',
				clientId: 'client-456',
			});
			entityManager.findOne.mockResolvedValueOnce(record).mockResolvedValueOnce(null);

			await expect(repository.findByToken('refresh-token-1', 'client-456', ROOT)).resolves.toBe(
				record,
			);
			await expect(
				repository.findByToken('refresh-token-1', 'other-client', ROOT),
			).resolves.toBeNull();

			expect(entityManager.findOne).toHaveBeenNthCalledWith(1, RefreshToken, {
				where: { token: 'refresh-token-1', clientId: 'client-456' },
			});
			expect(entityManager.findOne).toHaveBeenNthCalledWith(2, RefreshToken, {
				where: { token: 'refresh-token-1', clientId: 'other-client' },
			});
		});
	});

	describe('deleteByClientAndUser', () => {
		it('scopes deletion to client and user', async () => {
			const { repository, entityManager } = createFixture();
			entityManager.delete.mockResolvedValueOnce({ raw: [], affected: 1 });

			await repository.deleteByClientAndUser('client-456', 'user-789', ROOT);

			expect(entityManager.delete).toHaveBeenCalledTimes(1);
			expect(entityManager.delete).toHaveBeenCalledWith(RefreshToken, {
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
				repository.deleteByTokenAndClient('refresh-token-1', 'client-456', ROOT),
			).resolves.toBe(true);
			await expect(
				repository.deleteByTokenAndClient('missing-token', 'client-456', ROOT),
			).resolves.toBe(false);
			await expect(
				repository.deleteByTokenAndClient('unknown-token', 'client-456', ROOT),
			).resolves.toBe(false);

			expect(entityManager.delete).toHaveBeenNthCalledWith(1, RefreshToken, {
				token: 'refresh-token-1',
				clientId: 'client-456',
			});
			expect(entityManager.delete).toHaveBeenNthCalledWith(2, RefreshToken, {
				token: 'missing-token',
				clientId: 'client-456',
			});
			expect(entityManager.delete).toHaveBeenNthCalledWith(3, RefreshToken, {
				token: 'unknown-token',
				clientId: 'client-456',
			});
		});
	});

	describe('deleteByUserAndResource', () => {
		it('scopes deletion to user and resource and returns the affected row count', async () => {
			const { repository, entityManager } = createFixture();
			entityManager.delete
				.mockResolvedValueOnce({ raw: [], affected: 3 })
				.mockResolvedValueOnce({ raw: [], affected: undefined });

			await expect(
				repository.deleteByUserAndResource('user-789', 'https://n8n.example/mcp', ROOT),
			).resolves.toBe(3);
			await expect(
				repository.deleteByUserAndResource('user-789', 'https://n8n.example/missing', ROOT),
			).resolves.toBe(0);

			expect(entityManager.delete).toHaveBeenNthCalledWith(1, RefreshToken, {
				userId: 'user-789',
				resource: 'https://n8n.example/mcp',
			});
			expect(entityManager.delete).toHaveBeenNthCalledWith(2, RefreshToken, {
				userId: 'user-789',
				resource: 'https://n8n.example/missing',
			});
		});
	});

	describe('deleteByResource', () => {
		it('scopes deletion to the resource and returns the affected row count', async () => {
			const { repository, entityManager } = createFixture();
			entityManager.delete
				.mockResolvedValueOnce({ raw: [], affected: 2 })
				.mockResolvedValueOnce({ raw: [], affected: undefined });

			await expect(repository.deleteByResource('https://n8n.example/mcp', ROOT)).resolves.toBe(2);
			await expect(repository.deleteByResource('https://n8n.example/missing', ROOT)).resolves.toBe(
				0,
			);

			expect(entityManager.delete).toHaveBeenNthCalledWith(1, RefreshToken, {
				resource: 'https://n8n.example/mcp',
			});
			expect(entityManager.delete).toHaveBeenNthCalledWith(2, RefreshToken, {
				resource: 'https://n8n.example/missing',
			});
		});
	});
});
