import { Logger } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { OAuthJweServiceProxy } from '@n8n/backend-services/auth';
import type { ClientOAuth2Options, OAuth2CredentialData } from '@n8n/client-oauth2';
import { ClientOAuth2, resolveClientAuthOptions } from '@n8n/client-oauth2';
import { Get, RestController } from '@n8n/decorators';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { scrubSecretsInText } from '@n8n/utils/scrub-secrets';
import { Response } from 'express';
import omit from 'lodash/omit';
import set from 'lodash/set';
import split from 'lodash/split';
import type { ICredentialDataDecryptedObject, IDataObject } from 'n8n-workflow';
import { jsonParse } from 'n8n-workflow';

import { CredentialsOverwrites } from '@/credentials-overwrites';
import { ExternalHooks } from '@/external-hooks';
import { withTokenVersion } from '@/managed-versions';
import {
	isAuthorizationResponseIssuerValid,
	OauthService,
	OauthVersion,
} from '@/oauth/oauth.service';
import { AuthlessRequest, OAuthRequest } from '@/requests';

const REDACTED_VALUE = '[REDACTED]';

function addSensitiveSecret(
	sensitiveValues: Set<string>,
	secret: unknown,
	clientId?: unknown,
): void {
	if (typeof secret !== 'string' || secret.length === 0) return;

	sensitiveValues.add(secret);
	sensitiveValues.add(encodeURIComponent(secret));
	sensitiveValues.add(new URLSearchParams({ v: secret }).toString().slice(2));

	if (typeof clientId === 'string') {
		const basicToken = Buffer.from(`${clientId}:${secret}`).toString('base64');
		sensitiveValues.add(`Basic ${basicToken}`);
		sensitiveValues.add(basicToken);
	}
}

function redactOAuthLogText(value: string, sensitiveValues: ReadonlySet<string>): string {
	let redacted = value;
	if (sensitiveValues.size > 0) {
		// Replace longer values first so e.g. `Basic <base64>` is replaced as one token.
		const sorted = [...sensitiveValues].sort((a, b) => b.length - a.length);
		for (const secret of sorted) {
			if (secret.length > 0 && redacted.includes(secret)) {
				redacted = redacted.replaceAll(secret, REDACTED_VALUE);
			}
		}
	}
	return scrubSecretsInText(redacted);
}

@RestController('/oauth2-credential')
export class OAuth2CredentialController {
	constructor(
		private readonly oauthService: OauthService,
		private readonly logger: Logger,
		private readonly externalHooks: ExternalHooks,
		private readonly oauthJweServiceProxy: OAuthJweServiceProxy,
		private readonly eventService: EventService,
		private readonly credentialsOverwrites: CredentialsOverwrites,
	) {}

	/** Get Authorization url */
	@Get('/auth')
	async getAuthUri(req: OAuthRequest.OAuth2Credential.Auth, res: Response): Promise<string> {
		const credential = await this.oauthService.getCredentialForAuthFlow(req);
		const csrfData = await this.oauthService.buildCsrfStateData(credential, req);
		return await this.oauthService.generateAOauth2AuthUri(credential, csrfData, req, res);
	}

	/** Client ID metadata document (CIMD) that OAuth2 servers fetch to identify n8n */
	@Get('/client-metadata.json', { skipAuth: true, ipRateLimit: true })
	getClientMetadata(_req: AuthlessRequest, res: Response) {
		res.json(this.oauthService.getClientMetadataDocument());
	}

	/** Verify and store app code. Generate access tokens and store for respective credential */
	@Get('/callback', { usesTemplates: true, allowUnauthenticated: true })
	async handleCallback(req: OAuthRequest.OAuth2Credential.Callback, res: Response) {
		let credentialType: string | undefined;
		const sensitiveValues = new Set<string>();
		try {
			const { code, state: encodedState } = req.query;
			if (!code || !encodedState) {
				// An administrator approving an app for a whole organisation is sent back
				// to the same reply URL, and never with a code: that grant lands on the
				// tenant, not on a credential. Without this it reads as a failed sign-in,
				// although it succeeded.
				if (req.query.admin_consent) {
					// `False` is the refusal, and it does not always carry an `error`.
					if (req.query.admin_consent === 'False' || req.query.error) {
						this.logger.error('Administrator consent was refused', {
							error: req.query.error,
							errorDescription: req.query.error_description,
						});
						// The description arrives in the URL, so it stays out of the page.
						return this.oauthService.renderCallbackError(
							res,
							'The administrator did not approve the requested permissions.',
						);
					}
					// Its own page, and a silent one. `oauth-callback` announces success
					// on a channel every credential sign-in listens to, and this route
					// is unauthenticated and carries no state to tie the grant to a
					// credential -- so rendering it would report whichever sign-in
					// happened to be open as connected.
					return res.render('admin-consent-callback');
				}

				const { error, error_description: errorDescription, iss } = req.query;
				if (typeof error === 'string' && error) {
					this.logger.warn('OAuth2 server returned an authorization error', {
						error,
						errorDescription,
						iss,
					});
					// The MCP spec forbids showing error details when `iss` fails validation (RFC 9207).
					const flowState = await this.oauthService.peekCallbackFlowState(encodedState);
					const isIssuerValid = isAuthorizationResponseIssuerValid(flowState, iss);
					const details =
						typeof errorDescription === 'string' && errorDescription ? `: ${errorDescription}` : '';
					const reason = isIssuerValid ? `${error}${details}` : undefined;
					const errorCode = isIssuerValid ? error : undefined;
					return this.oauthService.renderCallbackError(
						res,
						'The OAuth2 server returned an error.',
						reason,
						errorCode,
					);
				}

				return this.oauthService.renderCallbackError(
					res,
					'Insufficient parameters for OAuth2 callback.',
					`Received following query parameters: ${JSON.stringify(req.query)}`,
				);
			}

			const [credential, decryptedDataOriginal, oauthCredentials, state, flowState] =
				await this.oauthService.resolveCredential<OAuth2CredentialData>(req);
			credentialType = credential.type;

			// RFC 9207: do not send the code to a token endpoint when `iss` fails validation.
			// Credentials without automatic registration record no issuer, so n8n cannot check `iss`.
			const isIssuerRecorded = flowState.issuer !== undefined;
			const isIssuerValid = isAuthorizationResponseIssuerValid(flowState, req.query.iss);
			if (isIssuerRecorded && !isIssuerValid) {
				this.logger.warn('OAuth2 authorization response has an unexpected issuer', {
					credentialId: credential.id,
					expectedIssuer: flowState.issuer,
					iss: req.query.iss,
				});
				return this.oauthService.renderCallbackError(
					res,
					'The authorization response came from an unexpected OAuth2 server.',
				);
			}

			if (typeof state.resource === 'string') {
				oauthCredentials.resource = state.resource;
			}

			const oAuthOptions = this.convertCredentialToOptions(oauthCredentials);
			addSensitiveSecret(sensitiveValues, oauthCredentials.clientSecret, oauthCredentials.clientId);
			addSensitiveSecret(sensitiveValues, oAuthOptions.clientSecret, oAuthOptions.clientId);
			addSensitiveSecret(sensitiveValues, oAuthOptions.clientCertificate?.privateKey);
			addSensitiveSecret(sensitiveValues, flowState.codeVerifier);

			const isPkce = oauthCredentials.grantType === 'pkce' || oauthCredentials.usePkce === true;
			const isBodyAuth = oauthCredentials.authentication === 'body';

			const body: Record<string, string> = { ...(oAuthOptions.body ?? {}) };

			if (isPkce) {
				body.code_verifier = flowState.codeVerifier as string;
			}

			if (isBodyAuth) {
				body.client_id = oAuthOptions.clientId;
				if (oAuthOptions.clientSecret) {
					body.client_secret = oAuthOptions.clientSecret;
				}
				// Remove clientSecret so code-flow.ts won't also send it
				// via the Authorization header
				delete oAuthOptions.clientSecret;
			}

			addSensitiveSecret(
				sensitiveValues,
				body.client_secret,
				body.client_id ?? oAuthOptions.clientId,
			);

			let options: Partial<ClientOAuth2Options> = {};
			if (isPkce || isBodyAuth) {
				options = { body };
			}

			await this.externalHooks.run('oauth2.callback', [oAuthOptions]);

			addSensitiveSecret(sensitiveValues, oAuthOptions.clientSecret, oAuthOptions.clientId);
			addSensitiveSecret(
				sensitiveValues,
				oAuthOptions.body?.client_secret,
				oAuthOptions.body?.client_id ?? oAuthOptions.clientId,
			);
			addSensitiveSecret(sensitiveValues, oAuthOptions.headers?.Authorization);

			// The bridge is attached here rather than in the options object so it stays out of
			// the payload handed to external hooks.
			const oAuthObj = new ClientOAuth2({
				...oAuthOptions,
				ssrfBridge: this.oauthService.getSsrfBridge(),
			});

			const queryParameters = req.originalUrl.split('?').splice(1, 1).join('');

			const oauthToken = await oAuthObj.code.getToken(
				`${oAuthOptions.redirectUri as string}?${queryParameters}`,
				options,
			);

			if (Object.keys(req.query).length > 2) {
				set(oauthToken.data, 'callbackQueryString', omit(req.query, 'state', 'code'));
			}

			const rawTokenResponse = oauthToken.data as unknown as IDataObject;
			const tokenResponse: IDataObject =
				oauthCredentials.jweEnabled === true
					? await this.oauthJweServiceProxy.decryptOAuth2TokenData(rawTokenResponse)
					: rawTokenResponse;

			// Only overwrite supplied data as some providers do for example just return the
			// refresh_token on the very first request and not on subsequent ones.
			const oauthTokenData: ICredentialDataDecryptedObject = {
				...this.oauthService.getCarriedOverTokenData(
					credential.type,
					decryptedDataOriginal,
					flowState.managedVersion,
				),
				...tokenResponse,
			} as ICredentialDataDecryptedObject;

			const expiresInSeconds = Number(tokenResponse.expires_in);
			if (Number.isFinite(expiresInSeconds) && expiresInSeconds > 0) {
				oauthTokenData.n8n_expires_at = String(Date.now() + expiresInSeconds * 1000);
			}

			if (typeof state.resource === 'string') {
				oauthTokenData.resource = state.resource;
			}

			// Store the managed app version with the tokens, so every later request of this
			// credential uses the app that issued them.
			const tokenDataToSave =
				flowState.managedVersion === undefined
					? oauthTokenData
					: withTokenVersion(oauthTokenData, flowState.managedVersion);

			if (!state.origin || state.origin === 'static-credential') {
				await this.oauthService.encryptAndSaveData(credential, { oauthTokenData: tokenDataToSave });

				this.logger.debug('OAuth2 callback successful for credential', {
					credentialId: credential.id,
				});

				return res.render('oauth-callback');
			}

			if (state.origin === 'dynamic-credential') {
				if (!state.credentialResolverId || typeof state.credentialResolverId !== 'string') {
					return this.oauthService.renderCallbackError(res, 'Credential resolver ID is required');
				}

				if (
					!state.authorizationHeader ||
					typeof state.authorizationHeader !== 'string' ||
					!state.authorizationHeader.startsWith('Bearer ')
				) {
					return this.oauthService.renderCallbackError(res, 'Authorization header is required');
				}

				await this.oauthService.saveDynamicCredential(
					credential,
					{ oauthTokenData: tokenDataToSave },
					state.authorizationHeader.split('Bearer ')[1],
					state.credentialResolverId,
					(state.authMetadata as Record<string, unknown>) ?? {},
				);

				if (typeof state.userId === 'string') {
					this.eventService.emit('private-credential-user-connected', {
						user: { id: state.userId },
						credentialType: credential.type,
						credentialId: credential.id,
						supportsManagedAuth: this.credentialsOverwrites.supportsManagedAuth(credential.type),
						usesManagedAuth: this.credentialsOverwrites.usesManagedAuth(
							credential.type,
							decryptedDataOriginal,
						),
					});
				}

				return res.render('oauth-callback');
			}
		} catch (e) {
			const error = ensureError(e);
			const oauthErrorDetails = this.oauthService.extractOAuthErrorDetails(error) ?? {};
			const loggedOAuthErrorDetails = {
				...(oauthErrorDetails.errorCode !== undefined
					? { errorCode: redactOAuthLogText(oauthErrorDetails.errorCode, sensitiveValues) }
					: {}),
				...(oauthErrorDetails.errorDescription !== undefined
					? {
							errorDescription: redactOAuthLogText(
								oauthErrorDetails.errorDescription,
								sensitiveValues,
							),
						}
					: {}),
			};
			this.logger.error('OAuth2 callback failed', {
				error,
				cause: error.cause,
				...loggedOAuthErrorDetails,
			});
			return this.oauthService.renderCallbackError(
				res,
				this.oauthService.extractCallbackErrorMessage(error, credentialType),
				this.oauthService.extractCallbackErrorReason(error),
				oauthErrorDetails.errorCode,
			);
		}
	}

	private convertCredentialToOptions(credential: OAuth2CredentialData): ClientOAuth2Options {
		const options: ClientOAuth2Options = {
			clientId: credential.clientId,
			...resolveClientAuthOptions(credential),
			accessTokenUri: credential.accessTokenUrl ?? '',
			authorizationUri: credential.authUrl ?? '',
			authentication: credential.authentication ?? 'header',
			redirectUri: `${this.oauthService.getBaseUrl(OauthVersion.V2)}/callback`,
			scopes: split(credential.scope ?? 'openid', ','),
			scopesSeparator: credential.scope?.includes(',') ? ',' : ' ',
			resource: credential.resource,
			ignoreSSLIssues: credential.ignoreSSLIssues ?? false,
		};

		if (
			credential.additionalBodyProperties &&
			typeof credential.additionalBodyProperties === 'string'
		) {
			const parsedBody = jsonParse<Record<string, string>>(credential.additionalBodyProperties);

			if (parsedBody) {
				options.body = parsedBody;
			}
		}

		return options;
	}
}
