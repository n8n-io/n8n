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

		it.each([0, undefined])(
			'returns false when delete affects %s rows',
			async (affected) => {
				entityManager.delete.mockResolvedValueOnce({ raw: [], affected });

				const result = await repository.deleteByTokenAndClient(
					'access-token-123',
					'client-123',
					ROOT,
				);

				expect(result).toBe(false);
			},
		);
	});
});
