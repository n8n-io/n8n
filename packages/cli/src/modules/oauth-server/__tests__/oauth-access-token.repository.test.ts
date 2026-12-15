import type { OperationContext, TransactionRunner } from '@n8n/db';
import type { DataSource, EntityManager } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import { AccessToken } from '../database/entities/oauth-access-token.entity';
import { AccessTokenRepository } from '../database/repositories/oauth-access-token.repository';

const ROOT: OperationContext = {};

describe('AccessTokenRepository', () => {
	let entityManager: ReturnType<typeof mock<EntityManager>>;
	let repository: AccessTokenRepository;

	beforeEach(() => {
		vi.clearAllMocks();
		entityManager = mock<EntityManager>();
		const dataSource = mock<DataSource>({ manager: entityManager });
		repository = new AccessTokenRepository(dataSource, mock<TransactionRunner>());
	});

	describe('findByToken', () => {
		it('queries AccessToken scoped to token', async () => {
			const accessToken = mock<AccessToken>({ token: 'access-token-123' });
			entityManager.findOne.mockResolvedValueOnce(accessToken);

			const result = await repository.findByToken('access-token-123', ROOT);

			expect(result).toBe(accessToken);
			expect(entityManager.findOne).toHaveBeenCalledWith(AccessToken, {
				where: { token: 'access-token-123' },
			});
		});

		it('returns null when no access token matches', async () => {
			entityManager.findOne.mockResolvedValueOnce(null);

			const result = await repository.findByToken('access-token-123', ROOT);

			expect(result).toBeNull();
		});
	});

	describe('deleteByResource', () => {
		it('deletes access tokens scoped to resource and returns the affected row count', async () => {
			entityManager.delete.mockResolvedValueOnce({ raw: [], affected: 2 });

			const result = await repository.deleteByResource('https://n8n.example/mcp', ROOT);

			expect(result).toBe(2);
			expect(entityManager.delete).toHaveBeenCalledWith(AccessToken, {
				resource: 'https://n8n.example/mcp',
			});
		});

		it('returns 0 when delete does not report an affected count', async () => {
			entityManager.delete.mockResolvedValueOnce({ raw: [], affected: undefined });

			const result = await repository.deleteByResource('https://n8n.example/mcp', ROOT);

			expect(result).toBe(0);
		});
	});

	describe('deleteByClientAndUser', () => {
		it('deletes access tokens scoped to clientId and userId', async () => {
			entityManager.delete.mockResolvedValueOnce({ raw: [], affected: 1 });

			await repository.deleteByClientAndUser('client-123', 'user-123', ROOT);

			expect(entityManager.delete).toHaveBeenCalledWith(AccessToken, {
				clientId: 'client-123',
				userId: 'user-123',
			});
		});
	});

	describe('deleteByTokenAndClient', () => {
		it('deletes the access token scoped to token and clientId and returns true when a row is deleted', async () => {
			entityManager.delete.mockResolvedValueOnce({ raw: [], affected: 1 });

			const result = await repository.deleteByTokenAndClient(
				'access-token-123',
				'client-123',
				ROOT,
			);

			expect(result).toBe(true);
			expect(entityManager.delete).toHaveBeenCalledWith(AccessToken, {
				token: 'access-token-123',
				clientId: 'client-123',
			});
		});

		it.each([0, undefined])('returns false when delete affects %s rows', async (affected) => {
			entityManager.delete.mockResolvedValueOnce({ raw: [], affected });

			const result = await repository.deleteByTokenAndClient(
				'access-token-123',
				'client-123',
				ROOT,
			);

			expect(result).toBe(false);
		});
	});

	describe('isActive', () => {
		it('checks whether an access token row exists scoped to token', async () => {
			entityManager.existsBy.mockResolvedValueOnce(true);

			const result = await repository.isActive('access-token-123', ROOT);

			expect(result).toBe(true);
			expect(entityManager.existsBy).toHaveBeenCalledWith(AccessToken, {
				token: 'access-token-123',
			});
		});

		it('returns false when no active access token exists', async () => {
			entityManager.existsBy.mockResolvedValueOnce(false);

			const result = await repository.isActive('access-token-123', ROOT);

			expect(result).toBe(false);
		});
	});
});
