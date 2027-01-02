import type { Logger } from '@n8n/backend-common';
import type { ApiKey, ApiKeyRepository, User } from '@n8n/db';
import { GLOBAL_MEMBER_ROLE, ServiceAccount, ServiceAccountDetails } from '@n8n/db';
import { hasGlobalScope } from '@n8n/permissions';
import type { SelectQueryBuilder } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import { BadRequestError, NotFoundError } from '@n8n/errors';
import type { UserManagementMailer } from '@/user-management/email';

import type { JwtService } from '@n8n/backend-services';
import { PublicApiKeyService } from '../public-api-key.service';

vi.mock('@n8n/permissions', async () => ({
	...(await vi.importActual<typeof import('@n8n/permissions')>('@n8n/permissions')),
	hasGlobalScope: vi.fn(),
}));

describe('PublicApiKeyService', () => {
	const apiKeyRepository = mock<ApiKeyRepository>();
	const jwtService = mock<JwtService>();
	const mailer = mock<UserManagementMailer>();
	const logger = mock<Logger>();

	const service = new PublicApiKeyService(apiKeyRepository, jwtService, mailer, logger);

	const hasGlobalScopeMock = vi.mocked(hasGlobalScope);

	beforeEach(() => {
		vi.clearAllMocks();
		mailer.notifyApiKeyRevoked.mockResolvedValue({ emailSent: true });
	});

	describe('getRedactedApiKeys', () => {
		it('shows a service account owner by its name with no last name and an empty email', async () => {
			hasGlobalScopeMock.mockReturnValue(false);
			const serviceAccount = Object.assign(new ServiceAccount(), {
				id: 'sa-1',
				role: GLOBAL_MEMBER_ROLE,
				details: Object.assign(new ServiceAccountDetails(), { name: 'Deploy bot' }),
			});
			const apiKey = Object.assign(mock<ApiKey>(), {
				id: 'key-1',
				label: 'Deploy key',
				apiKey: 'n8n_api_xxxxxxxaaa5',
				userId: 'sa-1',
				user: serviceAccount,
			});
			const qb = mock<SelectQueryBuilder<ApiKey>>();
			qb.leftJoinAndSelect.mockReturnValue(qb);
			qb.setFindOptions.mockReturnValue(qb);
			qb.getManyAndCount.mockResolvedValue([[apiKey], 1]);
			apiKeyRepository.createQueryBuilder.mockReturnValue(qb);

			const result = await service.getRedactedApiKeys(serviceAccount);

			expect(result.items[0].owner).toEqual({
				id: 'sa-1',
				firstName: 'Deploy bot',
				lastName: null,
				email: '',
			});
		});
	});

	describe('deleteApiKey', () => {
		const apiKey = Object.assign(mock<ApiKey>(), {
			id: 'key-1',
			userId: 'owner-1',
			user: mock<User>({ id: 'owner-1' }),
		});

		const owner = mock<User>({ id: 'owner-1' });
		const admin = mock<User>({ id: 'admin-1' });

		it('does not send an email when the owner deletes their own key', async () => {
			hasGlobalScopeMock.mockReturnValue(false);
			apiKeyRepository.findOne.mockResolvedValue(apiKey);
			apiKeyRepository.delete.mockResolvedValue({ affected: 1, raw: [] });

			const result = await service.deleteApiKey(owner, 'key-1');

			expect(result).toEqual({ isOwn: true });
			expect(mailer.notifyApiKeyRevoked).not.toHaveBeenCalled();
		});

		it('delegates the revocation email to the mailer when an admin revokes another user’s key', async () => {
			hasGlobalScopeMock.mockReturnValue(true);
			apiKeyRepository.findOne.mockResolvedValue(apiKey);
			apiKeyRepository.delete.mockResolvedValue({ affected: 1, raw: [] });

			const result = await service.deleteApiKey(admin, 'key-1');

			expect(result).toEqual({ isOwn: false });
			expect(mailer.notifyApiKeyRevoked).toHaveBeenCalledWith({ apiKey, revoker: admin });
		});

		it('logs and swallows when the revocation email fails to send', async () => {
			hasGlobalScopeMock.mockReturnValue(true);
			apiKeyRepository.findOne.mockResolvedValue(apiKey);
			apiKeyRepository.delete.mockResolvedValue({ affected: 1, raw: [] });
			mailer.notifyApiKeyRevoked.mockRejectedValueOnce(new Error('smtp down'));

			const result = await service.deleteApiKey(admin, 'key-1');

			expect(result).toEqual({ isOwn: false });
			// Flush microtasks so the fire-and-forget catch has a chance to run.
			await new Promise(setImmediate);
			expect(logger.error).toHaveBeenCalledWith(
				'Failed to send API key revocation email',
				expect.objectContaining({
					apiKeyId: 'key-1',
					ownerId: 'owner-1',
					error: 'smtp down',
				}),
			);
		});

		it('throws NotFoundError when the API key does not exist', async () => {
			hasGlobalScopeMock.mockReturnValue(false);
			apiKeyRepository.findOne.mockResolvedValue(null);

			await expect(service.deleteApiKey(owner, 'missing')).rejects.toThrow(NotFoundError);
			expect(mailer.notifyApiKeyRevoked).not.toHaveBeenCalled();
		});
	});

	describe('rotateApiKey', () => {
		const owner = mock<User>({ id: 'owner-1' });

		it('re-issues the token in place, preserving expiry and resetting lastUsedAt', async () => {
			const futureExp = Math.floor(Date.now() / 1000) + 3600;
			const existingKey = Object.assign(mock<ApiKey>(), {
				id: 'key-1',
				userId: 'owner-1',
				apiKey: 'old-token',
				lastUsedAt: new Date(),
			});

			apiKeyRepository.findOne.mockResolvedValue(existingKey);
			jwtService.decodeUnverified.mockReturnValue({ exp: futureExp });
			jwtService.sign.mockReturnValue('new-token');

			const result = await service.rotateApiKey(owner, 'key-1');

			expect(jwtService.sign).toHaveBeenCalledWith(
				'publicApiKey',
				expect.objectContaining({ sub: 'owner-1' }),
				expect.objectContaining({ expiresIn: expect.any(Number) }),
			);
			// Update is scoped to the owner, mirroring updateApiKeyForUser.
			expect(apiKeyRepository.update).toHaveBeenCalledWith(
				{ id: 'key-1', userId: 'owner-1' },
				{ apiKey: 'new-token', lastUsedAt: null },
			);
			// The loaded entity is mutated and returned — no extra re-read query.
			expect(apiKeyRepository.findOneByOrFail).not.toHaveBeenCalled();
			expect(result).toBe(existingKey);
			expect(result.apiKey).toBe('new-token');
			expect(result.lastUsedAt).toBeNull();
		});

		it('throws NotFoundError for a missing or non-owned key', async () => {
			apiKeyRepository.findOne.mockResolvedValue(null);

			await expect(service.rotateApiKey(owner, 'missing')).rejects.toThrow(NotFoundError);
			expect(apiKeyRepository.update).not.toHaveBeenCalled();
		});

		it('throws BadRequestError and leaves the token untouched when the key is expired', async () => {
			const pastExp = Math.floor(Date.now() / 1000) - 3600;
			apiKeyRepository.findOne.mockResolvedValue(
				Object.assign(mock<ApiKey>(), { id: 'key-1', userId: 'owner-1', apiKey: 'old-token' }),
			);
			jwtService.decodeUnverified.mockReturnValue({ exp: pastExp });

			await expect(service.rotateApiKey(owner, 'key-1')).rejects.toThrow(BadRequestError);
			expect(apiKeyRepository.update).not.toHaveBeenCalled();
		});
	});

	describe('createPublicApiKeyForUser', () => {
		const user = mock<User>({ id: 'user-1' });
		const now = new Date('2026-01-01T00:00:00.000Z');
		const nowInSeconds = now.getTime() / 1000;

		beforeEach(() => {
			vi.setSystemTime(now);
			jwtService.sign.mockReturnValue('new-token');
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it('signs a token without expiry when expiresAt is null', async () => {
			await service.createPublicApiKeyForUser(user, {
				label: 'My API Key',
				expiresAt: null,
				scopes: ['workflow:create'],
			});

			expect(jwtService.sign).toHaveBeenCalledWith(
				'publicApiKey',
				expect.objectContaining({ sub: 'user-1' }),
				{},
			);
		});

		it('signs an expired token when expiresAt is 0', async () => {
			await service.createPublicApiKeyForUser(user, {
				label: 'My API Key',
				expiresAt: 0,
				scopes: ['workflow:create'],
			});

			expect(jwtService.sign).toHaveBeenCalledWith(
				'publicApiKey',
				expect.objectContaining({ sub: 'user-1' }),
				{ expiresIn: -nowInSeconds },
			);
		});
	});
});
