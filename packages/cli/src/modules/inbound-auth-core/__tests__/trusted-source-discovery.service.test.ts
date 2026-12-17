import type { Logger } from '@n8n/backend-common';
import type { EventService, Jwk, OAuthDiscoveryClient } from '@n8n/backend-services';
import {
	migrateToLatest,
	trustedSourceConfigSchemaFor,
	type AuthorizationServerMetadata,
	type LocalAuthorizationServer,
	type ManagedBy,
	type TrustedSource,
} from '@n8n/inbound-auth';
import { mock } from 'vitest-mock-extended';

import {
	CONCURRENCY,
	DUE_BATCH,
	RUN_DEADLINE_MS,
	TrustedSourceDiscoveryService,
} from '../trusted-source-discovery.service';
import type { TrustedSourceDbStore } from '../trusted-source.store';

const NOW = new Date('2026-10-01T12:00:00.000Z');
const TOKEN = 'token-1';
const issuer = 'https://idp.example';

const oidcMetadata: AuthorizationServerMetadata = {
	issuer,
	jwks_uri: `${issuer}/oidc/keys`,
	authorization_endpoint: `${issuer}/authorize`,
	token_endpoint: `${issuer}/token`,
};
const oauth2Metadata: AuthorizationServerMetadata = {
	issuer,
	jwks_uri: `${issuer}/rfc8414/keys`,
	token_endpoint: `${issuer}/token`,
};
const keys: Jwk[] = [{ kid: 'k1', kty: 'RSA', use: 'sig', alg: 'RS256', n: 'AQAB', e: 'AQAB' }];
const fetched = (document: AuthorizationServerMetadata) => ({ document, ttlSeconds: 3600 });
const fetchedJwks = { keys, skipped: [], ttlSeconds: 3600 };

const logger = mock<Logger>({ scoped: vi.fn().mockReturnThis() });
const store = mock<TrustedSourceDbStore>();
const client = mock<OAuthDiscoveryClient>();
const localServer = mock<LocalAuthorizationServer>();
const eventService = mock<EventService>();

let service: TrustedSourceDiscoveryService;
let counter = 0;

type SourceOverrides = Partial<Omit<TrustedSource, 'config'>> & {
	authentication?: Record<string, unknown>;
	managedBy?: ManagedBy;
};

function source(overrides: SourceOverrides = {}): TrustedSource {
	const { authentication = {}, managedBy = 'admin', ...rest } = overrides;
	counter += 1;
	return {
		id: `source-${counter}`,
		name: `Source ${counter}`,
		type: 'oauth2',
		issuer,
		managedBy,
		status: 'unchecked',
		lastError: null,
		lastCheckedAt: null,
		firstAuthenticatedAt: null,
		createdAt: '2026-09-30T10:00:00.000Z',
		updatedAt: '2026-09-30T10:00:00.000Z',
		config: migrateToLatest(
			trustedSourceConfigSchemaFor(managedBy).parse({
				version: 1,
				authentication: { type: 'oauth2', ...authentication },
				surfaces: { 'public-api': {} },
			}),
			{ managedBy },
		),
		metadata: null,
		...rest,
	};
}

/** A source that the SAML settings save created: it verifies no token. */
function samlSource(): TrustedSource {
	return {
		...source(),
		type: 'saml',
		config: migrateToLatest(
			trustedSourceConfigSchemaFor('admin').parse({
				version: 3,
				authentication: { type: 'saml' },
				surfaces: { 'sso-login': {} },
				'sso-login': { saml: { enabled: true, metadata: '<md:EntityDescriptor/>' } },
			}),
			{ managedBy: 'admin' },
		),
	};
}

/** The third argument of the single `recordDiscovery` call. */
function recorded() {
	expect(store.recordDiscovery).toHaveBeenCalledTimes(1);
	return store.recordDiscovery.mock.calls[0][2];
}

/** Lets every pending microtask and immediate run; only `Date` is faked. */
const settle = async () => await new Promise<void>((resolve) => setImmediate(resolve));

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(NOW);
	store.claimDiscovery.mockResolvedValue(TOKEN);
	store.recordDiscovery.mockResolvedValue(true);
	client.fetchOpenIdConfiguration.mockResolvedValue(fetched(oidcMetadata));
	client.fetchOAuth2ServerMetadata.mockResolvedValue(fetched(oauth2Metadata));
	client.fetchJwks.mockResolvedValue(fetchedJwks);
	service = new TrustedSourceDiscoveryService(logger, store, client, localServer, eventService);
});

afterEach(() => {
	vi.useRealTimers();
});

describe('TrustedSourceDiscoveryService', () => {
	describe('refresh', () => {
		const refresh = async (src: TrustedSource) => {
			store.getById.mockResolvedValue(src);
			await service.refresh(src.id);
		};

		it('stores both metadata documents and the JWKS of an auto-discovered source as healthy', async () => {
			const src = source();

			await refresh(src);

			expect(store.claimDiscovery).toHaveBeenCalledWith(src);
			expect(client.fetchOpenIdConfiguration).toHaveBeenCalledWith(issuer);
			expect(client.fetchOAuth2ServerMetadata).toHaveBeenCalledWith({ issuer });
			// The OIDC document wins, so its jwks_uri is the one fetched.
			expect(client.fetchJwks).toHaveBeenCalledWith(`${issuer}/oidc/keys`);
			expect(store.recordDiscovery).toHaveBeenCalledWith(src, TOKEN, {
				metadata: {
					version: 1,
					documents: [
						{ kind: 'openid-configuration', fetchedAt: NOW.toISOString(), document: oidcMetadata },
						{
							kind: 'oauth2-authorization-server',
							fetchedAt: NOW.toISOString(),
							document: oauth2Metadata,
						},
						{ kind: 'jwks', fetchedAt: NOW.toISOString(), url: `${issuer}/oidc/keys`, keys },
					],
				},
				status: 'healthy',
				lastError: null,
			});
		});

		it('marks a source of the SAML type healthy without a request, because it has nothing to discover', async () => {
			await refresh(samlSource());

			expect(client.fetchOpenIdConfiguration).not.toHaveBeenCalled();
			expect(client.fetchOAuth2ServerMetadata).not.toHaveBeenCalled();
			expect(client.fetchJwks).not.toHaveBeenCalled();
			expect(recorded()).toEqual({
				metadata: { version: 1, documents: [] },
				status: 'healthy',
				lastError: null,
			});
		});

		it('is healthy with the OIDC document alone when the issuer offers no RFC 8414 document', async () => {
			client.fetchOAuth2ServerMetadata.mockResolvedValue(undefined);
			const src = source();

			await refresh(src);

			expect(recorded()).toMatchObject({ status: 'healthy', lastError: null });
			expect(recorded().metadata?.documents.map((document) => document.kind)).toEqual([
				'openid-configuration',
				'jwks',
			]);
		});

		it('records an error and keeps the previous metadata when the issuer offers no document', async () => {
			client.fetchOpenIdConfiguration.mockResolvedValue(undefined);
			client.fetchOAuth2ServerMetadata.mockResolvedValue(undefined);
			const src = source();

			await refresh(src);

			expect(client.fetchJwks).not.toHaveBeenCalled();
			const result = recorded();
			expect(result).toEqual({ status: 'error', lastError: expect.stringContaining('offers no') });
			expect('metadata' in result).toBe(false);
		});

		it('fetches a manual metadataUrl as the RFC 8414 document and skips OIDC discovery', async () => {
			const metadataUrl = `${issuer}/.well-known/custom`;
			const src = source({ authentication: { discovery: { mode: 'manual', metadataUrl } } });

			await refresh(src);

			expect(client.fetchOAuth2ServerMetadata).toHaveBeenCalledWith({ issuer, url: metadataUrl });
			expect(client.fetchOpenIdConfiguration).not.toHaveBeenCalled();
			expect(recorded()).toMatchObject({ status: 'healthy' });
			expect(recorded().metadata?.documents.map((document) => document.kind)).toEqual([
				'oauth2-authorization-server',
				'jwks',
			]);
		});

		it('records an error when the manual metadataUrl answers 404', async () => {
			client.fetchOAuth2ServerMetadata.mockResolvedValue(undefined);
			const src = source({
				authentication: { discovery: { mode: 'manual', metadataUrl: `${issuer}/meta` } },
			});

			await refresh(src);

			const result = recorded();
			expect(result).toMatchObject({ status: 'error', lastError: expect.any(String) });
			expect('metadata' in result).toBe(false);
		});

		it('records an error when no document and no manual config name a jwks_uri', async () => {
			client.fetchOpenIdConfiguration.mockResolvedValue(
				fetched({ issuer, token_endpoint: `${issuer}/token` }),
			);
			client.fetchOAuth2ServerMetadata.mockResolvedValue(undefined);
			const src = source();

			await refresh(src);

			expect(client.fetchJwks).not.toHaveBeenCalled();
			const result = recorded();
			expect(result).toEqual({
				status: 'error',
				lastError: expect.stringContaining('no jwks_uri'),
			});
			expect('metadata' in result).toBe(false);
		});

		it('records the JWKS fetch failure and keeps the previous metadata', async () => {
			client.fetchJwks.mockRejectedValue(new Error('JWKS at "x" has no usable signing keys'));
			const src = source();

			await refresh(src);

			const result = recorded();
			expect(result).toEqual({
				status: 'error',
				lastError: expect.stringContaining('no usable signing keys'),
			});
			expect('metadata' in result).toBe(false);
		});

		it('reads a local-keystore source from the local server instead of the network', async () => {
			const local = { issuer: 'http://localhost:5678', jwks_uri: 'http://localhost:5678/jwks' };
			localServer.getMetadata.mockResolvedValue(local);
			localServer.getJwks.mockResolvedValue({ keys });
			const src = source({
				managedBy: 'system',
				issuer: local.issuer,
				authentication: { keys: { kind: 'local-keystore' } },
			});

			await refresh(src);

			expect(client.fetchOpenIdConfiguration).not.toHaveBeenCalled();
			expect(client.fetchOAuth2ServerMetadata).not.toHaveBeenCalled();
			expect(client.fetchJwks).not.toHaveBeenCalled();
			expect(store.recordDiscovery).toHaveBeenCalledWith(src, TOKEN, {
				metadata: {
					version: 1,
					documents: [
						{ kind: 'oauth2-authorization-server', fetchedAt: NOW.toISOString(), document: local },
						{ kind: 'jwks', fetchedAt: NOW.toISOString(), url: local.jwks_uri, keys },
					],
				},
				status: 'healthy',
				lastError: null,
			});
		});

		it('records an error when the local server names another issuer', async () => {
			localServer.getMetadata.mockResolvedValue({
				issuer: 'http://localhost:5678',
				jwks_uri: 'http://localhost:5678/jwks',
			});
			const src = source({
				managedBy: 'system',
				issuer: 'http://localhost:9999',
				authentication: { keys: { kind: 'local-keystore' } },
			});

			await refresh(src);

			expect(localServer.getJwks).not.toHaveBeenCalled();
			const result = recorded();
			expect(result).toEqual({
				status: 'error',
				lastError: expect.stringContaining('names issuer "http://localhost:5678"'),
			});
			expect('metadata' in result).toBe(false);
		});

		it('records an error when the local server metadata has no jwks_uri', async () => {
			localServer.getMetadata.mockResolvedValue({ issuer: 'http://localhost:5678' });
			const src = source({
				managedBy: 'system',
				issuer: 'http://localhost:5678',
				authentication: { keys: { kind: 'local-keystore' } },
			});

			await refresh(src);

			expect(localServer.getJwks).not.toHaveBeenCalled();
			const result = recorded();
			expect(result).toEqual({
				status: 'error',
				lastError: expect.stringContaining('no jwks_uri'),
			});
			expect('metadata' in result).toBe(false);
		});

		it('records an error when the local server is not available', async () => {
			localServer.getMetadata.mockRejectedValue(new Error('No local authorization server'));
			const src = source({
				managedBy: 'system',
				authentication: { keys: { kind: 'local-keystore' } },
			});

			await refresh(src);

			const result = recorded();
			expect(result).toEqual({
				status: 'error',
				lastError: expect.stringContaining('No local authorization server'),
			});
			expect('metadata' in result).toBe(false);
		});

		it('does nothing when another run holds the lease', async () => {
			store.claimDiscovery.mockResolvedValue(null);
			const src = source();

			await refresh(src);

			expect(client.fetchOpenIdConfiguration).not.toHaveBeenCalled();
			expect(client.fetchOAuth2ServerMetadata).not.toHaveBeenCalled();
			expect(client.fetchJwks).not.toHaveBeenCalled();
			expect(store.recordDiscovery).not.toHaveBeenCalled();
		});
	});

	describe('healthy event', () => {
		const refresh = async (src: TrustedSource) => {
			store.getById.mockResolvedValue(src);
			await service.refresh(src.id);
		};
		const local = { issuer: 'http://localhost:5678', jwks_uri: 'http://localhost:5678/jwks' };

		it.each(['unchecked', 'error'] as const)(
			'emits trusted-source-healthy once when a %s admin source becomes healthy',
			async (status) => {
				const src = source({ status });

				await refresh(src);

				expect(eventService.emit).toHaveBeenCalledTimes(1);
				expect(eventService.emit).toHaveBeenCalledWith('trusted-source-healthy', {
					sourceId: src.id,
				});
			},
		);

		// `recorded` pins that the run reached the write, so a silent case cannot pass by accident.
		const silent: {
			when: string;
			recorded: TrustedSource['status'];
			arrange: () => TrustedSource;
		}[] = [
			{
				when: 'the source was already healthy',
				recorded: 'healthy',
				arrange: () => source({ status: 'healthy' }),
			},
			{
				when: 'discovery fails again for a source in error',
				recorded: 'error',
				arrange: () => {
					client.fetchJwks.mockRejectedValue(new Error('JWKS unreachable'));
					return source({ status: 'error' });
				},
			},
			{
				when: 'discovery fails for a system-managed source',
				recorded: 'error',
				arrange: () => {
					localServer.getMetadata.mockRejectedValue(new Error('No local authorization server'));
					return source({
						managedBy: 'system',
						status: 'healthy',
						authentication: { keys: { kind: 'local-keystore' } },
					});
				},
			},
			{
				when: 'the lease was lost before the result was written',
				recorded: 'healthy',
				arrange: () => {
					store.recordDiscovery.mockResolvedValue(false);
					return source();
				},
			},
			{
				when: 'the source is of the SAML type',
				recorded: 'healthy',
				arrange: samlSource,
			},
			{
				when: 'the source is system-managed',
				recorded: 'healthy',
				arrange: () => {
					localServer.getMetadata.mockResolvedValue(local);
					localServer.getJwks.mockResolvedValue({ keys });
					return source({
						managedBy: 'system',
						issuer: local.issuer,
						authentication: { keys: { kind: 'local-keystore' } },
					});
				},
			},
		];

		it.each(silent)('emits nothing when $when', async ({ arrange, recorded: status }) => {
			const src = arrange();

			await refresh(src);

			expect(recorded().status).toBe(status);
			expect(eventService.emit).not.toHaveBeenCalled();
		});

		// The listed row can be a minute old; the status that counts is the one read from the
		// database under the lease, never the cached one, which an in-flight read can re-populate.
		it('emits nothing when another run already recorded healthy since the source was listed', async () => {
			const listed = source({ status: 'unchecked' });
			store.getById.mockResolvedValue(listed);
			store.getStatus.mockResolvedValue('healthy');

			await service.refresh(listed.id);

			expect(store.getStatus).toHaveBeenCalledWith(listed.id);
			expect(recorded().status).toBe('healthy');
			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it('emits when another run recorded an error since the source was listed as healthy', async () => {
			const listed = source({ status: 'healthy' });
			store.getById.mockResolvedValue(listed);
			store.getStatus.mockResolvedValue('error');

			await service.refresh(listed.id);

			expect(recorded().status).toBe('healthy');
			expect(eventService.emit).toHaveBeenCalledWith('trusted-source-healthy', {
				sourceId: listed.id,
			});
		});

		it('falls back to the listed status and still refreshes when the row cannot be re-read', async () => {
			const listed = source({ status: 'unchecked' });
			store.getById.mockResolvedValue(listed);
			store.getStatus.mockResolvedValue(undefined);

			await service.refresh(listed.id);

			expect(recorded().status).toBe('healthy');
			expect(eventService.emit).toHaveBeenCalledWith('trusted-source-healthy', {
				sourceId: listed.id,
			});
		});

		it('logs the failed write with the source id and emits nothing when the write throws', async () => {
			const error = new Error('database unavailable');
			store.recordDiscovery.mockRejectedValue(error);
			const src = source();

			await refresh(src);

			expect(recorded().status).toBe('healthy');
			expect(logger.error).toHaveBeenCalledWith(
				'Could not write the discovery result of a trusted source',
				{ id: src.id, error },
			);
			expect(eventService.emit).not.toHaveBeenCalled();
		});
	});

	describe('unhealthy event', () => {
		const refresh = async (src: TrustedSource) => {
			store.getById.mockResolvedValue(src);
			await service.refresh(src.id);
		};

		it.each(['unchecked', 'healthy'] as const)(
			'emits trusted-source-unhealthy once when a %s admin source fails discovery',
			async (status) => {
				client.fetchJwks.mockRejectedValue(new Error('JWKS at "x" has no usable signing keys'));
				const src = source({ status });

				await refresh(src);

				expect(eventService.emit).toHaveBeenCalledTimes(1);
				expect(eventService.emit).toHaveBeenCalledWith('trusted-source-unhealthy', {
					sourceId: src.id,
					reason: 'invalid_metadata',
				});
			},
		);

		it('names a failed request as the reason', async () => {
			client.fetchOpenIdConfiguration.mockRejectedValue(
				new Error(
					'Request to "https://idp.example/.well-known/openid-configuration" failed: ECONNREFUSED',
				),
			);
			const src = source({ status: 'healthy' });

			await refresh(src);

			expect(eventService.emit).toHaveBeenCalledWith('trusted-source-unhealthy', {
				sourceId: src.id,
				reason: 'request_failed',
			});
		});

		it('keeps the reason out of the discovery result that the store records', async () => {
			client.fetchJwks.mockRejectedValue(new Error('JWKS unreachable'));

			await refresh(source());

			expect(recorded()).toEqual({ status: 'error', lastError: 'JWKS unreachable' });
		});

		it('emits nothing when the lease was lost before the error was written', async () => {
			client.fetchJwks.mockRejectedValue(new Error('JWKS unreachable'));
			store.recordDiscovery.mockResolvedValue(false);

			await refresh(source({ status: 'healthy' }));

			expect(eventService.emit).not.toHaveBeenCalled();
		});
	});

	describe('refreshDue', () => {
		const signal = () => new AbortController().signal;
		const claimedIds = () => store.claimDiscovery.mock.calls.map(([src]) => src.id);

		it('passes the batch size to listDue and processes sources in the returned order', async () => {
			const sources = [source(), source(), source()];
			const ids = sources.map((src) => src.id);
			store.listDue.mockResolvedValue(sources);

			await service.refreshDue(signal());

			expect(store.listDue).toHaveBeenCalledWith(DUE_BATCH);
			expect(claimedIds()).toEqual(ids);
			expect(store.recordDiscovery).toHaveBeenCalledTimes(3);
		});

		it('refreshes at most CONCURRENCY sources at once', async () => {
			const sources = Array.from({ length: 8 }, () => source());
			store.listDue.mockResolvedValue(sources);
			const pending = sources.map(() => deferred<ReturnType<typeof fetched>>());
			let call = 0;
			client.fetchOpenIdConfiguration.mockImplementation(async () => await pending[call++].promise);

			const run = service.refreshDue(signal());
			await settle();

			expect(store.claimDiscovery).toHaveBeenCalledTimes(CONCURRENCY);
			expect(client.fetchOpenIdConfiguration).toHaveBeenCalledTimes(CONCURRENCY);

			pending[0].resolve(fetched(oidcMetadata));
			await settle();

			expect(store.claimDiscovery).toHaveBeenCalledTimes(CONCURRENCY + 1);

			for (const entry of pending) entry.resolve(fetched(oidcMetadata));
			await run;

			expect(store.recordDiscovery).toHaveBeenCalledTimes(8);
		});

		it('takes no further source once the run deadline has passed', async () => {
			const first = source();
			const second = source();
			store.listDue.mockResolvedValue([first, second]);
			// The first source's claim is slow enough to use up the whole run budget.
			store.claimDiscovery.mockImplementationOnce(async () => {
				vi.setSystemTime(NOW.getTime() + RUN_DEADLINE_MS + 1);
				return TOKEN;
			});

			await service.refreshDue(signal());

			expect(claimedIds()).toEqual([first.id]);
		});

		it('claims nothing when the signal is already aborted', async () => {
			store.listDue.mockResolvedValue([source(), source()]);
			const controller = new AbortController();
			controller.abort();

			await service.refreshDue(controller.signal);

			expect(store.claimDiscovery).not.toHaveBeenCalled();
		});
	});
});
