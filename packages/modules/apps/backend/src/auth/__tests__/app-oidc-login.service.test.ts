import type { Logger } from '@n8n/backend-common';
import { type CacheService, JwtService } from '@n8n/backend-services';
import type { GlobalConfig } from '@n8n/config';
import type { Request, Response } from 'express';
import type { Cipher, InstanceSettings } from 'n8n-core';
import * as client from 'openid-client';
import { mock } from 'vitest-mock-extended';

import { AppOidcLoginService, type OidcApp } from '../app-oidc-login.service';
import type { AppRepository } from '../../app.repository';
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

function oidcApp(overrides: Partial<OidcApp['auth']> = {}): OidcApp {
	return {
		id: appId,
		namespace: 'sales',
		publishedVersionId: 'version',
		auth: {
			provider: 'oidc',
			issuer: 'https://idp.example.com',
			clientId: 'client',
			clientSecretEncrypted: 'enc',
			allowedEmailDomains: [],
			...overrides,
		},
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

/** Runs `begin` on the app host. Returns the flow cookie that the browser now holds. */
async function begin(service: AppOidcLoginService, app: OidcApp) {
	const res = mock<Response>();
	await service.begin(app, '/orders', res);
	const [name, value] = vi.mocked(res.cookie).mock.calls[0] as [string, string];
	return { [name]: value };
}

/** Runs the provider callback on the n8n host. Returns the one-time code for the app host. */
async function providerCallback(service: AppOidcLoginService, state = 'state') {
	const res = mock<Response>();
	await service.handleProviderCallback(
		mock<Request>({
			originalUrl: `/rest/apps/oidc/callback?code=c&state=${state}`,
			query: { code: 'c', state },
		}),
		res,
	);
	const url = new URL(vi.mocked(res.redirect).mock.calls[0][0] as unknown as string);
	return { url, code: url.searchParams.get('code') ?? '' };
}

async function finish(
	service: AppOidcLoginService,
	app: OidcApp,
	code: string,
	cookies: Record<string, string>,
) {
	return await service.finishOnAppHost(
		app,
		mock<Request>({ cookies, query: { code } }),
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

	it('redirects to the provider with PKCE and the shared n8n callback URL', async () => {
		const { service, app } = setup();
		const res = mock<Response>();

		await service.begin(app, '/orders', res);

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
		expect(res.redirect).toHaveBeenCalledWith('https://idp.example.com/authorize');
	});

	it('finds the app by state and signs the visitor in on the app host', async () => {
		const { service, app, apps } = setup();
		const cookies = await begin(service, app);

		const { url, code } = await providerCallback(service);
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
		expect(`${url.origin}${url.pathname}`).toBe(
			`https://sales.apps.example.com/_n8n/auth/${appId}/session`,
		);

		const result = await finish(service, app, code, cookies);
		expect(result.returnPath).toBe('/orders');
		expect(service.verifySession(app, result.session)).toMatchObject({
			kind: 'external',
			id: expect.stringMatching(/^oidc:[0-9a-f]{31}$/),
			email: 'ada@example.com',
			name: 'Ada Lovelace',
			firstName: 'Ada',
			lastName: null,
		});
		expect(service.verifySession({ ...app, id: 'other' }, result.session)).toBeUndefined();
		expect(
			service.verifySession(oidcApp({ clientId: 'other-client' }), result.session),
		).toBeUndefined();
	});

	it('refuses an unknown or reused state', async () => {
		const { service, app } = setup();
		await begin(service, app);
		await providerCallback(service);

		await expect(providerCallback(service)).rejects.toThrow('expired or is invalid');
		await expect(providerCallback(service, 'other')).rejects.toThrow('expired or is invalid');
	});

	it('refuses the callback when the provider config changed after sign-in started', async () => {
		const { service, app, apps } = setup();
		await begin(service, app);
		apps.findById.mockResolvedValue(oidcApp({ clientId: 'new-client' }));

		await expect(providerCallback(service)).rejects.toThrow('expired or is invalid');
		expect(client.authorizationCodeGrant).not.toHaveBeenCalled();
	});

	it('refuses a handoff in a browser that did not start the sign-in', async () => {
		const { service, app } = setup();
		const cookies = await begin(service, app);
		const { code } = await providerCallback(service);
		const [name] = Object.keys(cookies);

		await expect(finish(service, app, code, { [name]: 'other' })).rejects.toThrow(
			'in this browser',
		);
	});

	it('refuses a reused code or a code for another app', async () => {
		const { service, app } = setup();
		const cookies = await begin(service, app);
		const { code } = await providerCallback(service);

		await expect(finish(service, { ...app, id: 'other' }, code, cookies)).rejects.toThrow(
			'expired or is invalid',
		);
		await expect(finish(service, app, code, cookies)).rejects.toThrow('expired or is invalid');
	});

	it.each([
		{ case: 'another domain', email: 'ada@other.com', verified: true },
		{ case: 'an unverified email', email: 'ada@example.com', verified: false },
	])('refuses $case when domains are allowed', async ({ email, verified }) => {
		const { service, app } = setup(oidcApp({ allowedEmailDomains: ['example.com'] }));
		await begin(service, app);
		claims({ email, email_verified: verified });

		await expect(providerCallback(service)).rejects.toThrow("can't access this app");
	});

	it('admits a verified email of an allowed domain', async () => {
		const { service, app } = setup(oidcApp({ allowedEmailDomains: ['example.com'] }));
		const cookies = await begin(service, app);
		const { code } = await providerCallback(service);

		await expect(finish(service, app, code, cookies)).resolves.toHaveProperty('session');
	});
});
