import type { OperationContext, TransactionRunner } from '@n8n/db';
import type { DataSource, EntityManager } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import { AuthorizationCode } from '../database/entities/oauth-authorization-code.entity';
import { AuthorizationCodeRepository } from '../database/repositories/oauth-authorization-code.repository';

const ROOT: OperationContext = {};

describe('AuthorizationCodeRepository', () => {
	let entityManager: ReturnType<typeof mock<EntityManager>>;
	let repository: AuthorizationCodeRepository;

	beforeEach(() => {
		vi.clearAllMocks();
		entityManager = mock<EntityManager>();
		const dataSource = mock<DataSource>({ manager: entityManager });
		repository = new AuthorizationCodeRepository(dataSource, mock<TransactionRunner>());
	});

	describe('findUnusedByCodeAndClient', () => {
		it('queries AuthorizationCode scoped to code, clientId, and unused state', async () => {
			const authCode = mock<AuthorizationCode>({
				code: 'code-123',
				clientId: 'client-123',
				used: false,
			});
			entityManager.findOne.mockResolvedValueOnce(authCode);

			const result = await repository.findUnusedByCodeAndClient('code-123', 'client-123', ROOT);

			expect(result).toBe(authCode);
			expect(entityManager.findOne).toHaveBeenCalledWith(AuthorizationCode, {
				where: { code: 'code-123', clientId: 'client-123', used: false },
			});
		});

		it('returns null when no unused authorization code matches', async () => {
			entityManager.findOne.mockResolvedValueOnce(null);

			const result = await repository.findUnusedByCodeAndClient('code-123', 'client-123', ROOT);

			expect(result).toBeNull();
		});
	});

	describe('markAsUsed', () => {
		it('marks an unused authorization code as used and returns true when a row is updated', async () => {
			entityManager.update.mockResolvedValueOnce({ generatedMaps: [], raw: [], affected: 1 });

			const result = await repository.markAsUsed('code-123', ROOT);

			expect(result).toBe(true);
			expect(entityManager.update).toHaveBeenCalledWith(
				AuthorizationCode,
				{ code: 'code-123', used: false },
				{ used: true },
			);
		});

		it.each([0, undefined])(
			'returns false when update affects %s rows',
			async (affected) => {
				entityManager.update.mockResolvedValueOnce({ generatedMaps: [], raw: [], affected });

				const result = await repository.markAsUsed('code-123', ROOT);

				expect(result).toBe(false);
			},
		);
	});
});
