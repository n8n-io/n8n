import type { OperationContext, TransactionRunner } from '@n8n/db';
import { MoreThan, type DataSource, type EntityManager } from '@n8n/typeorm';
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
	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe('findByCodeAndClient', () => {
		it('scopes lookup to authorization code and client', async () => {
			const { repository, entityManager } = createFixture();
			const record = mock<AuthorizationCode>({
				code: 'code-123',
				clientId: 'client-456',
			});
			entityManager.findOne.mockResolvedValueOnce(record).mockResolvedValueOnce(null);

			await expect(repository.findByCodeAndClient('code-123', 'client-456', ROOT)).resolves.toBe(
				record,
			);
			await expect(
				repository.findByCodeAndClient('code-123', 'other-client', ROOT),
			).resolves.toBeNull();

			expect(entityManager.findOne).toHaveBeenNthCalledWith(1, AuthorizationCode, {
				where: { code: 'code-123', clientId: 'client-456' },
			});
			expect(entityManager.findOne).toHaveBeenNthCalledWith(2, AuthorizationCode, {
				where: { code: 'code-123', clientId: 'other-client' },
			});
		});
	});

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

	describe('removeCode', () => {
		it('removes the authorization code entity', async () => {
			const { repository, entityManager } = createFixture();
			const record = mock<AuthorizationCode>({
				code: 'code-123',
				clientId: 'client-456',
			});

			await repository.removeCode(record, ROOT);

			expect(entityManager.remove).toHaveBeenCalledTimes(1);
			expect(entityManager.remove).toHaveBeenCalledWith(AuthorizationCode, record);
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

	describe('consumeCode', () => {
		it('marks an unused, unexpired code as used and returns whether a row was updated', async () => {
			const now = 1_700_000_000_000;
			vi.spyOn(Date, 'now').mockReturnValue(now);

			const { repository, entityManager } = createFixture();
			entityManager.update
				.mockResolvedValueOnce({ generatedMaps: [], raw: [], affected: 1 })
				.mockResolvedValueOnce({ generatedMaps: [], raw: [], affected: 0 })
				.mockResolvedValueOnce({ generatedMaps: [], raw: [], affected: undefined });

			await expect(repository.consumeCode('code-123', ROOT)).resolves.toBe(true);
			await expect(repository.consumeCode('expired-or-used-code', ROOT)).resolves.toBe(false);
			await expect(repository.consumeCode('missing-code', ROOT)).resolves.toBe(false);

			expect(entityManager.update).toHaveBeenNthCalledWith(
				1,
				AuthorizationCode,
				{ code: 'code-123', used: false, expiresAt: MoreThan(now) },
				{ used: true },
			);
			expect(entityManager.update).toHaveBeenNthCalledWith(
				2,
				AuthorizationCode,
				{ code: 'expired-or-used-code', used: false, expiresAt: MoreThan(now) },
				{ used: true },
			);
			expect(entityManager.update).toHaveBeenNthCalledWith(
				3,
				AuthorizationCode,
				{ code: 'missing-code', used: false, expiresAt: MoreThan(now) },
				{ used: true },
			);
		});
	});

	describe('deleteByClientAndUser', () => {
		it('scopes deletion to client and user', async () => {
			const { repository, entityManager } = createFixture();
			entityManager.delete.mockResolvedValueOnce({ raw: [], affected: 1 });

			await repository.deleteByClientAndUser('client-456', 'user-789', ROOT);

			expect(entityManager.delete).toHaveBeenCalledTimes(1);
			expect(entityManager.delete).toHaveBeenCalledWith(AuthorizationCode, {
				clientId: 'client-456',
				userId: 'user-789',
			});
		});
	});
});
