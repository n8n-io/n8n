import type { OidcConfigDto } from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { EventService, UrlService } from '@n8n/backend-services';
import type { GlobalConfig, InstanceSettingsLoaderConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import { GLOBAL_MEMBER_ROLE, type AuthenticatedRequest, type Person } from '@n8n/db';
import { type Request, type Response } from 'express';
import { mock } from 'vitest-mock-extended';

import type { AuthService } from '@/auth/auth.service';
import { OIDC_NONCE_COOKIE_NAME, OIDC_STATE_COOKIE_NAME } from '@/constants';
import { ForbiddenError } from '@n8n/errors';
import { SsoAccessDeniedError } from '@/modules/provisioning.ee/errors/sso-access-denied.error';
import type { AuthlessRequest } from '@/requests';

import { isOidcCurrentAuthenticationMethod } from '@/sso.ee/sso-helpers';

import { OIDC_CLIENT_SECRET_REDACTED_VALUE, OIDC_ID_TOKEN_COOKIE_NAME } from '../constants';
import type { OidcLoginPath } from '../oidc-login-path';
import { OidcController } from '../oidc.controller.ee';
import type { OidcService } from '../oidc.service.ee';

vi.mock('@/sso.ee/sso-helpers', () => ({
	isOidcCurrentAuthenticationMethod: vi.fn().mockReturnValue(true),
}));

const authService = mock<AuthService>({ jwtExpiration: 604800 });
const eventService = mock<EventService>();
const oidcService = mock<OidcService>();
const urlService = mock<UrlService>();
const globalConfig = mock<GlobalConfig>({
	auth: { cookie: { samesite: 'lax', secure: true } },
});
const logger = mock<Logger>();
const instanceSettingsLoaderConfig = mock<InstanceSettingsLoaderConfig>({
	ssoManagedByEnv: false,
});
const controller = new OidcController(
	oidcService,
	authService,
	eventService,
	urlService,
	globalConfig,
	logger,
	instanceSettingsLoaderConfig,
);

const loginPath: OidcLoginPath = { path: 'settings-row' };

const person = mock<Person>({
	id: '456',
	email: 'oidc-user@example.com',
	firstName: 'OIDC',
	lastName: 'User',
	password: 'password',
	authIdentities: [],
	role: GLOBAL_MEMBER_ROLE,
});

describe('OidcController', () => {
	beforeEach(() => {
		vi.clearAllMocks();

		// Mock URL service
		urlService.getInstanceBaseUrl.mockReturnValue('http://localhost:5678');
	});

	describe('callbackHandler', () => {
		beforeEach(() => {
			// Default: non-test mode for regular login tests
			oidcService.verifyState.mockReturnValue({ state: 'n8n_state:uuid' });
		});

		test('Should issue cookie with MFA flag set to true on successful OIDC login', async () => {
			const req = mock<AuthlessRequest>({
				originalUrl: '/sso/oidc/callback?code=auth_code&state=state_value',
				browserId: 'browser-id-123',
				cookies: {
					[OIDC_STATE_COOKIE_NAME]: 'state_value',
					[OIDC_NONCE_COOKIE_NAME]: 'nonce_value',
				},
			});
			const res = mock<Response>();

			const expectedCallbackUrl = new URL(
				'http://localhost:5678/sso/oidc/callback?code=auth_code&state=state_value',
			);

			// Mock successful OIDC login
			oidcService.loginUser.mockResolvedValueOnce({ user: person, loginPath });

			await controller.callbackHandler(req, res);

			// Verify that loginUser was called with the correct callback URL
			expect(oidcService.loginUser).toHaveBeenCalledWith(
				expectedCallbackUrl,
				'state_value',
				'nonce_value',
			);

			// Verify that issueCookie was called with MFA flag set to true
			expect(authService.issueCookie).toHaveBeenCalledWith(res, person, true, req.browserId);
			expect(eventService.emit).toHaveBeenCalledWith('user-logged-in', {
				user: person,
				authenticationMethod: 'oidc',
			});

			// Verify redirect to home page
			expect(res.redirect).toHaveBeenCalledWith('/');
		});

		test('Should redirect to the destination stored in the state after login', async () => {
			const req = mock<AuthlessRequest>({
				originalUrl: '/sso/oidc/callback?code=auth_code&state=state_value',
				browserId: 'browser-id-123',
				cookies: {
					[OIDC_STATE_COOKIE_NAME]: 'state_value',
					[OIDC_NONCE_COOKIE_NAME]: 'nonce_value',
				},
			});
			const res = mock<Response>();
			oidcService.verifyState.mockReturnValue({
				state: 'n8n_state:uuid',
				redirectUrl: '/workflow/abc?tab=1',
			});
			oidcService.loginUser.mockResolvedValueOnce({ user: person, loginPath });

			await controller.callbackHandler(req, res);

			expect(res.redirect).toHaveBeenCalledWith('/workflow/abc?tab=1');
		});

		test('Should fall back to the home page when the stored destination is not a local path', async () => {
			const req = mock<AuthlessRequest>({
				originalUrl: '/sso/oidc/callback?code=auth_code&state=state_value',
				browserId: 'browser-id-123',
				cookies: {
					[OIDC_STATE_COOKIE_NAME]: 'state_value',
					[OIDC_NONCE_COOKIE_NAME]: 'nonce_value',
				},
			});
			const res = mock<Response>();
			oidcService.verifyState.mockReturnValue({
				state: 'n8n_state:uuid',
				redirectUrl: '//evil.example/phish',
			});
			oidcService.loginUser.mockResolvedValueOnce({ user: person, loginPath });

			await controller.callbackHandler(req, res);

			expect(res.redirect).toHaveBeenCalledWith('/');
		});

		test('Should handle callback URL with different query parameters', async () => {
			const req = mock<AuthlessRequest>({
				originalUrl:
					'/sso/oidc/callback?code=different_code&state=different_state&session_state=session123',
				browserId: 'browser-id-123',
				cookies: {
					[OIDC_STATE_COOKIE_NAME]: 'state_value',
					[OIDC_NONCE_COOKIE_NAME]: 'nonce_value',
				},
			});
			const res = mock<Response>();

			const expectedCallbackUrl = new URL(
				'http://localhost:5678/sso/oidc/callback?code=different_code&state=different_state&session_state=session123',
			);

			oidcService.loginUser.mockResolvedValueOnce({ user: person, loginPath });

			await controller.callbackHandler(req, res);

			expect(oidcService.loginUser).toHaveBeenCalledWith(
				expectedCallbackUrl,
				'state_value',
				'nonce_value',
			);
			expect(authService.issueCookie).toHaveBeenCalledWith(res, person, true, req.browserId);
			expect(res.redirect).toHaveBeenCalledWith('/');
		});

		test('Should handle callback URL with no query parameters', async () => {
			const req = mock<AuthlessRequest>({
				originalUrl: '/sso/oidc/callback',
				browserId: undefined,
				cookies: {
					[OIDC_STATE_COOKIE_NAME]: 'state_value',
					[OIDC_NONCE_COOKIE_NAME]: 'nonce_value',
				},
			});
			const res = mock<Response>();

			const expectedCallbackUrl = new URL('http://localhost:5678/sso/oidc/callback');

			oidcService.loginUser.mockResolvedValueOnce({ user: person, loginPath });

			await controller.callbackHandler(req, res);

			expect(oidcService.loginUser).toHaveBeenCalledWith(
				expectedCallbackUrl,
				'state_value',
				'nonce_value',
			);
			expect(authService.issueCookie).toHaveBeenCalledWith(res, person, true, undefined);
			expect(res.redirect).toHaveBeenCalledWith('/');
		});

		test('Should redirect a failed OIDC login to the sign-in page', async () => {
			const req = mock<AuthlessRequest>({
				originalUrl: '/sso/oidc/callback?code=auth_code&state=state_value',
				cookies: {
					[OIDC_STATE_COOKIE_NAME]: 'state_value',
					[OIDC_NONCE_COOKIE_NAME]: 'nonce_value',
				},
			});
			const res = mock<Response>();

			oidcService.loginUser.mockRejectedValueOnce(new Error('Invalid authorization code'));

			await controller.callbackHandler(req, res);

			expect(res.redirect).toHaveBeenCalledWith(
				'http://localhost:5678/signin?ssoError=login-failed',
			);
			expect(eventService.emit).toHaveBeenCalledWith(
				'user-login-failed',
				expect.objectContaining({
					userEmail: 'unknown',
					authenticationMethod: 'oidc',
					reasonCode: 'other',
				}),
			);
			// A failed login must not create a session or emit a success event.
			expect(authService.issueCookie).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalledWith('user-logged-in', expect.anything());
		});

		test('Should fall back to the generic reason when the provider error code is empty', async () => {
			const req = mock<AuthlessRequest>({
				originalUrl: '/sso/oidc/callback?error=&state=state_value',
				cookies: {
					[OIDC_STATE_COOKIE_NAME]: 'state_value',
					[OIDC_NONCE_COOKIE_NAME]: 'nonce_value',
				},
			});
			const res = mock<Response>();

			oidcService.loginUser.mockRejectedValueOnce(new Error('Invalid authorization code'));

			await controller.callbackHandler(req, res);

			expect(eventService.emit).toHaveBeenCalledWith(
				'user-login-failed',
				expect.objectContaining({ reason: 'oidc_callback_failed', reasonCode: 'other' }),
			);
		});

		test('Should record the provider error code in the failed-login reason', async () => {
			const req = mock<AuthlessRequest>({
				originalUrl:
					'/sso/oidc/callback?error=access_denied&error_description=nope&state=state_value',
				cookies: {
					[OIDC_STATE_COOKIE_NAME]: 'state_value',
					[OIDC_NONCE_COOKIE_NAME]: 'nonce_value',
				},
			});
			const res = mock<Response>();

			oidcService.loginUser.mockRejectedValueOnce(new Error('Invalid authorization code'));

			await controller.callbackHandler(req, res);

			expect(eventService.emit).toHaveBeenCalledWith(
				'user-login-failed',
				expect.objectContaining({
					userEmail: 'unknown',
					authenticationMethod: 'oidc',
					reason: 'access_denied',
					reasonCode: 'provider_error',
				}),
			);
			expect(res.redirect).toHaveBeenCalledWith(
				'http://localhost:5678/signin?ssoError=login-failed',
			);
		});

		test('Should redirect to the sign-in page when the state cookie is missing', async () => {
			const req = mock<AuthlessRequest>({
				originalUrl: '/sso/oidc/callback?error=access_denied&state=state_value',
				cookies: {
					[OIDC_NONCE_COOKIE_NAME]: 'nonce_value',
				},
			});
			const res = mock<Response>();

			await controller.callbackHandler(req, res);

			expect(res.redirect).toHaveBeenCalledWith(
				'http://localhost:5678/signin?ssoError=login-failed',
			);
			expect(oidcService.loginUser).not.toHaveBeenCalled();
			expect(authService.issueCookie).not.toHaveBeenCalled();
		});

		test('Should redirect to the sign-in page when the nonce cookie is missing', async () => {
			const req = mock<AuthlessRequest>({
				originalUrl: '/sso/oidc/callback?error=access_denied&state=state_value',
				cookies: {
					[OIDC_STATE_COOKIE_NAME]: 'state_value',
				},
			});
			const res = mock<Response>();

			await controller.callbackHandler(req, res);

			expect(res.redirect).toHaveBeenCalledWith(
				'http://localhost:5678/signin?ssoError=login-failed',
			);
			expect(oidcService.loginUser).not.toHaveBeenCalled();
			expect(authService.issueCookie).not.toHaveBeenCalled();
		});

		test('Should not issue a session when OIDC is disabled during the login flow', async () => {
			const req = mock<AuthlessRequest>({
				originalUrl: '/sso/oidc/callback?code=auth_code&state=state_value',
				browserId: 'browser-id-123',
				cookies: {
					[OIDC_STATE_COOKIE_NAME]: 'state_value',
					[OIDC_NONCE_COOKIE_NAME]: 'nonce_value',
				},
			});
			const res = mock<Response>();

			// loginUser resolves, but OIDC is disabled while it was awaiting: the
			// pre-issue re-check redirects to the sign-in page before a cookie is minted.
			// The re-check must use the settings of the path that the login used.
			oidcService.loginUser.mockResolvedValueOnce({
				user: person,
				loginPath: { path: 'trusted-source' },
			});
			oidcService.assertOidcLoginEnabled.mockImplementationOnce(async (path) => {
				if (path === 'trusted-source') throw new ForbiddenError('OIDC login is not enabled');
			});

			await controller.callbackHandler(req, res);

			expect(authService.issueCookie).not.toHaveBeenCalled();
			expect(res.redirect).toHaveBeenCalledWith(
				'http://localhost:5678/signin?ssoError=login-failed',
			);
			expect(eventService.emit).toHaveBeenCalledWith(
				'user-login-failed',
				expect.objectContaining({
					userEmail: 'unknown',
					authenticationMethod: 'oidc',
					reasonCode: 'other',
				}),
			);
		});

		test('Should start the login again with new state and nonce cookies when the callback restarts it', async () => {
			const req = mock<AuthlessRequest>({
				originalUrl: '/sso/oidc/callback?code=auth_code&state=state_value',
				browserId: 'browser-id-123',
				cookies: {
					[OIDC_STATE_COOKIE_NAME]: 'state_value',
					[OIDC_NONCE_COOKIE_NAME]: 'nonce_value',
				},
			});
			const res = mock<Response>();
			oidcService.loginUser.mockResolvedValueOnce({
				restart: {
					url: new URL('https://row.example.com/authorize?client_id=row-client'),
					state: 'new_state',
					nonce: 'new_nonce',
				},
			});

			await controller.callbackHandler(req, res);

			const cookieOptions = {
				maxAge: 15 * Time.minutes.toMilliseconds,
				httpOnly: true,
				sameSite: 'lax',
				secure: true,
			};
			expect(res.cookie).toHaveBeenCalledWith(OIDC_STATE_COOKIE_NAME, 'new_state', cookieOptions);
			expect(res.cookie).toHaveBeenCalledWith(OIDC_NONCE_COOKIE_NAME, 'new_nonce', cookieOptions);
			// The new cookies come after the old ones are cleared, so the browser keeps the new ones.
			expect(Math.min(...res.cookie.mock.invocationCallOrder)).toBeGreaterThan(
				Math.max(...res.clearCookie.mock.invocationCallOrder),
			);
			expect(res.redirect).toHaveBeenCalledWith(
				'https://row.example.com/authorize?client_id=row-client',
			);
			expect(authService.issueCookie).not.toHaveBeenCalled();
			expect(oidcService.assertOidcLoginEnabled).not.toHaveBeenCalled();
			// The failed first attempt reaches the audit log, telemetry and metrics.
			expect(eventService.emit).toHaveBeenCalledTimes(1);
			expect(eventService.emit).toHaveBeenCalledWith('user-login-failed', {
				userEmail: 'unknown',
				authenticationMethod: 'oidc',
				reason: 'oidc_callback_failed',
				reasonCode: 'other',
			});
		});

		test('Should record the provider error code when a provider error restarts the login', async () => {
			const req = mock<AuthlessRequest>({
				originalUrl:
					'/sso/oidc/callback?error=invalid_client&error_description=nope&state=state_value',
				cookies: {
					[OIDC_STATE_COOKIE_NAME]: 'state_value',
					[OIDC_NONCE_COOKIE_NAME]: 'nonce_value',
				},
			});
			const res = mock<Response>();
			oidcService.loginUser.mockResolvedValueOnce({
				restart: {
					url: new URL('https://row.example.com/authorize?client_id=row-client'),
					state: 'new_state',
					nonce: 'new_nonce',
				},
			});

			await controller.callbackHandler(req, res);

			expect(eventService.emit).toHaveBeenCalledWith('user-login-failed', {
				userEmail: 'unknown',
				authenticationMethod: 'oidc',
				reason: 'invalid_client',
				reasonCode: 'provider_error',
			});
			expect(res.redirect).toHaveBeenCalledWith(
				'https://row.example.com/authorize?client_id=row-client',
			);
		});

		test('Should store the encrypted ID token in a cookie for RP-initiated logout', async () => {
			const req = mock<AuthlessRequest>({
				originalUrl: '/sso/oidc/callback?code=auth_code&state=state_value',
				browserId: 'browser-id-123',
				cookies: {
					[OIDC_STATE_COOKIE_NAME]: 'state_value',
					[OIDC_NONCE_COOKIE_NAME]: 'nonce_value',
				},
			});
			const res = mock<Response>();

			oidcService.loginUser.mockResolvedValueOnce({
				user: person,
				idToken: 'raw-id-token',
				loginPath,
			});
			oidcService.encryptIdToken.mockResolvedValueOnce('encrypted-id-token');

			await controller.callbackHandler(req, res);

			expect(oidcService.encryptIdToken).toHaveBeenCalledWith('raw-id-token');
			expect(res.cookie).toHaveBeenCalledWith(
				OIDC_ID_TOKEN_COOKIE_NAME,
				'encrypted-id-token',
				expect.objectContaining({
					maxAge: 604800 * Time.seconds.toMilliseconds,
					httpOnly: true,
					sameSite: 'lax',
					secure: true,
				}),
			);
		});

		test('Should not store an oversized ID token in a cookie', async () => {
			const req = mock<AuthlessRequest>({
				originalUrl: '/sso/oidc/callback?code=auth_code&state=state_value',
				browserId: 'browser-id-123',
				cookies: {
					[OIDC_STATE_COOKIE_NAME]: 'state_value',
					[OIDC_NONCE_COOKIE_NAME]: 'nonce_value',
				},
			});
			const res = mock<Response>();

			oidcService.loginUser.mockResolvedValueOnce({
				user: person,
				idToken: 'raw-id-token',
				loginPath,
			});
			oidcService.encryptIdToken.mockResolvedValueOnce('x'.repeat(5000));

			await controller.callbackHandler(req, res);

			expect(res.cookie).not.toHaveBeenCalledWith(
				OIDC_ID_TOKEN_COOKIE_NAME,
				expect.any(String),
				expect.any(Object),
			);
			expect(logger.warn).toHaveBeenCalled();
			// Login itself must still succeed
			expect(authService.issueCookie).toHaveBeenCalledWith(res, person, true, req.browserId);
			expect(res.redirect).toHaveBeenCalledWith('/');
		});

		test('Should still complete login when storing the ID token throws', async () => {
			const req = mock<AuthlessRequest>({
				originalUrl: '/sso/oidc/callback?code=auth_code&state=state_value',
				browserId: 'browser-id-123',
				cookies: {
					[OIDC_STATE_COOKIE_NAME]: 'state_value',
					[OIDC_NONCE_COOKIE_NAME]: 'nonce_value',
				},
			});
			const res = mock<Response>();

			oidcService.loginUser.mockResolvedValueOnce({
				user: person,
				idToken: 'raw-id-token',
				loginPath,
			});
			oidcService.encryptIdToken.mockRejectedValueOnce(new Error('encryption failed'));

			await controller.callbackHandler(req, res);

			// The ID token cookie is skipped, but login still completes.
			expect(res.cookie).not.toHaveBeenCalledWith(
				OIDC_ID_TOKEN_COOKIE_NAME,
				expect.any(String),
				expect.any(Object),
			);
			expect(logger.warn).toHaveBeenCalled();
			expect(eventService.emit).toHaveBeenCalledWith('user-logged-in', {
				user: person,
				authenticationMethod: 'oidc',
			});
			expect(res.redirect).toHaveBeenCalledWith('/');
		});

		test('Should redirect a login denied by role mapping to the sign-in page', async () => {
			const req = mock<AuthlessRequest>({
				originalUrl: '/sso/oidc/callback?code=auth_code&state=state_value',
				cookies: {
					[OIDC_STATE_COOKIE_NAME]: 'state_value',
					[OIDC_NONCE_COOKIE_NAME]: 'nonce_value',
				},
			});
			const res = mock<Response>();

			oidcService.loginUser.mockRejectedValueOnce(new SsoAccessDeniedError());

			await controller.callbackHandler(req, res);

			expect(res.redirect).toHaveBeenCalledWith(
				'http://localhost:5678/signin?ssoError=access-denied',
			);
			expect(authService.issueCookie).not.toHaveBeenCalled();
			expect(eventService.emit).toHaveBeenCalledWith('user-login-failed', {
				userEmail: 'unknown',
				authenticationMethod: 'oidc',
				reasonCode: 'access_denied',
			});
			expect(eventService.emit).not.toHaveBeenCalledWith('user-logged-in', expect.anything());
		});

		test('Should render success page in test mode without creating session', async () => {
			const req = mock<AuthlessRequest>({
				originalUrl: '/sso/oidc/callback?code=auth_code&state=state_value',
				cookies: {
					[OIDC_STATE_COOKIE_NAME]: 'state_value',
					[OIDC_NONCE_COOKIE_NAME]: 'nonce_value',
				},
			});
			const res = mock<Response>({ send: vi.fn().mockReturnThis() });

			oidcService.verifyState.mockReturnValueOnce({
				state: 'n8n_state:uuid',
				testMode: true,
			});
			oidcService.processTestCallback.mockResolvedValueOnce({
				claims: { sub: 'test-sub', email: 'test@example.com' },
				userInfo: {
					sub: 'test-sub',
					email: 'test@example.com',
					given_name: 'Test',
					family_name: 'User',
				},
			});

			await controller.callbackHandler(req, res);

			expect(oidcService.processTestCallback).toHaveBeenCalledWith(
				expect.any(URL),
				'state_value',
				'nonce_value',
			);
			expect(res.send).toHaveBeenCalledWith(
				expect.stringContaining('OIDC Connection Test was successful'),
			);
			expect(res.send).toHaveBeenCalledWith(expect.stringContaining('test@example.com'));
			expect(authService.issueCookie).not.toHaveBeenCalled();
			expect(res.redirect).not.toHaveBeenCalled();
		});

		test('Should render failure page in test mode when processTestCallback throws', async () => {
			const req = mock<AuthlessRequest>({
				originalUrl: '/sso/oidc/callback?code=auth_code&state=state_value',
				cookies: {
					[OIDC_STATE_COOKIE_NAME]: 'state_value',
					[OIDC_NONCE_COOKIE_NAME]: 'nonce_value',
				},
			});
			const res = mock<Response>({ send: vi.fn().mockReturnThis() });

			oidcService.verifyState.mockReturnValueOnce({
				state: 'n8n_state:uuid',
				testMode: true,
			});
			oidcService.processTestCallback.mockRejectedValueOnce(
				new Error('Invalid authorization code'),
			);

			await controller.callbackHandler(req, res);

			expect(res.send).toHaveBeenCalledWith(expect.stringContaining('OIDC Connection Test failed'));
			expect(res.send).toHaveBeenCalledWith(expect.stringContaining('Invalid authorization code'));
			expect(authService.issueCookie).not.toHaveBeenCalled();
		});
	});

	describe('testConnection', () => {
		test('Should return URL and set cookies', async () => {
			const req = mock<AuthenticatedRequest>();
			const res = mock<Response>();
			globalConfig.auth.cookie = { samesite: 'lax', secure: true };

			const mockAuthUrl = new URL('https://provider.com/auth?client_id=123');
			oidcService.generateTestLoginUrl.mockResolvedValueOnce({
				url: mockAuthUrl,
				state: 'test_state',
				nonce: 'test_nonce',
			});

			const result = await controller.testConnection(req, res);

			expect(result).toEqual({ url: 'https://provider.com/auth?client_id=123' });
			expect(res.cookie).toHaveBeenCalledWith(OIDC_STATE_COOKIE_NAME, 'test_state', {
				httpOnly: true,
				sameSite: 'lax',
				secure: true,
				maxAge: 15 * Time.minutes.toMilliseconds,
			});
			expect(res.cookie).toHaveBeenCalledWith(OIDC_NONCE_COOKIE_NAME, 'test_nonce', {
				httpOnly: true,
				sameSite: 'lax',
				secure: true,
				maxAge: 15 * Time.minutes.toMilliseconds,
			});
		});
	});

	describe('OIDC env-managed write protection', () => {
		const envManagedConfig = mock<InstanceSettingsLoaderConfig>({ ssoManagedByEnv: true });
		const envManagedController = new OidcController(
			oidcService,
			authService,
			eventService,
			urlService,
			globalConfig,
			logger,
			envManagedConfig,
		);

		test('saveConfiguration should reject writes when managed by env', async () => {
			const req = mock<AuthenticatedRequest>();
			const res = mock<Response>();

			await expect(
				envManagedController.saveConfiguration(req, res, {
					clientId: 'id',
					clientSecret: 'secret',
					discoveryEndpoint: 'https://example.com',
				} as any),
			).rejects.toThrow('cannot be modified through the API');
		});
	});

	describe('redirectToAuthProvider', () => {
		test('Should redirect to generated authorization URL', async () => {
			const req = mock<Request>();
			const res = mock<Response>();
			globalConfig.auth.cookie = { samesite: 'lax', secure: true };

			const mockAuthUrl = new URL(
				'https://provider.com/auth?client_id=123&redirect_uri=http://localhost:5678/callback',
			);
			oidcService.generateLoginUrl.mockResolvedValueOnce({
				url: mockAuthUrl,
				state: 'state_value',
				nonce: 'nonce_value',
			});

			await controller.redirectToAuthProvider(req, res);

			expect(oidcService.generateLoginUrl).toHaveBeenCalled();
			expect(res.redirect).toHaveBeenCalledWith(
				'https://provider.com/auth?client_id=123&redirect_uri=http://localhost:5678/callback',
			);
			expect(res.cookie).toHaveBeenCalledWith(OIDC_STATE_COOKIE_NAME, 'state_value', {
				httpOnly: true,
				sameSite: 'lax',
				secure: true,
				maxAge: 15 * Time.minutes.toMilliseconds,
			});
			expect(res.cookie).toHaveBeenCalledWith(OIDC_NONCE_COOKIE_NAME, 'nonce_value', {
				httpOnly: true,
				sameSite: 'lax',
				secure: true,
				maxAge: 15 * Time.minutes.toMilliseconds,
			});
		});

		test('Should carry a safe in-app destination into the login state', async () => {
			const req = mock<Request>({ query: { redirect: '/workflow/abc?tab=1' } });
			const res = mock<Response>();
			oidcService.generateLoginUrl.mockResolvedValueOnce({
				url: new URL('https://provider.com/auth'),
				state: 'state_value',
				nonce: 'nonce_value',
			});

			await controller.redirectToAuthProvider(req, res);

			expect(oidcService.generateLoginUrl).toHaveBeenCalledWith('/workflow/abc?tab=1');
		});

		test('Should replace an external destination with the home page', async () => {
			const req = mock<Request>({ query: { redirect: 'https://evil.example/phish' } });
			const res = mock<Response>();
			oidcService.generateLoginUrl.mockResolvedValueOnce({
				url: new URL('https://provider.com/auth'),
				state: 'state_value',
				nonce: 'nonce_value',
			});

			await controller.redirectToAuthProvider(req, res);

			expect(oidcService.generateLoginUrl).toHaveBeenCalledWith('/');
		});

		test('Should propagate errors from OIDC service during URL generation', async () => {
			const req = mock<Request>();
			const res = mock<Response>();

			const urlGenerationError = new Error('Failed to generate authorization URL');
			oidcService.generateLoginUrl.mockRejectedValueOnce(urlGenerationError);

			await expect(controller.redirectToAuthProvider(req, res)).rejects.toThrow(
				'Failed to generate authorization URL',
			);

			expect(res.redirect).not.toHaveBeenCalled();
		});
	});

	describe('logout', () => {
		const makeLogoutReq = (cookies: Record<string, string>) =>
			mock<AuthenticatedRequest>({ cookies, user: person });

		beforeEach(() => {
			vi.mocked(isOidcCurrentAuthenticationMethod).mockReturnValue(true);
		});

		test('Should always invalidate the n8n session and clear the auth and ID token cookies', async () => {
			const req = makeLogoutReq({ [OIDC_ID_TOKEN_COOKIE_NAME]: 'encrypted-id-token' });
			const res = mock<Response>();
			oidcService.decryptIdToken.mockResolvedValueOnce('raw-id-token');
			oidcService.generateEndSessionUrl.mockResolvedValueOnce(
				new URL('https://idp.example.com/logout?id_token_hint=raw-id-token'),
			);

			await controller.logout(req, res);

			expect(authService.invalidateToken).toHaveBeenCalledWith(req);
			expect(authService.clearCookie).toHaveBeenCalledWith(res);
			expect(res.clearCookie).toHaveBeenCalledWith(OIDC_ID_TOKEN_COOKIE_NAME);
		});

		test('Should return the RP-initiated logout URL for an OIDC-established session', async () => {
			const req = makeLogoutReq({ [OIDC_ID_TOKEN_COOKIE_NAME]: 'encrypted-id-token' });
			const res = mock<Response>();
			oidcService.decryptIdToken.mockResolvedValueOnce('raw-id-token');
			oidcService.generateEndSessionUrl.mockResolvedValueOnce(
				new URL('https://idp.example.com/logout?id_token_hint=raw-id-token'),
			);
			vi.mocked(authService.getSession).mockReturnValueOnce({
				browserId: 'browser-1',
				expiresAt: new Date(),
			});

			const result = await controller.logout(req, res);

			expect(oidcService.decryptIdToken).toHaveBeenCalledWith('encrypted-id-token');
			expect(oidcService.generateEndSessionUrl).toHaveBeenCalledWith('raw-id-token');
			expect(result).toEqual({
				redirectUrl: 'https://idp.example.com/logout?id_token_hint=raw-id-token',
			});
			expect(eventService.emit).toHaveBeenCalledTimes(1);
			expect(eventService.emit).toHaveBeenCalledWith('user-logged-out', {
				user: person,
				browserId: 'browser-1',
			});
		});

		test('Should return a null redirect URL when the session was not established through OIDC', async () => {
			const req = makeLogoutReq({});
			const res = mock<Response>();

			const result = await controller.logout(req, res);

			expect(result).toEqual({ redirectUrl: null });
			expect(oidcService.generateEndSessionUrl).not.toHaveBeenCalled();
			// The n8n session is still terminated
			expect(authService.invalidateToken).toHaveBeenCalledWith(req);
			expect(authService.clearCookie).toHaveBeenCalledWith(res);
			expect(eventService.emit).toHaveBeenCalledTimes(1);
			expect(eventService.emit).toHaveBeenCalledWith('user-logged-out', { user: person });
		});

		test('Should return a null redirect URL when OIDC is no longer the authentication method', async () => {
			vi.mocked(isOidcCurrentAuthenticationMethod).mockReturnValue(false);
			const req = makeLogoutReq({ [OIDC_ID_TOKEN_COOKIE_NAME]: 'encrypted-id-token' });
			const res = mock<Response>();

			const result = await controller.logout(req, res);

			expect(result).toEqual({ redirectUrl: null });
			expect(oidcService.generateEndSessionUrl).not.toHaveBeenCalled();
		});

		test('Should return a null redirect URL when the ID token cannot be decrypted', async () => {
			const req = makeLogoutReq({ [OIDC_ID_TOKEN_COOKIE_NAME]: 'tampered' });
			const res = mock<Response>();
			oidcService.decryptIdToken.mockResolvedValueOnce(undefined);

			const result = await controller.logout(req, res);

			expect(result).toEqual({ redirectUrl: null });
			expect(oidcService.generateEndSessionUrl).not.toHaveBeenCalled();
		});

		test('Should return a null redirect URL when the provider has no end_session_endpoint', async () => {
			const req = makeLogoutReq({ [OIDC_ID_TOKEN_COOKIE_NAME]: 'encrypted-id-token' });
			const res = mock<Response>();
			oidcService.decryptIdToken.mockResolvedValueOnce('raw-id-token');
			oidcService.generateEndSessionUrl.mockResolvedValueOnce(undefined);

			const result = await controller.logout(req, res);

			expect(result).toEqual({ redirectUrl: null });
		});

		test('Should not fail the sign-out when building the logout URL throws', async () => {
			const req = makeLogoutReq({ [OIDC_ID_TOKEN_COOKIE_NAME]: 'encrypted-id-token' });
			const res = mock<Response>();
			oidcService.decryptIdToken.mockResolvedValueOnce('raw-id-token');
			oidcService.generateEndSessionUrl.mockRejectedValueOnce(new Error('discovery unavailable'));

			const result = await controller.logout(req, res);

			expect(result).toEqual({ redirectUrl: null });
			expect(authService.invalidateToken).toHaveBeenCalledWith(req);
			expect(authService.clearCookie).toHaveBeenCalledWith(res);
			expect(logger.warn).toHaveBeenCalled();
			expect(eventService.emit).toHaveBeenCalledTimes(1);
			expect(eventService.emit).toHaveBeenCalledWith('user-logged-out', { user: person });
		});
	});

	describe('retrieveConfiguration', () => {
		const saved = {
			clientId: 'source-client',
			discoveryEndpoint: new URL('https://idp.example.com/.well-known/openid-configuration'),
			loginEnabled: true,
			prompt: 'select_account' as const,
			authenticationContextClassReference: [],
			additionalScopes: '',
			rpInitiatedLogoutEnabled: false,
		};

		test('redacts the client secret of the saved settings', async () => {
			// The trusted source holds the secret in plain text.
			oidcService.loadSavedConfig.mockResolvedValueOnce({ ...saved, clientSecret: 'plain-secret' });

			const result = await controller.retrieveConfiguration(mock<AuthenticatedRequest>());

			expect(result).toEqual({ ...saved, clientSecret: OIDC_CLIENT_SECRET_REDACTED_VALUE });
		});
	});

	describe('saveConfiguration', () => {
		const previous: OidcConfigDto = {
			clientId: 'old-client',
			clientSecret: OIDC_CLIENT_SECRET_REDACTED_VALUE,
			discoveryEndpoint: 'https://idp.example.com/.well-known/openid-configuration',
			loginEnabled: false,
			prompt: 'select_account',
			authenticationContextClassReference: [],
			additionalScopes: '',
			emailVerifiedRequired: false,
			rpInitiatedLogoutEnabled: false,
		};

		test('emits sso-settings-updated and names the client secret when a new one is submitted', async () => {
			const saved = { ...previous, clientId: 'new-client', loginEnabled: true };
			oidcService.getRedactedConfig.mockReturnValueOnce(previous).mockReturnValueOnce(saved);
			const payload = { ...saved, clientSecret: 'new-secret' };
			const req = mock<AuthenticatedRequest>({ user: person });

			const result = await controller.saveConfiguration(req, mock<Response>(), payload);

			expect(oidcService.updateConfig).toHaveBeenCalledWith(payload);
			expect(eventService.emit).toHaveBeenCalledWith('sso-settings-updated', {
				user: person,
				protocol: 'oidc',
				loginEnabled: true,
				fieldsChanged: ['clientId', 'loginEnabled', 'clientSecret'],
				publicApi: false,
			});
			const [, eventPayload] = eventService.emit.mock.calls[0];
			expect(JSON.stringify(eventPayload)).not.toContain('new-secret');
			expect(result).toEqual(saved);
		});

		test('leaves the client secret out of the changed fields when the redacted sentinel is submitted', async () => {
			oidcService.getRedactedConfig.mockReturnValueOnce(previous).mockReturnValueOnce(previous);

			await controller.saveConfiguration(
				mock<AuthenticatedRequest>({ user: person }),
				mock<Response>(),
				previous,
			);

			expect(eventService.emit).toHaveBeenCalledWith(
				'sso-settings-updated',
				expect.objectContaining({ loginEnabled: false, fieldsChanged: [] }),
			);
		});

		test('does not emit when the settings are managed by the environment', async () => {
			instanceSettingsLoaderConfig.ssoManagedByEnv = true;
			try {
				await expect(
					controller.saveConfiguration(
						mock<AuthenticatedRequest>({ user: person }),
						mock<Response>(),
						previous,
					),
				).rejects.toThrow(ForbiddenError);
			} finally {
				instanceSettingsLoaderConfig.ssoManagedByEnv = false;
			}

			expect(oidcService.updateConfig).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});
	});
});
