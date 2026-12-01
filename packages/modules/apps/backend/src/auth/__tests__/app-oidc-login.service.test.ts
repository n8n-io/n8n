import type { Logger } from '@n8n/backend-common';
import { type CacheService, JwtService } from '@n8n/backend-services';
import type { GlobalConfig } from '@n8n/config';
import type { Request, Response } from 'express';
import type { Cipher, InstanceSettings } from 'n8n-core';
import * as client from 'openid-client';
import { mock } from 'vitest-mock-extended';

import { AppOidcLoginService, type OidcApp } from '../app-oidc-login.service';
import type { AppAccessPolicy } from '../../app.entity';
import type { AppRepository } from '../../app.repository';
import type {
	AppIdentityProvider,
	AppOidcConfig,
} from '../../identity-providers/app-identity-provider.entity';
import type { AppHostService } from '../../serving/app-host.service';

vi.mock('openid-client', () => ({
	discovery: vi.fn(async () => ({})),
	None: vi.fn(),
	randomState: () => 'state',
	randomNonce: () => 'nonce',
	randomPKCECodeVerifier: () => 'verifier',
	calculatePKCECodeChallenge: async () => 'challenge',
	buildAuthorizationUrl: vi.fn(() => new URL('https://idp.example.com/authorize')),
	authorizationCodeGrant: vi.fn(),
}));

const appId = '11111111-1111-4111-8111-111111111111';
const appCallbackUrl = `https://sales.apps.example.com/_n8n/auth/${appId}/callback`;
const oidcCallbackUrl = 'http://localhost:5678/rest/apps/oidc/callback';

const providerId = '22222222-2222-4222-8222-222222222222';

function oidcApp(
	policy: Partial<AppAccessPolicy> = {},
	provider: Partial<Omit<AppIdentityProvider, 'config'>> & { config?: Partial<AppOidcConfig> } = {},
): OidcApp {
	return {
		id: appId,
		namespace: 'sales',
		publishedVersionId: 'version',
		identityProviderId: providerId,
		identityProvider: {
			id: providerId,
			name: 'Acme ID',
			type: 'oidc',
			...provider,
			config: {
				issuer: 'https://idp.example.com',
				clientId: 'client',
				clientSecretEncrypted: 'enc',
				...provider.config,
			},
		},
		auth: { allowedEmailDomains: [], previewWithN8n: true, ...policy },
	} as OidcApp;
}

/** An in-memory cache with the `set` and `take` semantics of `CacheService`. */
function fakeCache() {
	const store = new Map<string, unknown>();
	return mock<CacheService>({
		set: async (key: string, value: unknown) => {
			store.set(key, value);
		},
		take: async <T>(key: string) => {
			const value = store.get(key);
			store.delete(key);
			return value as T;
		},
	});
}

function setup(app = oidcApp()) {
	const jwt = new JwtService(
		mock<InstanceSettings>(),
		mock<GlobalConfig>({ userManagement: { jwtSecret: 'secret' } }),
		mock<Logger>(),
	);
	const hosts = mock<AppHostService>({ baseUrl: new URL('https://apps.example.com') });
	hosts.callbackUrl.mockReturnValue(appCallbackUrl);
	hosts.oidcCallbackUrl.mockReturnValue(oidcCallbackUrl);
	const cipher = mock<Cipher>();
	cipher.decryptV2.mockResolvedValue('client-secret');
	const apps = mock<AppRepository>();
	apps.findById.mockResolvedValue(app);
	const service = new AppOidcLoginService(apps, hosts, jwt, cipher, fakeCache());
	return { service, app, apps };
}

function claims(values: Record<string, unknown>) {
	vi.mocked(client.authorizationCodeGrant).mockResolvedValue({
		claims: () => ({ sub: 'sub-1', ...values }),
	} as unknown as Awaited<ReturnType<typeof client.authorizationCodeGrant>>);
}

type Host = 'published' | 'preview';

/** Runs `start` on the app host. Returns the flow handle and the cookie the browser now holds. */
async function start(
	service: AppOidcLoginService,
	app: OidcApp,
	{ host = 'published' as Host, display = 'redirect' as 'redirect' | 'popup' } = {},
) {
	const res = mock<Response>();
	const { flow } = await service.start(app, host, display, '/orders', res);
	const [name, value] = vi.mocked(res.cookie).mock.calls[0] as [string, string];
	return { flow, cookies: { [name]: value } };
}

/** Runs the provider callback on the n8n host. */
async function providerCallback(service: AppOidcLoginService, state = 'state') {
	const res = mock<Response>({ locals: { cspNonce: 'nonce-1' } });
	res.type.mockReturnValue(res);
	res.status.mockReturnValue(res);
	await service.handleProviderCallback(
		mock<Request>({
			originalUrl: `/rest/apps/oidc/callback?code=c&state=${state}`,
			query: { code: 'c', state },
		}),
		res,
	);
	return res;
}

async function pickUp(
	service: AppOidcLoginService,
	app: OidcApp,
	flow: string,
	cookies: Record<string, string>,
	host: Host = 'published',
) {
	return await service.pickUp(
		app,
		host,
		mock<Request>({ cookies, query: { flow } }),
		mock<Response>(),
	);
}

describe('AppOidcLoginService', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		claims({
			email: 'Ada@Example.com',
			email_verified: true,
			name: 'Ada Lovelace',
			given_name: 'Ada',
		});
	});

	it('builds the provider URL with PKCE and the shared n8n callback URL', async () => {
		const { service, app } = setup();

		const result = await service.start(app, 'published', 'redirect', '/', mock<Response>());

		expect(client.discovery).toHaveBeenCalledWith(
			new URL('https://idp.example.com'),
			'client',
			'client-secret',
		);
		expect(client.buildAuthorizationUrl).toHaveBeenCalledWith(expect.anything(), {
			redirect_uri: oidcCallbackUrl,
			scope: 'openid email profile',
			state: 'state',
			nonce: 'nonce',
			code_challenge: 'challenge',
			code_challenge_method: 'S256',
		});
		expect(result).toEqual({
			authorizeUrl: 'https://idp.example.com/authorize',
			flow: expect.stringMatching(/^[0-9a-f]{64}$/),
		});
	});

	it('finds the app by state and signs the visitor in on the app host', async () => {
		const { service, app, apps } = setup();
		const { flow, cookies } = await start(service, app);

		const res = await providerCallback(service);
		expect(apps.findById).toHaveBeenCalledWith(appId);
		expect(client.authorizationCodeGrant).toHaveBeenCalledWith(
			expect.anything(),
			new URL(`${oidcCallbackUrl}?code=c&state=state`),
			expect.objectContaining({
				pkceCodeVerifier: 'verifier',
				expectedState: 'state',
				expectedNonce: 'nonce',
			}),
		);
		expect(res.redirect).toHaveBeenCalledWith(
			`https://sales.apps.example.com/_n8n/auth/${appId}/session?flow=${flow}`,
		);

		const result = await pickUp(service, app, flow, cookies);
		expect(result?.returnPath).toBe('/orders');
		expect(service.verifySession(app, 'published', result!.session)).toMatchObject({
			kind: 'external',
			id: expect.stringMatching(/^oidc:[0-9a-f]{31}$/),
			email: 'ada@example.com',
			name: 'Ada Lovelace',
			firstName: 'Ada',
			lastName: null,
		});
		expect(service.verifySession(app, 'preview', result!.session)).toBeUndefined();
		expect(
			service.verifySession({ ...app, id: 'other' }, 'published', result!.session),
		).toBeUndefined();
		expect(
			service.verifySession(
				oidcApp({}, { config: { clientId: 'other-client' } }),
				'published',
				result!.session,
			),
		).toBeUndefined();
	});

	it('leaves the result of a pop-up for the polling page', async () => {
		const { service, app } = setup(oidcApp({ previewWithN8n: false }));
		const { flow, cookies } = await start(service, app, { host: 'preview', display: 'popup' });

		await expect(pickUp(service, app, flow, cookies, 'preview')).resolves.toBeUndefined();
		const res = await providerCallback(service);
		expect(res.send).toHaveBeenCalledWith(
			expect.stringContaining('<script nonce="nonce-1">window.close();</script>'),
		);

		const result = await pickUp(service, app, flow, cookies, 'preview');
		expect(service.verifySession(app, 'preview', result!.session)).toMatchObject({
			kind: 'external',
		});
	});

	it('reports a refused pop-up sign-in to the polling page', async () => {
		const { service, app } = setup(
			oidcApp({ previewWithN8n: false, allowedEmailDomains: ['other.com'] }),
		);
		const { flow, cookies } = await start(service, app, { host: 'preview', display: 'popup' });

		const res = await providerCallback(service);
		// The polling page shows the reason, so the pop-up closes itself.
		expect(res.send).toHaveBeenCalledWith(expect.stringContaining('window.close();'));
		await expect(pickUp(service, app, flow, cookies, 'preview')).rejects.toThrow('other.com');
	});

	it('refuses an unknown or reused state', async () => {
		const { service, app } = setup();
		await start(service, app);
		await providerCallback(service);

		await expect(providerCallback(service)).rejects.toThrow('expired or is invalid');
		await expect(providerCallback(service, 'other')).rejects.toThrow('expired or is invalid');
	});

	it('refuses the callback when the provider config changed after sign-in started', async () => {
		const { service, app, apps } = setup();
		await start(service, app);
		apps.findById.mockResolvedValue(oidcApp({}, { config: { clientId: 'new-client' } }));

		await expect(providerCallback(service)).rejects.toThrow('expired or is invalid');
		expect(client.authorizationCodeGrant).not.toHaveBeenCalled();
	});

	it('refuses a preview flow when previews use n8n', async () => {
		const { service, app } = setup();
		await start(service, app, { host: 'preview' });

		await expect(providerCallback(service)).rejects.toThrow('expired or is invalid');
	});

	it('refuses a pick-up in a browser that did not start the sign-in', async () => {
		const { service, app } = setup();
		const { flow, cookies } = await start(service, app);
		await providerCallback(service);
		const [name] = Object.keys(cookies);

		await expect(pickUp(service, app, flow, { [name]: 'other' })).rejects.toThrow(
			'in this browser',
		);
	});

	it('refuses a reused result or a result for another app', async () => {
		const { service, app } = setup();
		const { flow, cookies } = await start(service, app);
		await providerCallback(service);

		await expect(pickUp(service, { ...app, id: 'other' }, flow, cookies)).rejects.toThrow(
			'expired or is invalid',
		);
		await expect(pickUp(service, app, flow, cookies)).resolves.toBeUndefined();
	});

	it('refuses a session after the app switched to another provider', async () => {
		const { service, app } = setup();
		const { flow, cookies } = await start(service, app);
		await providerCallback(service);
		const result = await pickUp(service, app, flow, cookies);

		const otherProviderId = '33333333-3333-4333-8333-333333333333';
		expect(
			service.verifySession(oidcApp({}, { id: otherProviderId }), 'published', result!.session),
		).toBeUndefined();
	});

	it('shares the provider metadata between apps and reads it again after an edit', async () => {
		const { service, app } = setup();
		const otherApp = { ...oidcApp(), id: 'other-app' };

		await service.start(app, 'published', 'redirect', '/', mock<Response>());
		await service.start(otherApp, 'published', 'redirect', '/', mock<Response>());
		expect(client.discovery).toHaveBeenCalledTimes(1);

		const edited = oidcApp({}, { config: { clientSecretEncrypted: 'enc:new' } });
		await service.start(edited, 'published', 'redirect', '/', mock<Response>());
		expect(client.discovery).toHaveBeenCalledTimes(2);
	});

	it('asks the provider for its account picker when the visitor retries', async () => {
		const { service, app } = setup();

		await service.start(app, 'published', 'redirect', '/', mock<Response>(), 'select_account');

		expect(client.buildAuthorizationUrl).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ prompt: 'select_account' }),
		);
	});

	it.each([
		{
			case: 'a missing email',
			domains: [],
			values: { email_verified: true },
			message: 'Your Acme ID account did not share an email address.',
		},
		{
			case: 'an unverified email without a domain list',
			domains: [],
			values: { email: 'ada@example.com', email_verified: false },
			message: 'The email address of your Acme ID account is not verified.',
		},
		{
			case: 'an unverified email of an allowed domain',
			domains: ['example.com'],
			values: { email: 'ada@example.com', email_verified: false },
			message: 'The email address of your Acme ID account is not verified.',
		},
		{
			case: 'another domain',
			domains: ['example.com'],
			values: { email: 'Ada@Other.com', email_verified: true },
			message: 'You signed in as ada@other.com. Only accounts from example.com can open this app.',
		},
	])('refuses $case with a page that offers another account', async (refusal) => {
		const { service, app } = setup(oidcApp({ allowedEmailDomains: refusal.domains }));
		const { flow, cookies } = await start(service, app);
		claims(refusal.values);

		const res = await providerCallback(service);

		expect(res.status).toHaveBeenCalledWith(403);
		const html = vi.mocked(res.send).mock.calls[0][0] as string;
		expect(html).toContain("Can't open this app");
		expect(html).toContain(refusal.message);
		expect(html).toContain('Sign in with another account');
		expect(html).toContain(
			`/_n8n/auth/${appId}/login/start?returnTo=%2Forders&amp;prompt=select_account`,
		);
		expect(res.redirect).not.toHaveBeenCalled();
		// Nothing waits for the app host, so the refused sign-in cannot set a session.
		await expect(pickUp(service, app, flow, cookies)).resolves.toBeUndefined();
	});

	it('shows a generic page with a retry link when the token exchange fails', async () => {
		const { service, app } = setup();
		await start(service, app);
		vi.mocked(client.authorizationCodeGrant).mockRejectedValue(new Error('invalid_grant'));

		const res = await providerCallback(service);

		expect(res.status).toHaveBeenCalledWith(400);
		const html = vi.mocked(res.send).mock.calls[0][0] as string;
		expect(html).toContain('Sign-in failed');
		expect(html).toContain('App sign-in failed. Open the app again to retry.');
		expect(html).toContain(`/_n8n/auth/${appId}/login/start?returnTo=%2Forders"`);
		expect(html).not.toContain('invalid_grant');
	});

	it('keeps the text of an unexpected error from the visitor', async () => {
		const { service, app } = setup();
		await start(service, app);
		vi.mocked(client.authorizationCodeGrant).mockResolvedValue({
			claims: () => ({
				sub: 'sub-1',
				get email(): string {
					throw new TypeError('internal detail');
				},
			}),
		} as unknown as Awaited<ReturnType<typeof client.authorizationCodeGrant>>);

		const res = await providerCallback(service);

		expect(res.status).toHaveBeenCalledWith(400);
		const html = vi.mocked(res.send).mock.calls[0][0] as string;
		expect(html).toContain('App sign-in failed. Open the app again to retry.');
		expect(html).not.toContain('internal detail');
	});

	it('admits a verified email of an allowed domain', async () => {
		const { service, app } = setup(oidcApp({ allowedEmailDomains: ['example.com'] }));
		const { flow, cookies } = await start(service, app);
		await providerCallback(service);

		await expect(pickUp(service, app, flow, cookies)).resolves.toHaveProperty('session');
	});
});
