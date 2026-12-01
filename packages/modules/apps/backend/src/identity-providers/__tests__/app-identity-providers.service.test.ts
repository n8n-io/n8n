import { CreateAppIdentityProviderDto, UpdateAppIdentityProviderDto } from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import { BadRequestError, ConflictError, NotFoundError } from '@n8n/errors';
import type { Cipher } from 'n8n-core';
import * as client from 'openid-client';
import { mock } from 'vitest-mock-extended';

import type { AppAuthService } from '../../auth/app-auth.service';
import type { AppHostService } from '../../serving/app-host.service';
import type { AppIdentityProvider } from '../app-identity-provider.entity';
import type { AppIdentityProviderRepository } from '../app-identity-provider.repository';
import { AppIdentityProvidersService } from '../app-identity-providers.service';

vi.mock('openid-client', () => ({
	discovery: vi.fn(async () => ({})),
	None: vi.fn(),
}));

const providerId = '22222222-2222-4222-8222-222222222222';
const redirectUrl = 'https://n8n.example.net/rest/apps/oidc/callback';

function stored(config: Partial<AppIdentityProvider['config']> = {}): AppIdentityProvider {
	return {
		id: providerId,
		name: 'Google',
		type: 'oidc',
		config: {
			issuer: 'https://accounts.google.com',
			clientId: 'client',
			clientSecretEncrypted: 'enc:old',
			...config,
		},
		createdAt: new Date('2026-10-13T00:00:00.000Z'),
		updatedAt: new Date('2026-10-14T00:00:00.000Z'),
	} as AppIdentityProvider;
}

function setup() {
	const repository = mock<AppIdentityProviderRepository>();
	repository.findById.mockResolvedValue(stored());
	repository.findAppsUsing.mockResolvedValue([]);
	repository.create.mockImplementation(
		async (fields) => ({ ...stored(), ...fields }) as AppIdentityProvider,
	);
	repository.update.mockImplementation(
		async (_id, changes) => ({ ...stored(), ...changes }) as AppIdentityProvider,
	);
	const cipher = mock<Cipher>();
	cipher.encryptV2.mockImplementation(async (value) => `enc:${JSON.stringify(value)}`);
	cipher.decryptV2.mockResolvedValue('old-secret');
	const hosts = mock<AppHostService>();
	hosts.oidcCallbackUrl.mockReturnValue(redirectUrl);
	const auth = mock<AppAuthService>();
	const service = new AppIdentityProvidersService(repository, cipher, hosts, auth, mock<Logger>());
	return { service, repository, auth };
}

const createDto = CreateAppIdentityProviderDto.parse({
	name: 'Google',
	type: 'oidc',
	issuer: 'https://accounts.google.com',
	clientId: 'client',
	clientSecret: 'secret',
});

describe('AppIdentityProvidersService', () => {
	beforeEach(() => vi.clearAllMocks());

	it('lists the providers with their use and the redirect URL', async () => {
		const { service, repository } = setup();
		repository.listWithUsage.mockResolvedValue([{ provider: stored(), usedByAppCount: 2 }]);

		const result = await service.list();

		expect(result).toEqual({
			redirectUrl,
			data: [
				{
					id: providerId,
					name: 'Google',
					type: 'oidc',
					issuer: 'https://accounts.google.com',
					clientId: 'client',
					hasClientSecret: true,
					usedByAppCount: 2,
					createdAt: '2026-10-13T00:00:00.000Z',
					updatedAt: '2026-10-14T00:00:00.000Z',
				},
			],
		});
	});

	it('checks the issuer and stores an encrypted secret on create', async () => {
		const { service, repository } = setup();

		const response = await service.create(createDto);

		expect(client.discovery).toHaveBeenCalledWith(
			new URL('https://accounts.google.com'),
			'client',
			'secret',
		);
		expect(repository.create).toHaveBeenCalledWith({
			name: 'Google',
			type: 'oidc',
			config: {
				issuer: 'https://accounts.google.com',
				clientId: 'client',
				clientSecretEncrypted: 'enc:"secret"',
			},
		});
		expect(response).not.toHaveProperty('clientSecret');
		expect(response.hasClientSecret).toBe(true);
	});

	it('refuses an issuer without OIDC metadata', async () => {
		const { service, repository } = setup();
		vi.mocked(client.discovery).mockRejectedValueOnce(new Error('404'));

		await expect(service.create(createDto)).rejects.toThrow(BadRequestError);
		expect(repository.create).not.toHaveBeenCalled();
	});

	it('renames a provider without a new check and keeps the secret', async () => {
		const { service, repository } = setup();

		await service.update(providerId, UpdateAppIdentityProviderDto.parse({ name: 'Workspace' }));

		expect(client.discovery).not.toHaveBeenCalled();
		expect(repository.update).toHaveBeenCalledWith(providerId, {
			name: 'Workspace',
			config: stored().config,
		});
	});

	it('checks a changed issuer with the stored secret', async () => {
		const { service, repository } = setup();

		await service.update(
			providerId,
			UpdateAppIdentityProviderDto.parse({ issuer: 'https://login.example.com' }),
		);

		expect(client.discovery).toHaveBeenCalledWith(
			new URL('https://login.example.com'),
			'client',
			'old-secret',
		);
		expect(repository.update).toHaveBeenCalledWith(providerId, {
			config: { ...stored().config, issuer: 'https://login.example.com' },
		});
	});

	it('forgets the cached sign-ins of the apps that use an edited provider', async () => {
		const { service, repository, auth } = setup();
		repository.findAppsUsing.mockResolvedValue([
			{ id: 'app-1', name: 'Sales', projectId: 'p' },
			{ id: 'app-2', name: 'Support', projectId: 'p' },
		]);

		const response = await service.update(
			providerId,
			UpdateAppIdentityProviderDto.parse({ clientSecret: 'new-secret' }),
		);

		expect(auth.forgetApp).toHaveBeenCalledWith('app-1');
		expect(auth.forgetApp).toHaveBeenCalledWith('app-2');
		expect(response.usedByAppCount).toBe(2);
	});

	it('refuses to delete a provider that apps use and names them', async () => {
		const { service, repository } = setup();
		repository.findAppsUsing.mockResolvedValue([{ id: 'app-1', name: 'Sales', projectId: 'p' }]);

		const deletion = service.delete(providerId);
		await expect(deletion).rejects.toThrow(ConflictError);
		await expect(deletion).rejects.toThrow('These apps use this sign-in provider: Sales.');
		expect(repository.delete).not.toHaveBeenCalled();
	});

	it('deletes an unused provider', async () => {
		const { service, repository } = setup();
		repository.delete.mockResolvedValue(true);

		await service.delete(providerId);

		expect(repository.delete).toHaveBeenCalledWith(providerId);
	});

	it('treats an ID that is not a UUID as unknown', async () => {
		const { service, repository } = setup();

		await expect(service.get('google')).rejects.toThrow(NotFoundError);
		expect(repository.findById).not.toHaveBeenCalled();
	});
});
