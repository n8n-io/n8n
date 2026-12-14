import type { Mocked } from 'vitest';
import type { SamlPreferences } from '@n8n/api-types';
import type { ModuleRegistry } from '@n8n/backend-common';
import { mockInstance, mockLogger } from '@n8n/backend-test-utils';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';

import { TrustedSourceDbStore } from '@/modules/inbound-auth-core/trusted-source.store';

import { SamlTrustedSourceSyncService } from '../saml-trusted-source-sync.service';

const ISSUER = 'https://idp.example.com';
const METADATA = `<md:EntityDescriptor entityID="${ISSUER}"/>`;

/** The settings as the SAML service holds them in memory after a load. */
const settings = (overrides: Partial<SamlPreferences> = {}): SamlPreferences => ({
	mapping: {
		email: 'mail',
		firstName: 'givenName',
		lastName: 'sn',
		userPrincipalName: 'upn',
	},
	metadata: METADATA,
	metadataUrl: '',
	ignoreSSL: false,
	loginBinding: 'redirect',
	acsBinding: 'post',
	authnRequestsSigned: false,
	loginEnabled: true,
	loginLabel: 'Company login',
	wantAssertionsSigned: true,
	wantMessageSigned: true,
	relayState: 'https://n8n.example.com',
	signatureConfig: {
		prefix: 'ds',
		location: { reference: '/samlp:Response/saml:Issuer', action: 'after' },
	},
	...overrides,
});

/** What the store gets for `settings()`. */
const SAVED_LOGIN = {
	name: 'SSO (SAML)',
	issuer: ISSUER,
	protocol: 'saml',
	config: {
		version: 3,
		authentication: { type: 'saml' },
		surfaces: { 'sso-login': {} },
		'sso-login': {
			saml: {
				enabled: true,
				loginLabel: 'Company login',
				emailVerifiedRequired: undefined,
				relayState: 'https://n8n.example.com',
				mapping: {
					email: 'mail',
					firstName: 'givenName',
					lastName: 'sn',
					userPrincipalName: 'upn',
				},
				metadata: METADATA,
				metadataUrl: undefined,
				ignoreSSL: false,
				loginBinding: 'redirect',
				acsBinding: 'post',
				authnRequestsSigned: false,
				wantAssertionsSigned: true,
				wantMessageSigned: true,
				signatureConfig: {
					prefix: 'ds',
					location: { reference: '/samlp:Response/saml:Issuer', action: 'after' },
				},
				signingCertificate: undefined,
				signingPrivateKey: undefined,
			},
		},
	},
};

describe('SamlTrustedSourceSyncService', () => {
	const logger = mockLogger();
	const moduleRegistry = mock<ModuleRegistry>();
	const entityIdOf = vi.fn<(metadata: string) => Promise<string>>();
	let store: Mocked<TrustedSourceDbStore>;
	let sync: SamlTrustedSourceSyncService;

	beforeEach(() => {
		vi.resetAllMocks();
		Container.reset();
		moduleRegistry.isActive.mockReturnValue(true);
		store = mockInstance(TrustedSourceDbStore);
		store.saveSsoLogin.mockResolvedValue({ id: 'source-1', issuer: ISSUER });
		store.removeSsoLogin.mockResolvedValue([]);
		entityIdOf.mockResolvedValue(ISSUER);
		sync = new SamlTrustedSourceSyncService(logger, moduleRegistry);
	});

	describe('store', () => {
		it('stores the SAML login under the entity ID of the identity provider', async () => {
			await sync.store({ settings: settings(), entityIdOf });

			expect(entityIdOf).toHaveBeenCalledWith(METADATA);
			expect(store.saveSsoLogin).toHaveBeenCalledWith(SAVED_LOGIN);
			expect(store.removeSsoLogin).not.toHaveBeenCalled();
		});

		it('removes the SAML login when the settings have no metadata', async () => {
			await sync.store({ settings: settings({ metadata: '', loginEnabled: false }), entityIdOf });

			expect(store.removeSsoLogin).toHaveBeenCalledWith('saml');
			expect(store.saveSsoLogin).not.toHaveBeenCalled();
			expect(entityIdOf).not.toHaveBeenCalled();
		});

		it('logs a failed write and does not fail the save', async () => {
			const error = new Error('the issuer belongs to another source');
			store.saveSsoLogin.mockRejectedValue(error);

			await expect(sync.store({ settings: settings(), entityIdOf })).resolves.toBeUndefined();

			expect(logger.error).toHaveBeenCalledWith(
				'Could not store the SAML settings as a trusted source',
				{ issuer: ISSUER, error },
			);
		});

		it('logs an entity ID that cannot be read and does not fail the save', async () => {
			const error = new Error('Samlify is not initialized');
			entityIdOf.mockRejectedValue(error);

			await expect(sync.store({ settings: settings(), entityIdOf })).resolves.toBeUndefined();

			expect(logger.error).toHaveBeenCalledWith(
				'Could not store the SAML settings as a trusted source',
				{ issuer: undefined, error },
			);
			expect(store.saveSsoLogin).not.toHaveBeenCalled();
			expect(store.removeSsoLogin).not.toHaveBeenCalled();
		});

		it('warns and writes nothing when the inbound-auth-core module is not active', async () => {
			moduleRegistry.isActive.mockReturnValue(false);

			await sync.store({ settings: settings(), entityIdOf });

			expect(logger.warn).toHaveBeenCalledWith(
				'The SAML settings are not stored as a trusted source: the inbound-auth-core module is not active',
			);
			expect(entityIdOf).not.toHaveBeenCalled();
			expect(store.saveSsoLogin).not.toHaveBeenCalled();
			expect(store.removeSsoLogin).not.toHaveBeenCalled();
		});
	});

	describe('remove', () => {
		it('removes the SAML login from the trusted sources', async () => {
			await sync.remove();

			expect(store.removeSsoLogin).toHaveBeenCalledWith('saml');
		});

		it('logs a failed removal and does not fail the reset', async () => {
			const error = new Error('database is locked');
			store.removeSsoLogin.mockRejectedValue(error);

			await expect(sync.remove()).resolves.toBeUndefined();

			expect(logger.error).toHaveBeenCalledWith(
				'Could not remove the SAML login from the trusted sources',
				{ error },
			);
		});

		it('does nothing when the inbound-auth-core module is not active', async () => {
			moduleRegistry.isActive.mockReturnValue(false);

			await sync.remove();

			expect(store.removeSsoLogin).not.toHaveBeenCalled();
			expect(logger.warn).not.toHaveBeenCalled();
		});
	});
});
