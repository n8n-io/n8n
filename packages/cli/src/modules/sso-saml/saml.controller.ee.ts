import { SamlAcsDto, SamlPreferences, SamlToggleDto } from '@n8n/api-types';
import { EventService, UrlService } from '@n8n/backend-services';
import { InstanceSettingsLoaderConfig } from '@n8n/config';
import { AuthenticatedRequest } from '@n8n/db';
import { Get, Post, RestController, GlobalScope, Body } from '@n8n/decorators';
import { Response } from 'express';
import { CREDENTIAL_BLANKING_VALUE } from 'n8n-workflow';
import querystring from 'querystring';
import type { PostBindingContext } from 'samlify/types/src/entity';
import url from 'url';

import { AuthService } from '@/auth/auth.service';
import { AuthError, ForbiddenError } from '@n8n/errors';
import { validateRedirectUrl } from '@n8n/utils/validate-redirect-url';
import type { LoginFailureReason } from '@/events/maps/relay.event-map';
import { SSO_ACCESS_DENIED_REDIRECT_PATH } from '@/modules/provisioning.ee/constants';
import { SsoAccessDeniedError } from '@/modules/provisioning.ee/errors/sso-access-denied.error';
import { AuthlessRequest } from '@/requests';
import { sendErrorResponse } from '@/response-helper';
import { isSamlLicensedAndEnabled } from '@/sso.ee/sso-helpers';
import { isSsoLoginThroughTrustedSourceEnabled } from '@/sso.ee/sso-trusted-source-flag';
import { getChangedFields } from '@/utils/changed-fields';

import { SamlEmailNotVerifiedError } from './errors/saml-email-not-verified.error';
import { SamlLoginDisabledError } from './errors/saml-login-disabled.error';
import { SamlResponseRejectedError } from './errors/saml-response-rejected.error';
import {
	samlLicensedAndEnabledMiddleware,
	samlLicensedMiddleware,
} from './middleware/saml-enabled-middleware';
import { extractTestIdFromRelayState, isConnectionTestRequest } from './saml-helpers';
import { SamlService } from './saml.service.ee';
import {
	getServiceProviderConfigTestReturnUrl,
	getServiceProviderEntityId,
	getServiceProviderReturnUrl,
} from './service-provider.ee';
import type { SamlLoginBinding } from './types';
import { getInitSSOFormView } from './views/init-sso-post';

/**
 * The bounded reason telemetry reports for a SAML sign-in the service refused. A `ForbiddenError`
 * covers the role mapping that grants no access and an account that may not sign in through SAML.
 * `email_not_verified` is the refused link to an existing user by email.
 */
function samlLoginFailureReason(error: unknown): LoginFailureReason {
	if (error instanceof SamlEmailNotVerifiedError) return 'email_not_verified';
	if (error instanceof ForbiddenError) return 'access_denied';
	if (error instanceof SamlLoginDisabledError) return 'sso_login_disabled';
	if (error instanceof SamlResponseRejectedError && error.category) return error.category;
	return 'other';
}

@RestController('/sso/saml')
export class SamlController {
	constructor(
		private readonly authService: AuthService,
		private readonly samlService: SamlService,
		private readonly urlService: UrlService,
		private readonly eventService: EventService,
		private readonly instanceSettingsLoaderConfig: InstanceSettingsLoaderConfig,
	) {}

	@Get('/metadata', { skipAuth: true })
	async getServiceProviderMetadata(_: AuthlessRequest, res: Response) {
		return res
			.header('Content-Type', 'text/xml')
			.send(this.samlService.getServiceProviderInstance().getMetadata());
	}

	/**
	 * Return SAML config
	 */
	@Get('/config', { middlewares: [samlLicensedMiddleware] })
	@GlobalScope('saml:manage')
	async configGet() {
		const prefs = this.samlService.samlPreferences;
		return {
			...prefs,
			signingPrivateKey: prefs.signingPrivateKey ? CREDENTIAL_BLANKING_VALUE : undefined,
			entityID: getServiceProviderEntityId(),
			returnUrl: getServiceProviderReturnUrl(),
		};
	}

	/**
	 * Set SAML config
	 */
	@Post('/config', { middlewares: [samlLicensedMiddleware] })
	@GlobalScope('saml:manage')
	async configPost(req: AuthenticatedRequest, _res: Response, @Body payload: SamlPreferences) {
		if (this.instanceSettingsLoaderConfig.ssoManagedByEnv) {
			throw new ForbiddenError(
				'SSO configuration is managed via environment variables and cannot be modified through the API',
			);
		}
		const previous = this.samlService.samlPreferences;
		const result = await this.samlService.setSamlPreferences(payload);
		if (!result) return;
		this.eventService.emit('sso-settings-updated', {
			user: req.user,
			protocol: 'saml',
			loginEnabled: result.loginEnabled ?? false,
			fieldsChanged: getChangedFields(previous, result),
			publicApi: false,
		});
		return {
			...result,
			signingPrivateKey: result.signingPrivateKey ? CREDENTIAL_BLANKING_VALUE : undefined,
		};
	}

	/**
	 * Toggle SAML status
	 */
	@Post('/config/toggle', { middlewares: [samlLicensedMiddleware] })
	@GlobalScope('saml:manage')
	async toggleEnabledPost(
		req: AuthenticatedRequest,
		res: Response,
		@Body { loginEnabled }: SamlToggleDto,
	) {
		if (this.instanceSettingsLoaderConfig.ssoManagedByEnv) {
			throw new ForbiddenError(
				'SSO configuration is managed via environment variables and cannot be modified through the API',
			);
		}
		const wasEnabled = this.samlService.samlPreferences.loginEnabled ?? false;
		await this.samlService.setSamlPreferences({ loginEnabled });
		this.eventService.emit('sso-settings-updated', {
			user: req.user,
			protocol: 'saml',
			loginEnabled,
			fieldsChanged: wasEnabled === loginEnabled ? [] : ['loginEnabled'],
			publicApi: false,
		});
		return res.sendStatus(200);
	}

	/**
	 * Assertion Consumer Service endpoint
	 */
	@Get('/acs', { middlewares: [samlLicensedMiddleware], skipAuth: true, usesTemplates: true })
	async acsGet(req: AuthlessRequest, res: Response) {
		return await this.acsHandler(req, res, 'redirect');
	}

	/**
	 * Assertion Consumer Service endpoint
	 */
	@Post('/acs', { middlewares: [samlLicensedMiddleware], skipAuth: true, usesTemplates: true })
	async acsPost(req: AuthlessRequest, res: Response, @Body payload: SamlAcsDto) {
		return await this.acsHandler(req, res, 'post', payload);
	}

	/**
	 * Handles the ACS endpoint for both GET and POST requests
	 * Available if SAML is licensed, even if not enabled to run connection tests
	 * For test connections, returns status 202 if SAML is not enabled
	 *
	 * With `N8N_ENV_FEAT_SSO_TRUSTED_SOURCE`, the trusted source decides a login: a response is
	 * refused with 401 when SAML login is off or no source holds it. After a start that could not
	 * store the SAML settings as a trusted source, the login reads the settings as before. A
	 * connection test does not change.
	 */
	private async acsHandler(
		req: AuthlessRequest,
		res: Response,
		binding: SamlLoginBinding,
		payload: SamlAcsDto = {},
	) {
		const throughTrustedSource =
			!isConnectionTestRequest(payload) && isSsoLoginThroughTrustedSourceEnabled();
		try {
			let metadataOverride: string | undefined;
			if (isConnectionTestRequest(payload)) {
				const testId = extractTestIdFromRelayState(payload.RelayState);
				if (testId) {
					metadataOverride = await this.samlService.consumePendingTestConfig(testId);
				}
			}
			const loginResult = throughTrustedSource
				? await this.samlService.handleSamlLoginThroughTrustedSource(req, binding)
				: {
						...(await this.samlService.handleSamlLogin(req, binding, metadataOverride)),
						ssoLoginPath: 'settings' as const,
					};
			// if RelayState is set to the test connection Url, this is a test connection
			if (isConnectionTestRequest(payload)) {
				const rawAttributesJson = JSON.stringify(loginResult.rawAttributes ?? {}, null, 2);
				if (loginResult.authenticatedUser) {
					return res.render('saml-connection-test-success', {
						...loginResult.attributes,
						rawAttributesJson,
					});
				} else {
					return res.render('saml-connection-test-failed', {
						message: '',
						attributes: loginResult.attributes,
						rawAttributesJson,
					});
				}
			}
			if (loginResult.authenticatedUser) {
				// Only sign in user if SAML is enabled, otherwise treat as test connection
				if (isSamlLicensedAndEnabled()) {
					this.authService.issueCookie(res, loginResult.authenticatedUser, true, req.browserId);
					// Reported after the cookie: a response that only tests the connection is no sign-in.
					this.eventService.emit('user-logged-in', {
						user: loginResult.authenticatedUser,
						authenticationMethod: 'saml',
						ssoLoginPath: loginResult.ssoLoginPath,
					});

					if (loginResult.onboardingRequired) {
						return res.redirect(this.urlService.getInstanceBaseUrl() + '/saml/onboarding');
					} else {
						const safeRedirectUrl = payload.RelayState
							? validateRedirectUrl(payload.RelayState)
							: '/';
						return res.redirect(this.urlService.getInstanceBaseUrl() + safeRedirectUrl);
					}
				} else {
					// SAML login went off after the source allowed this response.
					if (throughTrustedSource) throw new SamlLoginDisabledError();
					return res.status(202).send(loginResult.attributes);
				}
			}
			this.eventService.emit('user-login-failed', {
				userEmail: loginResult.attributes.email ?? 'unknown',
				authenticationMethod: 'saml',
				reasonCode: 'authentication_failed',
			});
			// Need to manually send the error response since we're using templates
			return sendErrorResponse(res, new AuthError('SAML Authentication failed'));
		} catch (error) {
			if (isConnectionTestRequest(payload)) {
				return res.render('saml-connection-test-failed', { message: (error as Error).message });
			}
			this.eventService.emit('user-login-failed', {
				userEmail: error instanceof SamlEmailNotVerifiedError ? error.email : 'unknown',
				authenticationMethod: 'saml',
				reason: (error as Error).message,
				reasonCode: samlLoginFailureReason(error),
			});
			// A login denied by role mapping is not a failure to authenticate: send the
			// user to the sign-in page, which explains they have no access.
			if (error instanceof SsoAccessDeniedError) {
				return res.redirect(this.urlService.getInstanceBaseUrl() + SSO_ACCESS_DENIED_REDIRECT_PATH);
			}
			// Need to manually send the error response since we're using templates
			return sendErrorResponse(
				res,
				new AuthError('SAML Authentication failed: ' + (error as Error).message),
			);
		}
	}

	/**
	 * Access URL for implementing SP-init SSO
	 * This endpoint is available if SAML is licensed and enabled
	 */
	@Get('/initsso', { middlewares: [samlLicensedAndEnabledMiddleware], skipAuth: true })
	async initSsoGet(req: AuthlessRequest<{}, {}, {}, { redirect?: string }>, res: Response) {
		let redirectUrl = req.query.redirect ?? '';
		try {
			const refererUrl = req.headers.referer;
			if (refererUrl) {
				// oxlint-disable-next-line typescript/no-deprecated
				const parsedUrl = url.parse(refererUrl);
				if (parsedUrl?.query) {
					const parsedQueryParams = querystring.parse(parsedUrl.query);
					if (parsedQueryParams.redirect && typeof parsedQueryParams.redirect === 'string') {
						redirectUrl = querystring.unescape(parsedQueryParams.redirect);
					}
				}
			}
		} catch {
			// ignore
		}

		return await this.handleInitSSO(res, validateRedirectUrl(redirectUrl));
	}

	/**
	 * Test SAML config
	 * Accepts metadata from the request body so testing works without saving first.
	 * The metadata is cached for the duration of the test round-trip and looked up
	 * at the ACS endpoint using a token embedded in the RelayState.
	 * This endpoint is available if SAML is licensed and the requestor is an instance owner.
	 */
	@Post('/config/test', { middlewares: [samlLicensedMiddleware] })
	@GlobalScope('saml:manage')
	async configTestPost(_req: AuthenticatedRequest, res: Response, @Body payload: SamlPreferences) {
		let metadata: string | undefined = payload.metadata;
		if (!metadata && payload.metadataUrl) {
			metadata =
				(await this.samlService.fetchMetadataFromUrl(payload.metadataUrl, payload.ignoreSSL)) ??
				undefined;
		}

		let relayState = getServiceProviderConfigTestReturnUrl();
		if (metadata) {
			const testId = await this.samlService.storePendingTestConfig(metadata);
			const relayStateUrl = new URL(relayState);
			relayStateUrl.searchParams.set('t', testId);
			relayState = relayStateUrl.toString();
		}

		const result = await this.samlService.getLoginRequestUrl(
			relayState,
			payload.loginBinding,
			metadata,
		);
		if (result?.binding === 'redirect') {
			return result.context.context;
		} else if (result?.binding === 'post') {
			return res.send(
				getInitSSOFormView(result.context as PostBindingContext, res.locals.cspNonce),
			);
		} else {
			throw new AuthError('SAML redirect failed, please check your SAML configuration.');
		}
	}

	private async handleInitSSO(res: Response, relayState?: string) {
		const result = await this.samlService.getLoginRequestUrl(relayState);
		if (result?.binding === 'redirect') {
			return result.context.context;
		} else if (result?.binding === 'post') {
			return res.send(
				getInitSSOFormView(result.context as PostBindingContext, res.locals.cspNonce),
			);
		} else {
			throw new AuthError('SAML redirect failed, please check your SAML configuration.');
		}
	}
}
