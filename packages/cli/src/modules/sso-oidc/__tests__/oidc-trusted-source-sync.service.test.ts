import type { Mocked } from 'vitest';
import type { OidcConfigDto } from '@n8n/api-types';
import type { ModuleRegistry } from '@n8n/backend-common';
import type { EventService } from '@n8n/backend-services';
import { mockInstance, mockLogger } from '@n8n/backend-test-utils';
import type { OperationContext } from '@n8n/db';
import { Container } from '@n8n/di';
import {
	migrateToLatest,
	trustedSourceConfigSchemaFor,
	type TrustedSource,
} from '@n8n/inbound-auth';
import { mock } from 'vitest-mock-extended';

import {
	SsoTrustedSourceConflictError,
	type SsoLoginSourceChange,
	type SsoLoginWrite,
	TrustedSourceDbStore,
} from '@/modules/inbound-auth-core/trusted-source.store';

import type { StoredOidcSettings } from '../oidc-settings';
import { fromOidcSettings } from '../oidc-trusted-source';
import { OidcTrustedSourceSyncService } from '../oidc-trusted-source-sync.service';

const ISSUER = 'https://idp.example.com/realms/n8n';

const settings = (overrides: Partial<OidcConfigDto> = {}): OidcConfigDto => ({
	clientId: 'sso-client',
	clientSecret: 'sso-secret',
	discoveryEndpoint: 'https://idp.example.com/discovery/openid-configuration',
	loginEnabled: true,
	prompt: 'select_account',
	authenticationContextClassReference: [],
	additionalScopes: '',
	rpInitiatedLogoutEnabled: false,
	...overrides,
});

/** A source as the store returns it, holding the login of `held`. */
const holderOf = (held: OidcConfigDto, issuer = ISSUER): TrustedSource => ({
	id: 'source-1',
	name: 'SSO (OIDC)',
	type: 'oauth2',
	issuer,
	managedBy: 'admin',
	status: 'healthy',
	lastError: null,
	lastCheckedAt: null,
	firstAuthenticatedAt: null,
	createdAt: '2026-01-01T00:00:00.000Z',
	updatedAt: '2026-01-01T00:00:00.000Z',
	config: migrateToLatest(trustedSourceConfigSchemaFor('admin').parse(fromOidcSettings(held)), {
		managedBy: 'admin',
	}),
	metadata: null,
});

describe('OidcTrustedSourceSyncService.syncOnStartup', () => {
	const logger = mockLogger();
	const moduleRegistry = mock<ModuleRegistry>();
	const eventService = mock<EventService>();
	let store: Mocked<TrustedSourceDbStore>;
	let sync: OidcTrustedSourceSyncService;
	const discoverIssuer = vi.fn<(s: OidcConfigDto) => Promise<string>>();
	let stored: StoredOidcSettings;
	let removal: SsoLoginSourceChange[];
	const lockContext = mock<OperationContext>();

	const run = async () =>
		await sync.syncOnStartup({ readSettings: async () => stored, discoverIssuer });

	const failureEvents = () =>
		eventService.emit.mock.calls.filter(([name]) => name === 'oidc-trusted-source-sync-failed');

	const startupEvents = () =>
		eventService.emit.mock.calls
			.filter(([name]) => name === 'sso-trusted-source-startup-checked')
			.map(([, payload]) => payload);

	const changeEvents = () =>
		eventService.emit.mock.calls
			.filter(([name]) => name === 'sso-trusted-source-changed')
			.map(([, payload]) => payload);

	beforeEach(() => {
		vi.resetAllMocks();
		Container.reset();
		moduleRegistry.isActive.mockReturnValue(true);
		store = mockInstance(TrustedSourceDbStore);
		store.findSsoLoginHolder.mockResolvedValue(undefined);
		store.saveSsoLogin.mockResolvedValue({
			id: 'source-1',
			issuer: ISSUER,
			changes: [{ id: 'source-1', issuer: ISSUER, change: 'created' }],
		});
		discoverIssuer.mockResolvedValue(ISSUER);
		stored = { kind: 'settings', settings: settings() };
		sync = new OidcTrustedSourceSyncService(logger, moduleRegistry, eventService);
	});

	it('creates the source under the discovered issuer and reports no failure', async () => {
		await run();

		expect(discoverIssuer).toHaveBeenCalledWith(settings());
		expect(store.saveSsoLogin).toHaveBeenCalledWith({
			name: 'SSO (OIDC)',
			issuer: ISSUER,
			protocol: 'oidc',
			config: fromOidcSettings(settings()),
		});
		expect(failureEvents()).toEqual([]);
		expect(changeEvents()).toEqual([
			{
				protocol: 'oidc',
				origin: 'startup',
				sourceId: 'source-1',
				issuer: ISSUER,
				change: 'created',
			},
		]);
		expect(startupEvents()).toEqual([{ protocol: 'oidc', outcome: 'created', loginEnabled: true }]);
	});

	it('warns and reports a skipped check when the inbound-auth-core module is not active', async () => {
		moduleRegistry.isActive.mockReturnValue(false);

		await run();

		expect(store.findSsoLoginHolder).not.toHaveBeenCalled();
		expect(store.saveSsoLogin).not.toHaveBeenCalled();
		expect(logger.warn).toHaveBeenCalledWith(
			'The OIDC settings are not checked against the trusted sources: the inbound-auth-core module is not active',
		);
		expect(failureEvents()).toEqual([]);
		expect(startupEvents()).toEqual([{ protocol: 'oidc', outcome: 'skipped', loginEnabled: true }]);
	});

	it('does nothing when OIDC is not configured and no source holds the login', async () => {
		stored = { kind: 'none' };

		await run();

		expect(store.saveSsoLogin).not.toHaveBeenCalled();
		expect(store.removeSsoLoginIf).not.toHaveBeenCalled();
		expect(failureEvents()).toEqual([]);
		// An instance without OIDC reports nothing at each start.
		expect(eventService.emit).not.toHaveBeenCalled();
	});

	describe('when no settings name a provider but a source holds the login', () => {
		beforeEach(() => {
			// The environment variables write `{ loginEnabled: false }` when OIDC is off.
			stored = { kind: 'none' };
			store.findSsoLoginHolder.mockResolvedValue(holderOf(settings()));
			// The store calls the check under its write lock, with the context of the write.
			store.removeSsoLoginIf.mockImplementation(async (_protocol, stillApplies) =>
				(await stillApplies(lockContext)) ? removal : undefined,
			);
			removal = [{ id: 'source-1', issuer: ISSUER, change: 'deleted' }];
		});

		it('removes the login from the sources and reports the removal', async () => {
			await run();

			expect(store.removeSsoLoginIf).toHaveBeenCalledWith('oidc', expect.any(Function));
			expect(store.saveSsoLogin).not.toHaveBeenCalled();
			expect(discoverIssuer).not.toHaveBeenCalled();
			expect(logger.info).toHaveBeenCalledWith(
				'Removed the OIDC login from the trusted sources at startup: the OIDC settings name no provider',
			);
			expect(changeEvents()).toEqual([
				{
					protocol: 'oidc',
					origin: 'startup',
					sourceId: 'source-1',
					issuer: ISSUER,
					change: 'deleted',
				},
			]);
			expect(startupEvents()).toEqual([
				{ protocol: 'oidc', outcome: 'removed', loginEnabled: false },
			]);
			expect(failureEvents()).toEqual([]);
		});

		it('reports a source that keeps its other surfaces', async () => {
			removal = [{ id: 'source-1', issuer: ISSUER, change: 'login-removed' }];

			await run();

			expect(changeEvents()).toEqual([expect.objectContaining({ change: 'login-removed' })]);
			expect(startupEvents()).toEqual([expect.objectContaining({ outcome: 'removed' })]);
		});

		it('leaves the source to a save that wrote settings during the start', async () => {
			// The save on another main committed before this start took the write lock.
			const readSettings = vi
				.fn<(ctx?: OperationContext) => Promise<StoredOidcSettings>>()
				.mockImplementation(async (ctx) =>
					ctx === lockContext ? { kind: 'settings', settings: settings() } : { kind: 'none' },
				);

			await sync.syncOnStartup({ readSettings, discoverIssuer });

			expect(readSettings).toHaveBeenCalledWith(lockContext);
			expect(store.removeSsoLoginIf).toHaveBeenCalledTimes(1);
			expect(changeEvents()).toEqual([]);
			expect(startupEvents()).toEqual([
				{ protocol: 'oidc', outcome: 'superseded', loginEnabled: false },
			]);
		});

		it('reports unchanged when another main removed the login first', async () => {
			removal = [];

			await run();

			expect(changeEvents()).toEqual([]);
			expect(startupEvents()).toEqual([
				{ protocol: 'oidc', outcome: 'unchanged', loginEnabled: false },
			]);
		});

		it('logs and reports a failed removal', async () => {
			store.removeSsoLoginIf.mockRejectedValue(new Error('lock timeout'));

			await expect(run()).resolves.toBeUndefined();

			expect(logger.error).toHaveBeenCalledWith(
				'Could not remove the OIDC login from the trusted sources',
				expect.objectContaining({ error: expect.any(Error) }),
			);
			expect(failureEvents()).toEqual([
				[
					'oidc-trusted-source-sync-failed',
					{ reason: 'write_failed', hadSource: true, loginEnabled: false },
				],
			]);
			expect(startupEvents()).toEqual([
				{ protocol: 'oidc', outcome: 'failed', reason: 'write_failed', loginEnabled: false },
			]);
		});

		it('changes nothing when the inbound-auth-core module is not active', async () => {
			moduleRegistry.isActive.mockReturnValue(false);

			await run();

			expect(store.removeSsoLoginIf).not.toHaveBeenCalled();
			expect(logger.warn).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});
	});

	it('reports nothing when OIDC is not configured and the module is not active', async () => {
		moduleRegistry.isActive.mockReturnValue(false);
		stored = { kind: 'none' };

		await run();

		expect(logger.warn).not.toHaveBeenCalled();
		expect(eventService.emit).not.toHaveBeenCalled();
	});

	it('writes nothing and calls no provider when the holder is in sync', async () => {
		store.findSsoLoginHolder.mockResolvedValue(holderOf(settings()));

		await run();

		expect(discoverIssuer).not.toHaveBeenCalled();
		expect(store.saveSsoLogin).not.toHaveBeenCalled();
		expect(store.markError).not.toHaveBeenCalled();
		expect(failureEvents()).toEqual([]);
		expect(changeEvents()).toEqual([]);
		expect(startupEvents()).toEqual([
			{ protocol: 'oidc', outcome: 'unchanged', loginEnabled: true },
		]);
	});

	it('updates a stale holder under its issuer without a discovery call', async () => {
		store.findSsoLoginHolder.mockResolvedValue(
			holderOf(settings({ clientId: 'old-client' }), 'https://issuer-of-holder.example.com'),
		);

		await run();

		expect(discoverIssuer).not.toHaveBeenCalled();
		expect(store.saveSsoLogin).toHaveBeenCalledWith(
			expect.objectContaining({ issuer: 'https://issuer-of-holder.example.com' }),
		);
		expect(startupEvents()).toEqual([{ protocol: 'oidc', outcome: 'updated', loginEnabled: true }]);
	});

	it('discovers the issuer when the holder has another discovery endpoint', async () => {
		store.findSsoLoginHolder.mockResolvedValue(
			holderOf(
				settings({
					discoveryEndpoint: 'https://old-idp.example.com/.well-known/openid-configuration',
				}),
				'https://old-idp.example.com',
			),
		);

		await run();

		expect(discoverIssuer).toHaveBeenCalledTimes(1);
		expect(store.saveSsoLogin).toHaveBeenCalledWith(expect.objectContaining({ issuer: ISSUER }));
	});

	it('logs, creates nothing and reports corrupt settings when no source holds the login', async () => {
		stored = {
			kind: 'invalid',
			code: 'secret_not_decryptable',
			reason: 'The stored OIDC client secret cannot be decrypted',
		};

		await run();

		expect(store.saveSsoLogin).not.toHaveBeenCalled();
		expect(store.markError).not.toHaveBeenCalled();
		expect(logger.error).toHaveBeenCalledWith(
			'The stored OIDC settings cannot be stored as a trusted source',
			{ reason: 'The stored OIDC client secret cannot be decrypted' },
		);
		expect(failureEvents()).toEqual([
			[
				'oidc-trusted-source-sync-failed',
				{ reason: 'secret_not_decryptable', hadSource: false, loginEnabled: null },
			],
		]);
		expect(startupEvents()).toEqual([
			{
				protocol: 'oidc',
				outcome: 'failed',
				reason: 'secret_not_decryptable',
				loginEnabled: null,
			},
		]);
	});

	it('sets the holder to error for corrupt settings and writes nothing', async () => {
		const holder = holderOf(settings());
		store.findSsoLoginHolder.mockResolvedValue(holder);
		stored = {
			kind: 'invalid',
			code: 'not_json_object',
			reason: 'The stored OIDC settings are not a JSON object',
		};

		await run();

		expect(store.markError).toHaveBeenCalledWith(
			holder,
			'The stored OIDC settings are not a JSON object',
		);
		expect(store.saveSsoLogin).not.toHaveBeenCalled();
		expect(discoverIssuer).not.toHaveBeenCalled();
		expect(failureEvents()).toEqual([
			[
				'oidc-trusted-source-sync-failed',
				{ reason: 'not_json_object', hadSource: true, loginEnabled: null },
			],
		]);
	});

	it('treats settings the trusted-source schema refuses as invalid', async () => {
		const holder = holderOf(settings());
		store.findSsoLoginHolder.mockResolvedValue(holder);
		// The settings reader refuses this too; the guard covers a later drift between the schemas.
		stored = { kind: 'settings', settings: settings({ discoveryEndpoint: 'not a url' }) };

		await run();

		expect(store.markError).toHaveBeenCalledWith(
			holder,
			expect.stringContaining('The stored OIDC settings are not a valid trusted source'),
		);
		expect(store.saveSsoLogin).not.toHaveBeenCalled();
		expect(failureEvents()).toEqual([
			[
				'oidc-trusted-source-sync-failed',
				{ reason: 'not_valid_trusted_source', hadSource: true, loginEnabled: true },
			],
		]);
	});

	it('warns, reports and changes nothing when discovery fails', async () => {
		stored = { kind: 'settings', settings: settings({ loginEnabled: false }) };
		discoverIssuer.mockRejectedValue(new Error('connect ECONNREFUSED'));

		await run();

		expect(store.saveSsoLogin).not.toHaveBeenCalled();
		expect(store.markError).not.toHaveBeenCalled();
		expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('next start tries again'), {
			reason: 'connect ECONNREFUSED',
		});
		expect(failureEvents()).toEqual([
			[
				'oidc-trusted-source-sync-failed',
				{ reason: 'discovery_failed', hadSource: false, loginEnabled: false },
			],
		]);
		expect(startupEvents()).toEqual([
			{ protocol: 'oidc', outcome: 'failed', reason: 'discovery_failed', loginEnabled: false },
		]);
	});

	it('logs and reports when the write fails', async () => {
		store.saveSsoLogin.mockRejectedValue(new Error('database is locked'));

		await run();

		expect(logger.error).toHaveBeenCalledWith(
			'Could not store the OIDC settings as a trusted source',
			expect.objectContaining({ issuer: ISSUER }),
		);
		expect(failureEvents()).toEqual([
			[
				'oidc-trusted-source-sync-failed',
				{ reason: 'write_failed', hadSource: false, loginEnabled: true },
			],
		]);
	});

	it('reports no failure when another main stored the same settings first', async () => {
		store.saveSsoLogin.mockRejectedValue(new SsoTrustedSourceConflictError('clash'));
		store.findSsoLoginHolder
			.mockResolvedValueOnce(undefined)
			.mockResolvedValueOnce(holderOf(settings()));

		await run();

		expect(failureEvents()).toEqual([]);
		expect(changeEvents()).toEqual([]);
		expect(startupEvents()).toEqual([
			{ protocol: 'oidc', outcome: 'unchanged', loginEnabled: true },
		]);
	});

	it('reports a failed write when the clash left other settings on the holder', async () => {
		store.saveSsoLogin.mockRejectedValue(new SsoTrustedSourceConflictError('clash'));
		store.findSsoLoginHolder
			.mockResolvedValueOnce(undefined)
			.mockResolvedValueOnce(holderOf(settings({ clientId: 'other-client' })));

		await run();

		expect(failureEvents()).toEqual([
			[
				'oidc-trusted-source-sync-failed',
				{ reason: 'write_failed', hadSource: false, loginEnabled: true },
			],
		]);
	});

	it('resolves, logs and reports an unknown holder when the holder lookup fails', async () => {
		store.findSsoLoginHolder.mockRejectedValue(new Error('connection lost'));

		await expect(run()).resolves.toBeUndefined();

		expect(logger.error).toHaveBeenCalledWith(
			'Could not store the OIDC settings as a trusted source',
			{ error: new Error('connection lost') },
		);
		expect(failureEvents()).toEqual([
			[
				'oidc-trusted-source-sync-failed',
				{ reason: 'unexpected_error', hadSource: null, loginEnabled: true },
			],
		]);
		expect(startupEvents()).toEqual([
			{ protocol: 'oidc', outcome: 'failed', reason: 'unexpected_error', loginEnabled: true },
		]);
	});

	it('reports whether a holder existed when the check fails after the lookup', async () => {
		store.findSsoLoginHolder.mockResolvedValue(
			holderOf(settings({ clientId: 'old-client' }), 'https://issuer-of-holder.example.com'),
		);
		store.saveSsoLogin.mockRejectedValue(new Error('database is locked'));

		await run();

		expect(failureEvents()).toEqual([
			[
				'oidc-trusted-source-sync-failed',
				{ reason: 'write_failed', hadSource: true, loginEnabled: true },
			],
		]);
	});

	it.each<[string, StoredOidcSettings]>([
		['other settings', { kind: 'settings', settings: settings({ clientId: 'newer-client' }) }],
		['no settings', { kind: 'none' }],
	])('leaves the source alone when a save stores %s during discovery', async (_case, latest) => {
		const readSettings = vi
			.fn<() => Promise<StoredOidcSettings>>()
			.mockResolvedValueOnce({ kind: 'settings', settings: settings() })
			.mockResolvedValueOnce(latest);

		await sync.syncOnStartup({ readSettings, discoverIssuer });

		expect(discoverIssuer).toHaveBeenCalledTimes(1);
		expect(store.saveSsoLogin).not.toHaveBeenCalled();
		expect(failureEvents()).toEqual([]);
		expect(startupEvents()).toEqual([
			{ protocol: 'oidc', outcome: 'superseded', loginEnabled: true },
		]);
	});
});

describe('OidcTrustedSourceSyncService.reportSaved', () => {
	const eventService = mock<EventService>();
	let sync: OidcTrustedSourceSyncService;

	/** A save in the caller's transaction, as the store returns it. */
	const saved = (changes: SsoLoginSourceChange[]): SsoLoginWrite => ({
		id: 'source-2',
		issuer: ISSUER,
		changes,
		invalidateCache: vi.fn(),
	});

	beforeEach(() => {
		vi.resetAllMocks();
		sync = new OidcTrustedSourceSyncService(mockLogger(), mock<ModuleRegistry>(), eventService);
	});

	it('reports each source that the save changed', () => {
		sync.reportSaved(
			saved([
				{ id: 'source-1', issuer: 'https://old-idp.example.com', change: 'login-removed' },
				{ id: 'source-2', issuer: ISSUER, change: 'created' },
			]),
		);

		expect(eventService.emit.mock.calls).toEqual([
			[
				'sso-trusted-source-changed',
				{
					protocol: 'oidc',
					origin: 'sso-settings',
					sourceId: 'source-1',
					issuer: 'https://old-idp.example.com',
					change: 'login-removed',
				},
			],
			[
				'sso-trusted-source-changed',
				{
					protocol: 'oidc',
					origin: 'sso-settings',
					sourceId: 'source-2',
					issuer: ISSUER,
					change: 'created',
				},
			],
		]);
	});

	it('reports nothing when the save leaves the source as it was', () => {
		sync.reportSaved(saved([]));

		expect(eventService.emit).not.toHaveBeenCalled();
	});
});
