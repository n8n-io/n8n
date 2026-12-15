import type { OperationContext, TransactionRunner } from '@n8n/db';
import type { DataSource, EntityManager } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import { RefreshToken } from '../database/entities/oauth-refresh-token.entity';
import { RefreshTokenRepository } from '../database/repositories/oauth-refresh-token.repository';

const ROOT: OperationContext = {};

describe('RefreshTokenRepository', () => {
	let entityManager: ReturnType<typeof mock<EntityManager>>;
	let repository: RefreshTokenRepository;

	beforeEach(() => {
		vi.clearAllMocks();
		entityManager = mock<EntityManager>();
		const dataSource = mock<DataSource>({ manager: entityManager });
		repository = new RefreshTokenRepository(dataSource, mock<TransactionRunner>());
	});

	describe('findByToken', () => {
		it('queries RefreshToken scoped to token and clientId', async () => {
			const refreshToken = mock<RefreshToken>({
				token: 'refresh-token-123',
				clientId: 'client-123',
			});
			entityManager.findOne.mockResolvedValueOnce(refreshToken);

			const result = await repository.findByToken('refresh-token-123', 'client-123', ROOT);

			expect(result).toBe(refreshToken);
			expect(entityManager.findOne).toHaveBeenCalledWith(RefreshToken, {
				where: { token: 'refresh-token-123', clientId: 'client-123' },
			});
		});

		it('returns null when no refresh token matches', async () => {
			entityManager.findOne.mockResolvedValueOnce(null);

			const result = await repository.findByToken('refresh-token-123', 'client-123', ROOT);

			expect(result).toBeNull();
		});
	});

	describe('deleteByClientAndUser', () => {
		it('deletes refresh tokens scoped to clientId and userId', async () => {
			entityManager.delete.mockResolvedValueOnce({ raw: [], affected: 1 });

			await repository.deleteByClientAndUser('client-123', 'user-123', ROOT);

			expect(entityManager.delete).toHaveBeenCalledWith(RefreshToken, {
				clientId: 'client-123',
				userId: 'user-123',
			});
		});
	});

	describe('deleteByTokenAndClient', () => {
		it('deletes the refresh token scoped to token and clientId and returns true when a row is deleted', async () => {
			entityManager.delete.mockResolvedValueOnce({ raw: [], affected: 1 });

			const result = await repository.deleteByTokenAndClient(
				'refresh-token-123',
				'client-123',
				ROOT,
			);

			expect(result).toBe(true);
			expect(entityManager.delete).toHaveBeenCalledWith(RefreshToken, {
				token: 'refresh-token-123',
				clientId: 'client-123',
			});
		});

		it.each([0, undefined])('returns false when delete affects %s rows', async (affected) => {
			entityManager.delete.mockResolvedValueOnce({ raw: [], affected });

			const result = await repository.deleteByTokenAndClient(
				'refresh-token-123',
				'client-123',
				ROOT,
			);

			expect(result).toBe(false);
		});
	});

	describe('deleteByUserAndResource', () => {
		it('deletes refresh tokens scoped to userId and resource and returns the affected row count', async () => {
			entityManager.delete.mockResolvedValueOnce({ raw: [], affected: 2 });

			const result = await repository.deleteByUserAndResource(
				'user-123',
				'https://n8n.example/mcp',
				ROOT,
			);

			expect(result).toBe(2);
			expect(entityManager.delete).toHaveBeenCalledWith(RefreshToken, {
				userId: 'user-123',
				resource: 'https://n8n.example/mcp',
			});
		});

		it('returns 0 when delete does not report an affected count', async () => {
			entityManager.delete.mockResolvedValueOnce({ raw: [], affected: undefined });

			const result = await repository.deleteByUserAndResource(
				'user-123',
				'https://n8n.example/mcp',
				ROOT,
			);

			expect(result).toBe(0);
		});
	});

	describe('deleteByResource', () => {
		it('deletes refresh tokens scoped to resource and returns the affected row count', async () => {
			entityManager.delete.mockResolvedValueOnce({ raw: [], affected: 3 });

			const result = await repository.deleteByResource('https://n8n.example/mcp', ROOT);

			expect(result).toBe(3);
			expect(entityManager.delete).toHaveBeenCalledWith(RefreshToken, {
				resource: 'https://n8n.example/mcp',
			});
		});

		it('returns 0 when delete does not report an affected count', async () => {
			entityManager.delete.mockResolvedValueOnce({ raw: [], affected: undefined });

			const result = await repository.deleteByResource('https://n8n.example/mcp', ROOT);

			expect(result).toBe(0);
		});
	});
});
