import type { OperationContext, TransactionRunner } from '@n8n/db';
import { MoreThan, type DataSource, type EntityManager } from '@n8n/typeorm';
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

	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe('findByCodeAndClient', () => {
		it('queries AuthorizationCode scoped to code and clientId', async () => {
			const authCode = mock<AuthorizationCode>({
				code: 'code-123',
				clientId: 'client-123',
			});
			entityManager.findOne.mockResolvedValueOnce(authCode);

			const result = await repository.findByCodeAndClient('code-123', 'client-123', ROOT);

			expect(result).toBe(authCode);
			expect(entityManager.findOne).toHaveBeenCalledWith(AuthorizationCode, {
				where: { code: 'code-123', clientId: 'client-123' },
			});
		});

		it('returns null when no authorization code matches', async () => {
			entityManager.findOne.mockResolvedValueOnce(null);

			const result = await repository.findByCodeAndClient('code-123', 'client-123', ROOT);

			expect(result).toBeNull();
		});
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

	describe('removeCode', () => {
		it('removes the authorization code entity', async () => {
			const authCode = mock<AuthorizationCode>({
				code: 'code-123',
				clientId: 'client-123',
			});
			entityManager.remove.mockResolvedValueOnce(authCode);

			await repository.removeCode(authCode, ROOT);

			expect(entityManager.remove).toHaveBeenCalledWith(AuthorizationCode, authCode);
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

		it.each([0, undefined])('returns false when update affects %s rows', async (affected) => {
			entityManager.update.mockResolvedValueOnce({ generatedMaps: [], raw: [], affected });

			const result = await repository.markAsUsed('code-123', ROOT);

			expect(result).toBe(false);
		});
	});

	describe('consumeCode', () => {
		it('marks an unused unexpired authorization code as used and returns true when a row is updated', async () => {
			const now = 1_700_000_000_000;
			vi.spyOn(Date, 'now').mockReturnValue(now);
			entityManager.update.mockResolvedValueOnce({ generatedMaps: [], raw: [], affected: 1 });

			const result = await repository.consumeCode('code-123', ROOT);

			expect(result).toBe(true);
			expect(entityManager.update).toHaveBeenCalledWith(
				AuthorizationCode,
				{ code: 'code-123', used: false, expiresAt: MoreThan(now) },
				{ used: true },
			);
		});

		it.each([0, undefined])('returns false when update affects %s rows', async (affected) => {
			entityManager.update.mockResolvedValueOnce({ generatedMaps: [], raw: [], affected });

			const result = await repository.consumeCode('code-123', ROOT);

			expect(result).toBe(false);
		});
	});

	describe('deleteByClientAndUser', () => {
		it('deletes authorization codes scoped to clientId and userId', async () => {
			entityManager.delete.mockResolvedValueOnce({ raw: [], affected: 1 });

			await repository.deleteByClientAndUser('client-123', 'user-123', ROOT);

			expect(entityManager.delete).toHaveBeenCalledWith(AuthorizationCode, {
				clientId: 'client-123',
				userId: 'user-123',
			});
		});
	});
});
