import type { CreatePromotionProviderDto, UpdatePromotionProviderDto } from '@n8n/api-types';
import { LockService, type Logger } from '@n8n/backend-common';
import type { EventService, Publisher } from '@n8n/backend-services';
import type { OperationContext, User } from '@n8n/db';
import { Container } from '@n8n/di';
import type { SecurityContext } from '@n8n/permissions';
import type { Cipher, InstanceSettings } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import { BadRequestError, ConflictError, LockedError, NotFoundError } from '@n8n/errors';

import type { PromotionProvider } from '../database/entities/promotion-provider.entity';
import type { PromotionEnvironmentRepository } from '../database/repositories/promotion-environment.repository';
import type { PromotionProviderRepository } from '../database/repositories/promotion-provider.repository';
import type { GitHostClients } from '../git-hosts/git-host-clients';
import type { GitHostClient } from '../git-hosts/git-host.types';
import { PromotionCheckoutCleanupService } from '../promotion-checkout-cleanup.service';
import { PromotionEnvironmentLockService } from '../promotion-environment-lock.service';
import { PromotionProvidersService } from '../promotion-providers.service';
import type { PromotionWorkingDirectoryService } from '../promotion-working-directory.service';
import type { PromotionsGitService } from '../promotions-git.service';
import { holdEnvironmentLock } from './utils/environment-lock';

describe('PromotionProvidersService', () => {
	const ctx: OperationContext = { security: mock<SecurityContext>({ subIdentityId: 'login-1' }) };
	const providerRepository = mock<PromotionProviderRepository>();
	const environmentRepository = mock<PromotionEnvironmentRepository>();
	const gitService = mock<PromotionsGitService>();
	const cipher = mock<Cipher>();
	const eventService = mock<EventService>();
	const gitHosts = mock<GitHostClients>();
	const checkoutCleanup = mock<PromotionCheckoutCleanupService>();
	const actor = mock<User>({ id: 'user-1' });

	const service = new PromotionProvidersService(
		providerRepository,
		environmentRepository,
		gitService,
		cipher,
		gitHosts,
		eventService,
		checkoutCleanup,
	);

	const sshProvider = (): PromotionProvider =>
		({
			id: 'prov1',
			name: 'Deploy key',
			type: 'git',
			authType: 'ssh-key',
			config: { schemaVersion: 1, publicKey: 'PUB', keyType: 'rsa' },
			auth: 'enc:{"schemaVersion":1,"privateKey":"PRIV"}',
			createdAt: new Date(),
			updatedAt: new Date(),
		}) as PromotionProvider;

	const tokenProvider = (): PromotionProvider =>
		({
			id: 'prov2',
			name: 'Bot user',
			type: 'git',
			authType: 'token',
			config: { schemaVersion: 1 },
			auth: 'enc:{"schemaVersion":1,"username":"u","password":"p"}',
			createdAt: new Date(),
			updatedAt: new Date(),
		}) as PromotionProvider;

	beforeEach(() => {
		vi.clearAllMocks();
		providerRepository.insertProvider.mockImplementation(async (input) => {
			return {
				...input,
				id: 'new',
				createdAt: new Date(),
				updatedAt: new Date(),
			} as PromotionProvider;
		});
		cipher.encryptV2.mockImplementation(async (value) => `enc:${value as string}`);
		cipher.decryptV2.mockImplementation(async (value) => value.replace(/^enc:/, ''));
		gitService.generateSshKeyPair.mockResolvedValue({ publicKey: 'PUB', privateKey: 'PRIV' });
		providerRepository.updateProviderIfUnchanged.mockResolvedValue(true);
		gitHosts.clientFor.mockReturnValue(mock<GitHostClient>());
		checkoutCleanup.changeHostUrl.mockImplementation(async (_providerId, update) => await update());
	});

	describe('create', () => {
		it('generates a key pair and stores the private key encrypted', async () => {
			const result = await service.create(
				{
					name: 'Deploy key',
					type: 'git',
					auth: { authType: 'ssh-key', keyType: 'ed25519' },
				} as CreatePromotionProviderDto,
				actor,
			);

			expect(gitService.generateSshKeyPair).toHaveBeenCalledWith('ed25519');
			const saved = providerRepository.insertProvider.mock.calls[0][0];
			expect(saved.authType).toBe('ssh-key');
			expect(saved.config).toEqual({ schemaVersion: 1, publicKey: 'PUB', keyType: 'ed25519' });
			expect(saved.auth).toBe('enc:{"schemaVersion":1,"privateKey":"PRIV"}');
			expect(result.publicKey).toBe('PUB');
		});

		it('stores the username and password encrypted', async () => {
			const result = await service.create(
				{
					name: 'Bot user',
					type: 'git',
					auth: { authType: 'token', username: 'u', password: 'p' },
				} as CreatePromotionProviderDto,
				actor,
			);

			expect(gitService.generateSshKeyPair).not.toHaveBeenCalled();
			const saved = providerRepository.insertProvider.mock.calls[0][0];
			expect(saved.config).toEqual({ schemaVersion: 1 });
			expect(saved.auth).toBe('enc:{"schemaVersion":1,"username":"u","password":"p"}');
			expect(result.publicKey).toBeNull();
		});

		it('rejects a password with a newline, which would split the credential helper', async () => {
			await expect(
				service.create(
					{
						name: 'Bot user',
						type: 'git',
						auth: { authType: 'token', username: 'u', password: 'p\nmore' },
					} as CreatePromotionProviderDto,
					actor,
				),
			).rejects.toThrow(BadRequestError);
			expect(providerRepository.insertProvider).not.toHaveBeenCalled();
		});

		it('emits an event with the provider type and no secrets', async () => {
			providerRepository.insertProvider.mockImplementationOnce(
				async (provider) =>
					({
						...provider,
						id: 'prov1',
						createdAt: new Date(),
						updatedAt: new Date(),
					}) as PromotionProvider,
			);

			await service.create(
				{
					name: 'Bot user',
					type: 'git',
					auth: { authType: 'token', username: 'u', password: 'p' },
				} as CreatePromotionProviderDto,
				actor,
				ctx,
			);

			expect(eventService.emit).toHaveBeenCalledWith('promotion-provider-created', {
				user: actor,
				providerId: 'prov1',
				providerName: 'Bot user',
				providerType: 'git',
				authType: 'token',
				outcome: 'success',
				durationMs: expect.any(Number),
				loginId: 'login-1',
			});
		});

		it('emits a failed attempt when the create is rejected', async () => {
			await expect(
				service.create(
					{
						name: 'Bot user',
						type: 'git',
						auth: { authType: 'token', username: 'u', password: 'p\nmore' },
					} as CreatePromotionProviderDto,
					actor,
				),
			).rejects.toThrow(BadRequestError);

			expect(eventService.emit).toHaveBeenCalledWith('promotion-provider-created', {
				user: actor,
				providerType: 'git',
				authType: 'token',
				outcome: 'failed',
				failureKind: 'user',
				durationMs: expect.any(Number),
			});
			expect(providerRepository.insertProvider).not.toHaveBeenCalled();
		});

		it('leaves the stored ciphertext out of the response', async () => {
			const result = await service.create(
				{
					name: 'Bot user',
					type: 'git',
					auth: { authType: 'token', username: 'u', password: 'p' },
				} as CreatePromotionProviderDto,
				actor,
			);

			expect(JSON.stringify(result)).not.toContain('enc:');
			expect(result.provider).not.toHaveProperty('auth');
		});
	});

	describe('update', () => {
		it('rejects an empty update before writing to the repository', async () => {
			await expect(service.update('prov1', {}, actor)).rejects.toThrow(
				'At least one field is required',
			);
			expect(providerRepository.updateProvider).not.toHaveBeenCalled();
		});

		it('keeps the stored credentials when the request has no auth', async () => {
			providerRepository.findById.mockResolvedValue(sshProvider());

			await service.update('prov1', { name: 'renamed' } as UpdatePromotionProviderDto, actor);

			expect(gitService.generateSshKeyPair).not.toHaveBeenCalled();
			expect(providerRepository.updateProvider).toHaveBeenCalledWith(
				'prov1',
				{
					name: 'renamed',
				},
				{},
			);
			expect(providerRepository.updateProviderIfUnchanged).not.toHaveBeenCalled();
		});

		it('rotates a key without changing its algorithm', async () => {
			providerRepository.findById.mockResolvedValue(sshProvider());

			await service.update(
				'prov1',
				{ auth: { authType: 'ssh-key' } } as UpdatePromotionProviderDto,
				actor,
			);

			expect(gitService.generateSshKeyPair).toHaveBeenCalledWith('rsa');
			const [, expected, changes] = providerRepository.updateProviderIfUnchanged.mock.calls[0];
			expect(expected).toEqual({ config: sshProvider().config, auth: sshProvider().auth });
			expect(changes.config).toEqual({ schemaVersion: 1, publicKey: 'PUB', keyType: 'rsa' });
			expect(changes.auth).toBe('enc:{"schemaVersion":1,"privateKey":"PRIV"}');
		});

		it('emits the changed field names and the updated provider name', async () => {
			providerRepository.findById
				.mockResolvedValueOnce(sshProvider())
				.mockResolvedValueOnce({ ...sshProvider(), name: 'renamed' });

			await service.update(
				'prov1',
				{ name: 'renamed', auth: { authType: 'ssh-key' } } as UpdatePromotionProviderDto,
				actor,
				ctx,
			);

			expect(eventService.emit).toHaveBeenCalledWith('promotion-provider-updated', {
				user: actor,
				providerId: 'prov1',
				providerName: 'renamed',
				providerType: 'git',
				authType: 'ssh-key',
				changedFields: ['name', 'auth'],
				outcome: 'success',
				durationMs: expect.any(Number),
				loginId: 'login-1',
			});
		});

		it('emits a failed attempt when the provider is gone after a name-only update', async () => {
			providerRepository.findById.mockResolvedValueOnce(sshProvider()).mockResolvedValueOnce(null);

			await expect(
				service.update('prov1', { name: 'renamed' } as UpdatePromotionProviderDto, actor),
			).rejects.toThrow(NotFoundError);

			expect(eventService.emit).toHaveBeenCalledWith(
				'promotion-provider-updated',
				expect.objectContaining({ outcome: 'failed', failureKind: 'user' }),
			);
		});

		it('emits a failed attempt when the update loses a race', async () => {
			providerRepository.findById.mockResolvedValue(sshProvider());
			providerRepository.updateProviderIfUnchanged.mockResolvedValueOnce(false);

			await expect(
				service.update(
					'prov1',
					{ auth: { authType: 'ssh-key' } } as UpdatePromotionProviderDto,
					actor,
				),
			).rejects.toThrow(ConflictError);

			expect(eventService.emit).toHaveBeenCalledWith(
				'promotion-provider-updated',
				expect.objectContaining({
					changedFields: ['auth'],
					outcome: 'failed',
					failureKind: 'user',
				}),
			);
		});

		it('emits no event for an unknown provider', async () => {
			providerRepository.findById.mockResolvedValue(null);

			await expect(
				service.update('missing', { name: 'x' } as UpdatePromotionProviderDto, actor),
			).rejects.toThrow(NotFoundError);
			expect(eventService.emit).not.toHaveBeenCalled();
		});
	});

	describe('checkout reset on update', () => {
		const gitlabProvider = (): PromotionProvider =>
			({
				id: 'prov3',
				name: 'GitLab',
				type: 'gitlab',
				authType: 'token',
				config: { schemaVersion: 1, baseUrl: 'https://gitlab.example.com' },
				auth: 'enc:{"schemaVersion":1,"username":"oauth2","password":"old"}',
				createdAt: new Date(),
				updatedAt: new Date(),
			}) as PromotionProvider;

		const tokenAuth = { authType: 'token', password: 'new' } as const;

		beforeEach(() => {
			providerRepository.findById.mockResolvedValue(gitlabProvider());
		});

		const changeHostUrl = async () =>
			await service.update(
				'prov3',
				{
					config: { schemaVersion: 1, baseUrl: 'https://gitlab.other.example.com' },
					auth: tokenAuth,
				},
				actor,
			);

		it('writes the provider through the checkout cleanup after the host URL changes', async () => {
			await changeHostUrl();

			expect(checkoutCleanup.changeHostUrl).toHaveBeenCalledWith('prov3', expect.any(Function));
			expect(checkoutCleanup.changeHostUrl.mock.invocationCallOrder[0]).toBeLessThan(
				providerRepository.updateProviderIfUnchanged.mock.invocationCallOrder[0],
			);
		});

		it.each<{ change: string; input: UpdatePromotionProviderDto }>([
			{ change: 'only the name changes', input: { name: 'Renamed' } },
			{ change: 'only the credentials change', input: { auth: tokenAuth } },
			{
				change: 'the request sends the current host URL again',
				input: {
					config: { schemaVersion: 1, baseUrl: 'https://gitlab.example.com/' },
					auth: tokenAuth,
				},
			},
		])('resets no checkout when $change', async ({ input }) => {
			await service.update('prov3', input, actor);

			expect(checkoutCleanup.changeHostUrl).not.toHaveBeenCalled();
		});

		it('fails when the update loses a race', async () => {
			providerRepository.updateProviderIfUnchanged.mockResolvedValueOnce(false);

			await expect(changeHostUrl()).rejects.toThrow(ConflictError);
		});

		describe('with the environment lock', () => {
			const ENVIRONMENT_IDS = [
				'0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b',
				'0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c',
			];
			const logger = mock<Logger>();
			const workingDirectory = mock<PromotionWorkingDirectoryService>();
			const environmentLock = new PromotionEnvironmentLockService(Container.get(LockService));
			const lockedService = new PromotionProvidersService(
				providerRepository,
				environmentRepository,
				gitService,
				cipher,
				gitHosts,
				eventService,
				new PromotionCheckoutCleanupService(
					workingDirectory,
					environmentRepository,
					environmentLock,
					logger,
					mock<Publisher>(),
					mock<InstanceSettings>({ isMultiMain: false }),
				),
			);

			const holdLock = async (environmentId: string) =>
				await holdEnvironmentLock(environmentLock, environmentId);

			const isLockFree = async (environmentId: string) =>
				await environmentLock.run(environmentId, async () => true).catch(() => false);

			const hostClient = mock<GitHostClient>();

			beforeEach(() => {
				logger.scoped.mockReturnValue(logger);
				workingDirectory.resetCheckout.mockResolvedValue([]);
				gitHosts.clientFor.mockReturnValue(hostClient);
				environmentRepository.findIdsWithRepositoryPathByProvider.mockResolvedValue(
					ENVIRONMENT_IDS,
				);
			});

			const changeHostUrlWithLock = async () =>
				await lockedService.update(
					'prov3',
					{
						config: { schemaVersion: 1, baseUrl: 'https://gitlab.other.example.com' },
						auth: tokenAuth,
					},
					actor,
				);

			it('checks host access first, then writes while it holds one lock for each affected environment', async () => {
				const run = vi.spyOn(environmentLock, 'run');
				providerRepository.updateProviderIfUnchanged.mockImplementation(async () => {
					expect(await isLockFree(ENVIRONMENT_IDS[0])).toBe(false);
					expect(await isLockFree(ENVIRONMENT_IDS[1])).toBe(false);
					return true;
				});

				await changeHostUrlWithLock();

				expect(run.mock.calls.slice(0, 2).map(([id]) => id)).toEqual(ENVIRONMENT_IDS);
				expect(hostClient.validateAccess.mock.invocationCallOrder[0]).toBeLessThan(
					run.mock.invocationCallOrder[0],
				);
				expect(workingDirectory.resetCheckout).toHaveBeenCalledTimes(2);
			});

			it('fails with 423, releases the locks it holds, and writes nothing when one environment is busy', async () => {
				const release = await holdLock(ENVIRONMENT_IDS[1]);

				await expect(changeHostUrlWithLock()).rejects.toThrow(LockedError);

				expect(providerRepository.updateProviderIfUnchanged).not.toHaveBeenCalled();
				expect(workingDirectory.resetCheckout).not.toHaveBeenCalled();
				expect(await isLockFree(ENVIRONMENT_IDS[0])).toBe(true);
				expect(eventService.emit).toHaveBeenCalledWith(
					'promotion-provider-updated',
					expect.objectContaining({ outcome: 'failed', failureKind: 'busy' }),
				);
				await release();
			});
		});
	});

	describe('list', () => {
		it('forwards pagination options and returns provider summaries without config or auth', async () => {
			const provider = sshProvider();
			providerRepository.listProviders.mockResolvedValue({ count: 7, data: [provider] });

			const result = await service.list(10, 25);

			expect(providerRepository.listProviders).toHaveBeenCalledWith({ offset: 10, limit: 25 }, {});
			expect(result).toEqual({
				count: 7,
				data: [
					{
						id: 'prov1',
						name: 'Deploy key',
						type: 'git',
						authType: 'ssh-key',
						createdAt: provider.createdAt.toISOString(),
						updatedAt: provider.updatedAt.toISOString(),
					},
				],
			});
			expect(result.data[0]).not.toHaveProperty('config');
			expect(result.data[0]).not.toHaveProperty('auth');
		});
	});

	describe('delete', () => {
		it('emits an event after it deletes an unused provider', async () => {
			providerRepository.findById.mockResolvedValue({
				...tokenProvider(),
				type: 'gitlab',
				config: { schemaVersion: 1, baseUrl: 'https://gitlab.example.com' },
			});
			environmentRepository.countByProviderId.mockResolvedValue(0);
			providerRepository.deleteProvider.mockResolvedValue(true);

			await service.delete('prov2', actor, ctx);

			expect(environmentRepository.countByProviderId).toHaveBeenCalledWith('prov2', {});
			expect(eventService.emit).toHaveBeenCalledWith('promotion-provider-deleted', {
				user: actor,
				providerId: 'prov2',
				providerName: 'Bot user',
				providerType: 'gitlab',
				authType: 'token',
				hostBaseUrl: 'https://gitlab.example.com',
				loginId: 'login-1',
			});
		});

		it('emits no event when a concurrent request already deleted the provider', async () => {
			providerRepository.findById.mockResolvedValue(sshProvider());
			environmentRepository.countByProviderId.mockResolvedValue(0);
			providerRepository.deleteProvider.mockResolvedValue(false);

			await service.delete('prov1', actor);

			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it('emits no event for a provider that an environment uses', async () => {
			providerRepository.findById.mockResolvedValue(sshProvider());
			environmentRepository.countByProviderId.mockResolvedValue(1);

			await expect(service.delete('prov1', actor)).rejects.toThrow(ConflictError);

			expect(environmentRepository.countByProviderId).toHaveBeenCalledWith('prov1', {});
			expect(providerRepository.deleteProvider).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});
	});

	describe('decryptCredentials', () => {
		it('reads a stored ssh-key payload', async () => {
			const provider = sshProvider();

			await expect(service.decryptCredentials(provider)).resolves.toEqual({
				authType: 'ssh-key',
				privateKey: 'PRIV',
			});
		});

		it('reads a stored username and password payload', async () => {
			const provider = tokenProvider();

			await expect(service.decryptCredentials(provider)).resolves.toEqual({
				authType: 'token',
				username: 'u',
				password: 'p',
			});
		});

		it('rejects a stored payload version it cannot read', async () => {
			const provider = sshProvider();
			provider.auth = 'enc:{"schemaVersion":2,"privateKey":"PRIV"}';

			await expect(service.decryptCredentials(provider)).rejects.toThrow(BadRequestError);
		});

		it('reports a decryption failure with credential replacement instructions', async () => {
			cipher.decryptV2.mockRejectedValueOnce(new Error('Cannot decrypt'));

			const result = service.decryptCredentials(tokenProvider());
			await expect(result).rejects.toThrow(BadRequestError);
			await expect(result).rejects.toThrow(
				'The stored provider credentials cannot be read. Update the provider to replace them.',
			);
		});

		it('reports malformed stored JSON with credential replacement instructions', async () => {
			cipher.decryptV2.mockResolvedValueOnce('invalid JSON');

			const result = service.decryptCredentials(tokenProvider());
			await expect(result).rejects.toThrow(BadRequestError);
			await expect(result).rejects.toThrow(
				'The stored provider credentials cannot be read. Update the provider to replace them.',
			);
		});

		it('rejects a stored payload that does not match the auth type', async () => {
			const provider = sshProvider();
			provider.auth = 'enc:{"schemaVersion":1,"username":"u","password":"p"}';

			await expect(service.decryptCredentials(provider)).rejects.toThrow(BadRequestError);
		});
	});
});
