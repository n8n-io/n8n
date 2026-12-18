import type { Mocked } from 'vitest';
import type { SamlPreferences } from '@n8n/api-types';
import type { ModuleRegistry } from '@n8n/backend-common';
import type { EventService } from '@n8n/backend-services';
import { mockInstance, mockLogger } from '@n8n/backend-test-utils';
import { Container } from '@n8n/di';
import {
	migrateToLatest,
	type SsoLoginSettings,
	type TrustedSource,
	type TrustedSourceConfigLatest,
	trustedSourceConfigSchemaFor,
} from '@n8n/inbound-auth';
import { jsonParse } from 'n8n-workflow';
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

/** The config of `SAVED_LOGIN` as the store reads it back: parsed, and without `undefined` keys. */
const storedConfig = (
	saml: Partial<NonNullable<SsoLoginSettings['saml']>> = {},
): TrustedSourceConfigLatest => {
	const config = jsonParse<TrustedSourceConfigLatest>(
		JSON.stringify(
			migrateToLatest(trustedSourceConfigSchemaFor('admin').parse(SAVED_LOGIN.config), {
				managedBy: 'admin',
			}),
		),
	);
	return { ...config, 'sso-login': { saml: { ...config['sso-login']!.saml!, ...saml } } };
};

/** The source that holds the SAML login, as the store returns it. */
const holder = (overrides: Partial<TrustedSource> = {}): TrustedSource => ({
	id: 'source-1',
	name: 'SSO (SAML)',
	type: 'saml',
	issuer: ISSUER,
	managedBy: 'admin',
	status: 'unchecked',
	lastError: null,
	lastCheckedAt: null,
	firstAuthenticatedAt: null,
	createdAt: '2026-12-01T08:00:00.000Z',
	updatedAt: '2026-12-01T08:00:00.000Z',
	config: storedConfig(),
	metadata: null,
	...overrides,
});

const failureLog = (reason: string, detail: string) =>
	`Could not store the SAML settings as a trusted source at startup, the next start tries again (${reason}): ${detail}`;

describe('SamlTrustedSourceSyncService', () => {
	const logger = mockLogger();
	const moduleRegistry = mock<ModuleRegistry>();
	const eventService = mock<EventService>();
	const entityIdOf = vi.fn<(metadata: string) => Promise<string>>();
	const settingsUnchanged = vi.fn<() => Promise<boolean>>();
	let store: Mocked<TrustedSourceDbStore>;
	let sync: SamlTrustedSourceSyncService;

	beforeEach(() => {
		vi.resetAllMocks();
		Container.reset();
		moduleRegistry.isActive.mockImplementation((name) => name === 'inbound-auth-core');
		store = mockInstance(TrustedSourceDbStore);
		store.saveSsoLogin.mockResolvedValue({
			id: 'source-1',
			issuer: ISSUER,
			changes: [{ id: 'source-1', issuer: ISSUER, change: 'created' }],
		});
		store.removeSsoLogin.mockResolvedValue([]);
		entityIdOf.mockResolvedValue(ISSUER);
		settingsUnchanged.mockResolvedValue(true);
		sync = new SamlTrustedSourceSyncService(logger, moduleRegistry, eventService);
	});

	describe('store', () => {
		it('stores the SAML login under the entity ID of the identity provider', async () => {
			await sync.store({ settings: settings(), entityIdOf });

			expect(entityIdOf).toHaveBeenCalledWith(METADATA);
			expect(store.saveSsoLogin).toHaveBeenCalledWith(SAVED_LOGIN);
			expect(store.removeSsoLogin).not.toHaveBeenCalled();
			expect(eventService.emit).toHaveBeenCalledWith('sso-trusted-source-changed', {
				protocol: 'saml',
				origin: 'sso-settings',
				sourceId: 'source-1',
				issuer: ISSUER,
				change: 'created',
			});
		});

		it('reports each source that the save changed', async () => {
			store.saveSsoLogin.mockResolvedValue({
				id: 'source-2',
				issuer: ISSUER,
				changes: [
					{ id: 'source-1', issuer: 'https://old-idp.example.com', change: 'deleted' },
					{ id: 'source-2', issuer: ISSUER, change: 'updated' },
				],
			});

			await sync.store({ settings: settings(), entityIdOf });

			expect(eventService.emit).toHaveBeenCalledTimes(2);
			expect(eventService.emit).toHaveBeenNthCalledWith(1, 'sso-trusted-source-changed', {
				protocol: 'saml',
				origin: 'sso-settings',
				sourceId: 'source-1',
				issuer: 'https://old-idp.example.com',
				change: 'deleted',
			});
			expect(eventService.emit).toHaveBeenNthCalledWith(2, 'sso-trusted-source-changed', {
				protocol: 'saml',
				origin: 'sso-settings',
				sourceId: 'source-2',
				issuer: ISSUER,
				change: 'updated',
			});
		});

		it('reports nothing when the save leaves the source as it was', async () => {
			store.saveSsoLogin.mockResolvedValue({ id: 'source-1', issuer: ISSUER, changes: [] });

			await sync.store({ settings: settings(), entityIdOf });

			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it('removes the SAML login when the settings have no metadata', async () => {
			store.removeSsoLogin.mockResolvedValue([
				{ id: 'source-1', issuer: ISSUER, change: 'login-removed' },
			]);

			await sync.store({ settings: settings({ metadata: '', loginEnabled: false }), entityIdOf });

			expect(store.removeSsoLogin).toHaveBeenCalledWith('saml');
			expect(store.saveSsoLogin).not.toHaveBeenCalled();
			expect(entityIdOf).not.toHaveBeenCalled();
			expect(eventService.emit).toHaveBeenCalledWith('sso-trusted-source-changed', {
				protocol: 'saml',
				origin: 'sso-settings',
				sourceId: 'source-1',
				issuer: ISSUER,
				change: 'login-removed',
			});
		});

		it('removes the SAML login when the metadata names no entity ID', async () => {
			entityIdOf.mockResolvedValue('');

			await sync.store({ settings: settings(), entityIdOf });

			expect(store.removeSsoLogin).toHaveBeenCalledWith('saml');
			expect(store.saveSsoLogin).not.toHaveBeenCalled();
		});

		it('logs a failed write and does not fail the save', async () => {
			const error = new Error('the issuer belongs to another source');
			store.saveSsoLogin.mockRejectedValue(error);

			await expect(sync.store({ settings: settings(), entityIdOf })).resolves.toBeUndefined();

			expect(logger.error).toHaveBeenCalledWith(
				'Could not store the SAML settings as a trusted source',
				{ issuer: ISSUER, error },
			);
			expect(eventService.emit).not.toHaveBeenCalled();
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
			store.removeSsoLogin.mockResolvedValue([
				{ id: 'source-1', issuer: ISSUER, change: 'deleted' },
			]);

			await sync.remove();

			expect(store.removeSsoLogin).toHaveBeenCalledWith('saml');
			expect(eventService.emit).toHaveBeenCalledWith('sso-trusted-source-changed', {
				protocol: 'saml',
				origin: 'startup',
				sourceId: 'source-1',
				issuer: ISSUER,
				change: 'deleted',
			});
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

	describe('syncOnStartup', () => {
		it('stores the settings when no source holds the SAML login', async () => {
			const outcome = await sync.syncOnStartup({
				settings: settings(),
				entityIdOf,
				settingsUnchanged,
			});

			expect(outcome).toEqual({ status: 'created' });
			expect(store.findSsoLoginSource).toHaveBeenCalledWith('saml');
			expect(entityIdOf).toHaveBeenCalledWith(METADATA);
			expect(store.saveSsoLogin).toHaveBeenCalledWith(SAVED_LOGIN);
			expect(logger.info).toHaveBeenCalledWith(
				'Stored the SAML settings as a trusted source at startup',
				{ issuer: ISSUER },
			);
			expect(eventService.emit).toHaveBeenCalledWith('sso-trusted-source-changed', {
				protocol: 'saml',
				origin: 'startup',
				sourceId: 'source-1',
				issuer: ISSUER,
				change: 'created',
			});
			expect(eventService.emit).toHaveBeenCalledWith('sso-trusted-source-startup-checked', {
				protocol: 'saml',
				outcome: 'created',
				loginEnabled: true,
			});
		});

		it('writes nothing when the source holds the same settings', async () => {
			store.findSsoLoginSource.mockResolvedValue(holder());

			const outcome = await sync.syncOnStartup({
				settings: settings(),
				entityIdOf,
				settingsUnchanged,
			});

			expect(outcome).toEqual({ status: 'unchanged' });
			expect(store.saveSsoLogin).not.toHaveBeenCalled();
			// A start with nothing to write does not load the SAML library to parse the metadata.
			expect(entityIdOf).not.toHaveBeenCalled();
			expect(eventService.emit).toHaveBeenCalledTimes(1);
			expect(eventService.emit).toHaveBeenCalledWith('sso-trusted-source-startup-checked', {
				protocol: 'saml',
				outcome: 'unchanged',
				loginEnabled: true,
			});
		});

		it('updates the source when a setting differs', async () => {
			store.findSsoLoginSource.mockResolvedValue(
				holder({ config: storedConfig({ loginLabel: 'Old label' }) }),
			);

			const outcome = await sync.syncOnStartup({
				settings: settings(),
				entityIdOf,
				settingsUnchanged,
			});

			expect(outcome).toEqual({ status: 'updated' });
			expect(store.saveSsoLogin).toHaveBeenCalledWith(SAVED_LOGIN);
			expect(logger.info).toHaveBeenCalledWith(
				'Updated the trusted source of the SAML login from the SAML settings at startup',
				{ issuer: ISSUER },
			);
		});

		it('stores the login under the entity ID of new metadata', async () => {
			store.findSsoLoginSource.mockResolvedValue(
				holder({
					issuer: 'https://old-idp.example.com',
					config: storedConfig({
						metadata: '<md:EntityDescriptor entityID="https://old-idp.example.com"/>',
					}),
				}),
			);

			const outcome = await sync.syncOnStartup({
				settings: settings(),
				entityIdOf,
				settingsUnchanged,
			});

			expect(outcome).toEqual({ status: 'updated' });
			expect(entityIdOf).toHaveBeenCalledWith(METADATA);
			expect(store.saveSsoLogin).toHaveBeenCalledWith(SAVED_LOGIN);
		});

		it('writes nothing for a source that also holds the login of another protocol', async () => {
			const config = storedConfig();
			store.findSsoLoginSource.mockResolvedValue(
				holder({
					config: {
						...config,
						surfaces: { 'sso-login': { audiences: ['n8n-client'] } },
						'sso-login': {
							...config['sso-login'],
							oidc: { enabled: true } as SsoLoginSettings['oidc'],
						},
					},
				}),
			);

			const outcome = await sync.syncOnStartup({
				settings: settings(),
				entityIdOf,
				settingsUnchanged,
			});

			expect(outcome).toEqual({ status: 'unchanged' });
			expect(store.saveSsoLogin).not.toHaveBeenCalled();
		});

		it('removes the SAML login when the settings name no identity provider', async () => {
			store.removeSsoLogin.mockResolvedValue([
				{ id: 'source-1', issuer: ISSUER, change: 'deleted' },
			]);

			const outcome = await sync.syncOnStartup({
				settings: settings({ metadata: '', loginEnabled: false }),
				entityIdOf,
				settingsUnchanged,
			});

			expect(outcome).toEqual({ status: 'removed' });
			expect(store.removeSsoLogin).toHaveBeenCalledWith('saml');
			expect(store.saveSsoLogin).not.toHaveBeenCalled();
			expect(eventService.emit).toHaveBeenCalledWith('sso-trusted-source-changed', {
				protocol: 'saml',
				origin: 'startup',
				sourceId: 'source-1',
				issuer: ISSUER,
				change: 'deleted',
			});
			expect(eventService.emit).toHaveBeenCalledWith('sso-trusted-source-startup-checked', {
				protocol: 'saml',
				outcome: 'removed',
				loginEnabled: false,
			});
			expect(logger.info).toHaveBeenCalledWith(
				'Removed the SAML login from the trusted sources at startup: the SAML settings name no identity provider',
			);
		});

		it('reports no change when the settings name no provider and no source holds the login', async () => {
			const outcome = await sync.syncOnStartup({
				settings: settings({ metadata: '', loginEnabled: false }),
				entityIdOf,
				settingsUnchanged,
			});

			expect(outcome).toEqual({ status: 'unchanged' });
			expect(logger.info).not.toHaveBeenCalled();
			// An instance without SAML reports nothing at each start.
			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it('names the reason when the metadata cannot be read', async () => {
			const error = new Error('Invalid SAML metadata');
			entityIdOf.mockRejectedValue(error);

			const outcome = await sync.syncOnStartup({
				settings: settings(),
				entityIdOf,
				settingsUnchanged,
			});

			expect(outcome).toEqual({ status: 'failed', reason: 'invalid_metadata' });
			expect(store.saveSsoLogin).not.toHaveBeenCalled();
			expect(logger.error).toHaveBeenCalledWith(
				failureLog('invalid_metadata', 'Invalid SAML metadata'),
				{ reason: 'invalid_metadata', error },
			);
			expect(eventService.emit).toHaveBeenCalledWith('sso-trusted-source-startup-checked', {
				protocol: 'saml',
				outcome: 'failed',
				reason: 'invalid_metadata',
				loginEnabled: true,
			});
		});

		it('writes nothing when the metadata names no entity ID', async () => {
			entityIdOf.mockResolvedValue('');

			const outcome = await sync.syncOnStartup({
				settings: settings(),
				entityIdOf,
				settingsUnchanged,
			});

			expect(outcome).toEqual({ status: 'failed', reason: 'invalid_metadata' });
			expect(store.saveSsoLogin).not.toHaveBeenCalled();
			expect(logger.error).toHaveBeenCalledWith(
				failureLog('invalid_metadata', 'the metadata names no entity ID'),
				{ reason: 'invalid_metadata', error: 'the metadata names no entity ID' },
			);
		});

		it('names each setting that a trusted source cannot hold', async () => {
			const outcome = await sync.syncOnStartup({
				settings: settings({
					metadataUrl: 'idp.example.com/metadata',
					ignoreSSL: 'yes' as unknown as boolean,
				}),
				entityIdOf,
				settingsUnchanged,
			});

			const issues =
				'sso-login.saml.metadataUrl: Invalid URL; sso-login.saml.ignoreSSL: Invalid input: expected boolean, received string';
			expect(outcome).toEqual({ status: 'failed', reason: 'not_valid_trusted_source' });
			expect(store.saveSsoLogin).not.toHaveBeenCalled();
			expect(logger.error).toHaveBeenCalledWith(failureLog('not_valid_trusted_source', issues), {
				reason: 'not_valid_trusted_source',
				error: issues,
			});
		});

		it('names the reason when the write fails', async () => {
			const error = new Error('the issuer belongs to a built-in n8n trusted source');
			store.saveSsoLogin.mockRejectedValue(error);

			const outcome = await sync.syncOnStartup({
				settings: settings(),
				entityIdOf,
				settingsUnchanged,
			});

			expect(outcome).toEqual({ status: 'failed', reason: 'write_failed' });
			expect(logger.error).toHaveBeenCalledWith(
				failureLog('write_failed', 'the issuer belongs to a built-in n8n trusted source'),
				{ reason: 'write_failed', error },
			);
		});

		it('reports no change when another main instance stores the same settings first', async () => {
			store.findSsoLoginSource.mockResolvedValueOnce(undefined).mockResolvedValueOnce(holder());
			store.saveSsoLogin.mockRejectedValue(new Error('another trusted source has this issuer'));

			const outcome = await sync.syncOnStartup({
				settings: settings(),
				entityIdOf,
				settingsUnchanged,
			});

			expect(outcome).toEqual({ status: 'unchanged' });
			expect(store.findSsoLoginSource).toHaveBeenNthCalledWith(2, 'saml');
			expect(logger.error).not.toHaveBeenCalled();
		});

		it('leaves the source to a save that changed the settings during the start', async () => {
			store.findSsoLoginSource.mockResolvedValue(
				holder({ config: storedConfig({ loginLabel: 'Old label' }) }),
			);
			settingsUnchanged.mockResolvedValue(false);

			const outcome = await sync.syncOnStartup({
				settings: settings(),
				entityIdOf,
				settingsUnchanged,
			});

			expect(outcome).toEqual({ status: 'superseded' });
			expect(store.saveSsoLogin).not.toHaveBeenCalled();
			expect(logger.info).toHaveBeenCalledWith(
				'The SAML settings changed during the start, so the startup step leaves the trusted source to that save',
			);
			expect(logger.error).not.toHaveBeenCalled();
		});

		it('keeps the SAML login that a save stored during the start', async () => {
			settingsUnchanged.mockResolvedValue(false);

			const outcome = await sync.syncOnStartup({
				settings: settings({ metadata: '', loginEnabled: false }),
				entityIdOf,
				settingsUnchanged,
			});

			expect(outcome).toEqual({ status: 'superseded' });
			expect(store.removeSsoLogin).not.toHaveBeenCalled();
			expect(eventService.emit).toHaveBeenCalledWith('sso-trusted-source-startup-checked', {
				protocol: 'saml',
				outcome: 'superseded',
				loginEnabled: false,
			});
		});

		it('does not read the settings row again when the source holds the same settings', async () => {
			store.findSsoLoginSource.mockResolvedValue(holder());

			await sync.syncOnStartup({ settings: settings(), entityIdOf, settingsUnchanged });

			expect(settingsUnchanged).not.toHaveBeenCalled();
		});

		it('writes nothing when the settings row cannot be read again', async () => {
			const error = new Error('connection terminated');
			settingsUnchanged.mockRejectedValue(error);

			const outcome = await sync.syncOnStartup({
				settings: settings(),
				entityIdOf,
				settingsUnchanged,
			});

			expect(outcome).toEqual({ status: 'failed', reason: 'unexpected_error' });
			expect(store.saveSsoLogin).not.toHaveBeenCalled();
		});

		it('names the reason when the removal fails', async () => {
			const error = new Error('database is locked');
			store.removeSsoLogin.mockRejectedValue(error);

			const outcome = await sync.syncOnStartup({
				settings: settings({ metadata: '', loginEnabled: false }),
				entityIdOf,
				settingsUnchanged,
			});

			expect(outcome).toEqual({ status: 'failed', reason: 'write_failed' });
			expect(logger.error).toHaveBeenCalledWith(failureLog('write_failed', 'database is locked'), {
				reason: 'write_failed',
				error,
			});
		});

		it('does not reject when the trusted sources cannot be read', async () => {
			const error = new Error('connection terminated');
			store.findSsoLoginSource.mockRejectedValue(error);

			await expect(
				sync.syncOnStartup({ settings: settings(), entityIdOf, settingsUnchanged }),
			).resolves.toEqual({
				status: 'failed',
				reason: 'unexpected_error',
			});
			expect(logger.error).toHaveBeenCalledWith(
				failureLog('unexpected_error', 'connection terminated'),
				{ reason: 'unexpected_error', error },
			);
		});

		it('logs a long cause on one line and shortens it', async () => {
			store.saveSsoLogin.mockRejectedValue(
				new Error(`insert failed\n\tfor row ${'a'.repeat(500)}`),
			);

			await sync.syncOnStartup({ settings: settings(), entityIdOf, settingsUnchanged });

			expect(logger.error).toHaveBeenCalledWith(
				failureLog('write_failed', `insert failed for row ${'a'.repeat(278)}...`),
				expect.anything(),
			);
		});

		it('checks nothing when the inbound-auth-core module is not active', async () => {
			moduleRegistry.isActive.mockReturnValue(false);

			const outcome = await sync.syncOnStartup({
				settings: settings(),
				entityIdOf,
				settingsUnchanged,
			});

			expect(outcome).toEqual({ status: 'skipped' });
			expect(store.findSsoLoginSource).not.toHaveBeenCalled();
			expect(store.saveSsoLogin).not.toHaveBeenCalled();
			expect(store.removeSsoLogin).not.toHaveBeenCalled();
			expect(logger.warn).toHaveBeenCalledWith(
				'The SAML settings are not checked against the trusted sources: the inbound-auth-core module is not active',
			);
			expect(eventService.emit).toHaveBeenCalledWith('sso-trusted-source-startup-checked', {
				protocol: 'saml',
				outcome: 'skipped',
				loginEnabled: true,
			});
		});

		it('logs at debug level and reports nothing when the module is not active and no provider is set', async () => {
			moduleRegistry.isActive.mockReturnValue(false);

			const outcome = await sync.syncOnStartup({
				settings: settings({ metadata: '', loginEnabled: false }),
				entityIdOf,
				settingsUnchanged,
			});

			expect(outcome).toEqual({ status: 'skipped' });
			// A warning at each start of an instance without SAML is noise.
			expect(logger.warn).not.toHaveBeenCalled();
			expect(logger.debug).toHaveBeenCalledWith(
				'The SAML settings are not checked against the trusted sources: the inbound-auth-core module is not active',
			);
			expect(eventService.emit).not.toHaveBeenCalled();
		});
	});
});
