import type { OperationContext, TransactionRunner } from '@n8n/db';
import type { DataSource, EntityManager } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import { AuthorizationCode } from '../database/entities/oauth-authorization-code.entity';
import { AuthorizationCodeRepository } from '../database/repositories/oauth-authorization-code.repository';

const ROOT: OperationContext = {};

const createFixture = () => {
	const entityManager = mock<EntityManager>();
	const dataSource = mock<DataSource>({ manager: entityManager });
	const repository = new AuthorizationCodeRepository(dataSource, mock<TransactionRunner>());

	return { repository, entityManager };
};

describe('AuthorizationCodeRepository', () => {
	describe('findUnusedByCodeAndClient', () => {
		it('queries only unused authorization codes for the given code and client', async () => {
			const { repository, entityManager } = createFixture();
			const record = mock<AuthorizationCode>({
				code: 'code-123',
				clientId: 'client-456',
				used: false,
			});
			entityManager.findOne.mockResolvedValueOnce(record).mockResolvedValueOnce(null);

			await expect(
				repository.findUnusedByCodeAndClient('code-123', 'client-456', ROOT),
			).resolves.toBe(record);
			await expect(
				repository.findUnusedByCodeAndClient('used-code', 'client-456', ROOT),
			).resolves.toBeNull();

			expect(entityManager.findOne).toHaveBeenNthCalledWith(1, AuthorizationCode, {
				where: { code: 'code-123', clientId: 'client-456', used: false },
			});
			expect(entityManager.findOne).toHaveBeenNthCalledWith(2, AuthorizationCode, {
				where: { code: 'used-code', clientId: 'client-456', used: false },
			});
		});
	});

	describe('markAsUsed', () => {
		it('marks an unused code as used and returns whether a row was updated', async () => {
			const { repository, entityManager } = createFixture();
			entityManager.update
				.mockResolvedValueOnce({ generatedMaps: [], raw: [], affected: 1 })
				.mockResolvedValueOnce({ generatedMaps: [], raw: [], affected: 0 })
				.mockResolvedValueOnce({ generatedMaps: [], raw: [], affected: undefined });

			await expect(repository.markAsUsed('code-123', ROOT)).resolves.toBe(true);
			await expect(repository.markAsUsed('code-123', ROOT)).resolves.toBe(false);
			await expect(repository.markAsUsed('missing-code', ROOT)).resolves.toBe(false);

			expect(entityManager.update).toHaveBeenNthCalledWith(
				1,
				AuthorizationCode,
				{ code: 'code-123', used: false },
				{ used: true },
			);
			expect(entityManager.update).toHaveBeenNthCalledWith(
				2,
				AuthorizationCode,
				{ code: 'code-123', used: false },
				{ used: true },
			);
			expect(entityManager.update).toHaveBeenNthCalledWith(
				3,
				AuthorizationCode,
				{ code: 'missing-code', used: false },
				{ used: true },
			);
		});
	});
});
