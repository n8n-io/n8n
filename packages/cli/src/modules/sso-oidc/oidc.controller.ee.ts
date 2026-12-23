import { OidcConfigDto } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { EventService, UrlService } from '@n8n/backend-services';
import { GlobalConfig, InstanceSettingsLoaderConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import { AuthenticatedRequest } from '@n8n/db';
import { Body, Get, GlobalScope, Licensed, Post, RestController } from '@n8n/decorators';
import { Request, Response } from 'express';

import { AuthService } from '@/auth/auth.service';
import { OIDC_NONCE_COOKIE_NAME, OIDC_STATE_COOKIE_NAME } from '@/constants';
import { BadRequestError, ForbiddenError } from '@n8n/errors';
import { validateRedirectUrl } from '@n8n/utils/validate-redirect-url';
import {
	SSO_ACCESS_DENIED_REDIRECT_PATH,
	SSO_LOGIN_FAILED_REDIRECT_PATH,
} from '@/modules/provisioning.ee/constants';
import { SsoAccessDeniedError } from '@/modules/provisioning.ee/errors/sso-access-denied.error';
import { AuthlessRequest } from '@/requests';
import { isOidcCurrentAuthenticationMethod } from '@/sso.ee/sso-helpers';
import { getChangedFields } from '@/utils/changed-fields';

import {
	OIDC_CLIENT_SECRET_REDACTED_VALUE,
	OIDC_ID_TOKEN_COOKIE_MAX_BYTES,
	OIDC_ID_TOKEN_COOKIE_NAME,
} from './constants';
import { OidcService } from './oidc.service.ee';
import { renderOidcTestFailure, renderOidcTestSuccess } from './views/oidc-test-result';

@RestController('/sso/oidc')
export class OidcController {
	constructor(
		private readonly oidcService: OidcService,
		private readonly authService: AuthService,
		private readonly eventService: EventService,
		private readonly urlService: UrlService,
		private readonly globalConfig: GlobalConfig,
		private readonly logger: Logger,
		private readonly instanceSettingsLoaderConfig: InstanceSettingsLoaderConfig,
	) {}

	@Get('/config')
	@Licensed('feat:oidc')
	@GlobalScope('oidc:manage')
	async retrieveConfiguration(_req: AuthenticatedRequest) {
		const config = await this.oidcService.loadSavedConfig();
		if (config.clientSecret) {
			config.clientSecret = OIDC_CLIENT_SECRET_REDACTED_VALUE;
		}
		return config;
	}

	@Post('/config')
	@Licensed('feat:oidc')
	@GlobalScope('oidc:manage')
	async saveConfiguration(req: AuthenticatedRequest, _res: Response, @Body payload: OidcConfigDto) {
		if (this.instanceSettingsLoaderConfig.ssoManagedByEnv) {
			throw new ForbiddenError(
				'OIDC configuration is managed via environment variables and cannot be modified through the API',
			);
		}
		const previous = this.oidcService.getRedactedConfig();
		// `updateConfig` swaps the redaction sentinel for the stored secret in place, so decide first.
		const clientSecretSubmitted = payload.clientSecret !== OIDC_CLIENT_SECRET_REDACTED_VALUE;
		await this.oidcService.updateConfig(payload);
		const config = this.oidcService.getRedactedConfig();
		const fieldsChanged = getChangedFields(previous, config);
		if (clientSecretSubmitted) fieldsChanged.push('clientSecret');
		this.eventService.emit('sso-settings-updated', {
			user: req.user,
			protocol: 'oidc',
			loginEnabled: config.loginEnabled,
			fieldsChanged,
			publicApi: false,
		});
		return config;
	}

	@Post('/config/test')
	@Licensed('feat:oidc')
	@GlobalScope('oidc:manage')
	async testConnection(_req: AuthenticatedRequest, res: Response) {
		const authorization = await this.oidcService.generateTestLoginUrl();
		this.setStateAndNonceCookies(res, authorization);
		return { url: authorization.url.toString() };
	}

	@Get('/login', { skipAuth: true })
	@Licensed('feat:oidc')
	async redirectToAuthProvider(req: Request<{}, {}, {}, { redirect?: string }>, res: Response) {
		// Same in-app destination the sign-in page received; the callback redirects there.
		const redirectUrl = validateRedirectUrl(req.query.redirect ?? '');
		const authorization = await this.oidcService.generateLoginUrl(redirectUrl);
		this.setStateAndNonceCookies(res, authorization);
		res.redirect(authorization.url.toString());
	}

	/** The callback reads the signed state and nonce of the login start from these cookies. */
	private setStateAndNonceCookies(
		res: Response,
		{ state, nonce }: { state: string; nonce: string },
	) {
		const { samesite, secure } = this.globalConfig.auth.cookie;
		const options = {
			maxAge: 15 * Time.minutes.toMilliseconds,
			httpOnly: true,
			sameSite: samesite,
			secure,
		};
		res.cookie(OIDC_STATE_COOKIE_NAME, state, options);
		res.cookie(OIDC_NONCE_COOKIE_NAME, nonce, options);
	}

	@Get('/callback', { skipAuth: true, usesTemplates: true })
	@Licensed('feat:oidc')
	async callbackHandler(req: AuthlessRequest, res: Response) {
		const fullUrl = `${this.urlService.getInstanceBaseUrl()}${req.originalUrl}`;
		const callbackUrl = new URL(fullUrl);

		try {
			const state = req.cookies[OIDC_STATE_COOKIE_NAME];

			if (typeof state !== 'string') {
				this.logger.error('State is missing');
				throw new BadRequestError('Invalid state');
			}

			const nonce = req.cookies[OIDC_NONCE_COOKIE_NAME];

			if (typeof nonce !== 'string') {
				this.logger.error('Nonce is missing');
				throw new BadRequestError('Invalid nonce');
			}

			const stateInfo = this.oidcService.verifyState(state);

			res.clearCookie(OIDC_STATE_COOKIE_NAME);
			res.clearCookie(OIDC_NONCE_COOKIE_NAME);

			if (stateInfo.testMode) {
				try {
					const result = await this.oidcService.processTestCallback(callbackUrl, state, nonce);
					return res.send(renderOidcTestSuccess(result, res.locals.cspNonce));
				} catch (error) {
					return res.send(renderOidcTestFailure(error, res.locals.cspNonce));
				}
			}

			const result = await this.oidcService.loginUser(callbackUrl, state, nonce);
			if ('restart' in result) {
				// The trusted source could not sign the user in after the code was used. Record the
				// failed attempt, then start the login again with the saved OIDC settings.
				this.emitLoginFailed(callbackUrl);
				this.setStateAndNonceCookies(res, result.restart);
				return res.redirect(result.restart.url.toString());
			}
			const { user, idToken, loginPath } = result;

			// The login can turn off while the user is at the provider. Check again with the settings
			// of the path that the login used.
			await this.oidcService.assertOidcLoginEnabled(loginPath.path);
			this.authService.issueCookie(res, user, true, req.browserId);

			// Persist the encrypted ID token so a later sign-out can perform OIDC
			// RP-Initiated Logout with the required `id_token_hint`. The cookie's
			// presence also marks this session as OIDC-established, as opposed to
			// e.g. an email session of the instance owner.
			//
			// The user is already authenticated (`issueCookie` above), so any failure
			// storing the token must not fail the login: it only degrades sign-out to a
			// local (n8n-only) logout, same as the oversized-token branch below.
			if (idToken) {
				try {
					const encryptedIdToken = await this.oidcService.encryptIdToken(idToken);
					if (Buffer.byteLength(encryptedIdToken, 'utf8') <= OIDC_ID_TOKEN_COOKIE_MAX_BYTES) {
						const { samesite, secure } = this.globalConfig.auth.cookie;
						res.cookie(OIDC_ID_TOKEN_COOKIE_NAME, encryptedIdToken, {
							maxAge: this.authService.jwtExpiration * Time.seconds.toMilliseconds,
							httpOnly: true,
							sameSite: samesite,
							secure,
						});
					} else {
						this.logger.warn(
							'The OIDC ID token is too large to be stored in a cookie. Signing out will terminate the n8n session but not the OIDC provider session. Consider reducing the claims included in the ID token.',
						);
					}
				} catch (error) {
					this.logger.warn('Failed to store the OIDC ID token; sign-out will be local only', {
						error,
					});
				}
			}
			this.eventService.emit('user-logged-in', {
				user,
				authenticationMethod: 'oidc',
			});

			return res.redirect(validateRedirectUrl(stateInfo.redirectUrl ?? ''));
		} catch (error) {
			if (error instanceof SsoAccessDeniedError) {
				this.eventService.emit('user-login-failed', {
					userEmail: 'unknown',
					authenticationMethod: 'oidc',
					reasonCode: 'access_denied',
				});
				return res.redirect(this.urlService.getInstanceBaseUrl() + SSO_ACCESS_DENIED_REDIRECT_PATH);
			}
			// Any other failure (IdP `error` response, invalid state/nonce, token or
			// userinfo failure) must not dead-end on a blank error page. Record the
			// failed attempt and send the user back to sign-in with a generic error.
			this.logger.error('OIDC callback failed', { error });
			this.emitLoginFailed(callbackUrl);
			return res.redirect(this.urlService.getInstanceBaseUrl() + SSO_LOGIN_FAILED_REDIRECT_PATH);
		}
	}

	/**
	 * Records a failed callback for the audit log, telemetry and metrics. The raw provider
	 * `error_description` is untrusted, so it is never reflected; only the short `error` code is
	 * kept, for the audit reason.
	 */
	private emitLoginFailed(callbackUrl: URL) {
		const errorParam = callbackUrl.searchParams.get('error');
		// An empty `error` value is a malformed response, not a provider error.
		const providerError = errorParam ? errorParam.slice(0, 100) : undefined;
		this.eventService.emit('user-login-failed', {
			userEmail: 'unknown',
			authenticationMethod: 'oidc',
			reason: providerError ?? 'oidc_callback_failed',
			reasonCode: providerError ? 'provider_error' : 'other',
		});
	}

	/**
	 * Signs the user out of n8n and, when the session was established through
	 * OIDC, returns the provider's RP-Initiated Logout URL (built from the
	 * discovered `end_session_endpoint`, including the `id_token_hint`) for
	 * the client to redirect to. The n8n session is always invalidated first,
	 * so whatever happens at the provider afterwards cannot leave a valid n8n
	 * session behind.
	 *
	 * Trade-off: the returned URL carries the ID token as a URL-encoded
	 * `id_token_hint`, so it is handed to page JS (the SPA sets `window.location`
	 * after running its logout hooks / clearing local storage). This is accepted
	 * for client-side RP-logout; moving the hint into a server-issued redirect so
	 * it never reaches a JS-readable body is a possible future hardening.
	 */
	@Post('/logout')
	@Licensed('feat:oidc')
	async logout(req: AuthenticatedRequest, res: Response) {
		await this.authService.invalidateToken(req);
		this.authService.clearCookie(res);

		const encryptedIdToken: unknown = req.cookies[OIDC_ID_TOKEN_COOKIE_NAME];
		res.clearCookie(OIDC_ID_TOKEN_COOKIE_NAME);

		this.eventService.emit('user-logged-out', {
			user: req.user,
			browserId: this.authService.getSession(req)?.browserId,
		});

		// Only sessions established through OIDC carry the ID token cookie:
		// email or LDAP sessions must never trigger a logout at the provider.
		if (
			typeof encryptedIdToken !== 'string' ||
			encryptedIdToken === '' ||
			!isOidcCurrentAuthenticationMethod()
		) {
			return { redirectUrl: null };
		}

		const idToken = await this.oidcService.decryptIdToken(encryptedIdToken);
		if (!idToken) {
			return { redirectUrl: null };
		}

		try {
			const endSessionUrl = await this.oidcService.generateEndSessionUrl(idToken);
			return { redirectUrl: endSessionUrl?.toString() ?? null };
		} catch (error) {
			// The n8n session is already terminated at this point; a failure to
			// reach the provider (e.g. discovery endpoint unavailable) must not
			// fail the sign-out itself.
			this.logger.warn('Failed to build the OIDC RP-initiated logout URL', { error });
			return { redirectUrl: null };
		}
	}
}
