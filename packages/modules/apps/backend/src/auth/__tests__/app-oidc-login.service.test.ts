import type { Logger } from '@n8n/backend-common';
import { JwtService } from '@n8n/backend-services';
import type { GlobalConfig } from '@n8n/config';
import type { Request, Response } from 'express';
import type { Cipher, InstanceSettings } from 'n8n-core';
import * as client from 'openid-client';
import { mock } from 'vitest-mock-extended';

import { AppOidcLoginService, type OidcApp } from '../app-oidc-login.service';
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
const callbackUrl = `https://sales.apps.example.com/_n8n/auth/${appId}/callback`;
const flowCookie = '__Host-n8n-app-oidc-flow';

function oidcApp(overrides: Partial<OidcApp['auth']> = {}): OidcApp {
	return {
		id: appId,
		namespace: 'sales',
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

function setup() {
	const jwt = new JwtService(
		mock<InstanceSettings>(),
		mock<GlobalConfig>({ userManagement: { jwtSecret: 'secret' } }),
		mock<Logger>(),
	);
	const hosts = mock<AppHostService>({ baseUrl: new URL('https://apps.example.com') });
	hosts.callbackUrl.mockReturnValue(callbackUrl);
	const cipher = mock<Cipher>();
	cipher.decryptV2.mockResolvedValue('client-secret');
	const service = new AppOidcLoginService(hosts, jwt, cipher);
	const res = mock<Response>();
	return { service, jwt, res };
}

/** Runs `begin` and returns a callback request that carries its flow cookie. */
async function callbackRequest(service: AppOidcLoginService, res: Response, app: OidcApp) {
	await service.begin(app, '/orders', res);
	const flow = vi.mocked(res.cookie).mock.calls[0][1] as string;
	return mock<Request>({
		cookies: { [flowCookie]: flow },
		originalUrl: `/_n8n/auth/${appId}/callback?code=c&state=state`,
		query: { code: 'c', state: 'state' },
	});
}

function claims(values: Record<string, unknown>) {
	vi.mocked(client.authorizationCodeGrant).mockResolvedValue({
		claims: () => ({ sub: 'sub-1', ...values }),
	} as unknown as Awaited<ReturnType<typeof client.authorizationCodeGrant>>);
}

describe('AppOidcLoginService', () => {
	beforeEach(() => vi.clearAllMocks());

	it('redirects to the provider with PKCE and the app callback URL', async () => {
		const { service, res } = setup();

		await service.begin(oidcApp(), '/orders', res);

		expect(client.discovery).toHaveBeenCalledWith(
			new URL('https://idp.example.com'),
			'client',
			'client-secret',
		);
		expect(client.buildAuthorizationUrl).toHaveBeenCalledWith(expect.anything(), {
			redirect_uri: callbackUrl,
			scope: 'openid email profile',
			state: 'state',
			nonce: 'nonce',
			code_challenge: 'challenge',
			code_challenge_method: 'S256',
		});
		expect(res.cookie).toHaveBeenCalledWith(flowCookie, expect.any(String), expect.anything());
		expect(res.redirect).toHaveBeenCalledWith('https://idp.example.com/authorize');
	});

	it('issues a visitor session that only the same app accepts', async () => {
		const { service, res } = setup();
		const app = oidcApp();
		const req = await callbackRequest(service, res, app);
		claims({ email: 'Ada@Example.com', name: 'Ada Lovelace', given_name: 'Ada' });

		const result = await service.complete(app, req, res);

		expect(client.authorizationCodeGrant).toHaveBeenCalledWith(
			expect.anything(),
			new URL(`${callbackUrl}?code=c&state=state`),
			expect.objectContaining({
				pkceCodeVerifier: 'verifier',
				expectedState: 'state',
				expectedNonce: 'nonce',
			}),
		);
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

	it('refuses a callback without the flow cookie', async () => {
		const { service, res } = setup();
		const req = mock<Request>({ cookies: {}, query: {} });

		await expect(service.complete(oidcApp(), req, res)).rejects.toThrow('expired or is invalid');
		expect(client.authorizationCodeGrant).not.toHaveBeenCalled();
	});

	it.each([
		{ case: 'another domain', email: 'ada@other.com', verified: true },
		{ case: 'an unverified email', email: 'ada@example.com', verified: false },
	])('refuses $case when domains are allowed', async ({ email, verified }) => {
		const { service, res } = setup();
		const app = oidcApp({ allowedEmailDomains: ['example.com'] });
		const req = await callbackRequest(service, res, app);
		claims({ email, email_verified: verified });

		await expect(service.complete(app, req, res)).rejects.toThrow("can't access this app");
	});

	it('admits a verified email of an allowed domain', async () => {
		const { service, res } = setup();
		const app = oidcApp({ allowedEmailDomains: ['example.com'] });
		const req = await callbackRequest(service, res, app);
		claims({ email: 'ada@example.com', email_verified: true });

		await expect(service.complete(app, req, res)).resolves.toHaveProperty('session');
	});
});
