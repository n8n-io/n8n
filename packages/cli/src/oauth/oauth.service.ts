import { isOAuth2ErrorCode } from '@n8n/api-types';
import { LockNamespace, LockService, Logger, SingleFlightLease } from '@n8n/backend-common';
import {
	OutboundHttp,
	SsrfProtectionService,
	type HttpRequestClient,
	type SsrfBridge,
} from '@n8n/backend-network';
import {
	CacheService,
	EventService,
	UrlService,
	CredentialsFinderService,
} from '@n8n/backend-services';
import { OAuthJweServiceProxy } from '@n8n/backend-services/auth';
import { GlobalConfig, SsrfProtectionConfig } from '@n8n/config';
import type { AuthenticatedRequest, CredentialsEntity, ICredentialsDb } from '@n8n/db';
import { CredentialsRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import { isRecord } from '@n8n/utils/is-record';
import Csrf from 'csrf';
import type { Request, Response } from 'express';
import { Credentials } from 'n8n-core';
import type { ICredentialDataDecryptedObject, IWorkflowExecuteAdditionalData } from 'n8n-workflow';
import { jsonParse, MANAGED_VERSION_KEY } from 'n8n-workflow';

import {
	GENERIC_OAUTH2_CREDENTIALS_WITH_EDITABLE_SCOPE,
	RESPONSE_ERROR_MESSAGES,
} from '@/constants';
import { AuthService } from '@/auth/auth.service';
import { CredentialsHelper } from '@/credentials-helper';
import {
	AuthError,
	BadRequestError,
	NotFoundError,
	OperationalError,
	UserError,
} from '@n8n/errors';
import type { OAuthRequest } from '@/requests';
import { extractAccountIdentifierFromData } from '@/oauth/account-identifier';
import { validateOAuthUrl } from '@/oauth/validate-oauth-url';
import * as WorkflowExecuteAdditionalData from '@/workflow-execute-additional-data';
import {
	AuthError as OAuth2AuthError,
	ClientOAuth2,
	resolveClientAuthOptions,
	type ClientOAuth2Options,
	type ClientOAuth2TokenData,
	type OAuth2AuthenticationMethod,
	type OAuth2CredentialData,
	type OAuth2GrantType,
} from '@n8n/client-oauth2';
import {
	oAuthAuthorizationServerMetadataSchema,
	dynamicClientRegistrationResponseSchema,
	type OAuthAuthorizationServerMetadata,
} from '@/controllers/oauth/oauth2-dynamic-client-registration.schema';
import pkceChallenge from 'pkce-challenge';
import * as qs from 'querystring';
import split from 'lodash/split';
import { ExternalHooks } from '@/external-hooks';
import type { RelayEventMap } from '@/events/maps/relay.event-map';
import { createHmac } from 'crypto';
import type { RequestOptions } from 'oauth-1.0a';
import clientOAuth1 from 'oauth-1.0a';
import {
	DCR_MANAGED_CREDENTIAL_FIELDS,
	type DcrManagedCredentialValues,
} from './dcr-managed-fields';
import {
	algorithmMap,
	MAX_CSRF_AGE,
	OauthVersion,
	type CreateCsrfStateData,
	type CsrfState,
	type OAuth1CredentialData,
} from './types';
import { CredentialStoreMetadata } from '@/credentials/dynamic-credential-storage.interface';
import { DynamicCredentialsProxy } from '@/credentials/dynamic-credentials-proxy';
import { OAuthBrowserBindingService } from '@/oauth/oauth-browser-binding.service';
import { Time } from '@n8n/constants';

/**
 * Per-flow OAuth state stored in CacheService, keyed by the CSRF state token.
 * Lives only for the duration of an in-flight OAuth handshake.
 */
export type OauthFlowState = {
	csrfSecret: string;
	/**
	 * The CSRF state payload (credential id, origin, user identity, browser
	 * binding hash, and for dynamic credentials the caller's bearer token).
	 * The callback reads it only from here, never from the `state` URL parameter.
	 */
	stateData?: CreateCsrfStateData;
	/** OAuth2 PKCE verifier, needed to exchange the code in the callback. */
	codeVerifier?: string;
	/**
	 * `issuer` from the validated authorization server metadata. Set only when n8n discovered
	 * the metadata. The callback compares the `iss` of the response to it (RFC 9207).
	 */
	issuer?: string;
	/** The server sends `iss` in every authorization response, so a response without it is invalid. */
	isIssuerParameterRequired?: boolean;
	/** OAuth1 request-token secret, needed to sign the access-token request in the callback. */
	oauthTokenSecret?: string;
	/**
	 * Version of the managed app that the authorization URL was built with. The callback
	 * uses the same app and stores this version. Not set for a user-owned app.
	 */
	managedVersion?: number;
};

/**
 * Validates the `iss` of an authorization response against the recorded issuer
 * (RFC 9207, MCP authorization spec). The comparison is exact, without normalization.
 * When no issuer is recorded, n8n cannot verify a present `iss`, so the result is `false`.
 * Without a flow state, n8n cannot apply the issuer policy, so the result is `false`.
 */
export function isAuthorizationResponseIssuerValid(
	flowState: OauthFlowState | undefined,
	iss: unknown,
): boolean {
	if (!flowState) return false;
	if (iss === undefined) return !flowState.isIssuerParameterRequired;
	return iss === flowState.issuer;
}

type ClientRegistrationResult = Pick<
	RelayEventMap['oauth-client-registered'],
	'method' | 'serverSupportsCimd' | 'serverSupportsDcr'
>;

const OAUTH_FLOW_CACHE_PREFIX = 'oauth:flow:';
const INVALID_CALLBACK_STATE_MESSAGE = 'The OAuth callback state is invalid!';
const OAUTH_REQUEST_TIMEOUT_MS = 30 * Time.seconds.toMilliseconds; // This might be added to a OAuth Config (there is currently none)
const OFFLINE_ACCESS_SCOPE = 'offline_access';

export interface OAuth2CredentialRefreshResult {
	headers: Record<string, string>;
	expiresAt?: number;
	expiresInSeconds?: number;
}

export interface OAuth2CredentialTokenRevision {
	accessToken?: string;
	expiresAt?: number;
}

function getOAuth2AccessToken(tokenData: unknown): string | undefined {
	if (!isRecord(tokenData)) return undefined;
	const accessToken = tokenData.access_token ?? tokenData.accessToken;
	return typeof accessToken === 'string' && accessToken.length > 0 ? accessToken : undefined;
}

/**
 * The access token and expiry of stored OAuth2 token data. `refreshOAuth2CredentialById`
 * compares them, so it does not repeat a refresh that another caller already finished.
 */
export function getOAuth2TokenRevision(tokenData: unknown): OAuth2CredentialTokenRevision {
	const accessToken = getOAuth2AccessToken(tokenData);
	const expiresAt = isRecord(tokenData) ? Number(tokenData.n8n_expires_at) : Number.NaN;
	return {
		...(accessToken ? { accessToken } : {}),
		...(Number.isFinite(expiresAt) ? { expiresAt } : {}),
	};
}

export function shouldSkipAuthOnOAuthCallback() {
	const value = process.env.N8N_SKIP_AUTH_ON_OAUTH_CALLBACK?.toLowerCase() ?? 'false';
	return value === 'true';
}

export const skipAuthOnOAuthCallback = shouldSkipAuthOnOAuthCallback();

export { OauthVersion, type OAuth1CredentialData, type CreateCsrfStateData, type CsrfState };

/**
 * `offline_access` asks the authorization server for a refresh token. It grants no
 * access to the resource, so a protected resource document (RFC 9728) has no reason
 * to list it, and most do not. Taking the resource scopes verbatim therefore drops it
 * even where the authorization server offers it, and the credential is then issued
 * without a refresh token. `shouldRefreshMcpOAuth2Token` returns false without one, so
 * the connection stops working at the first token expiry with nothing to recover it.
 */
function withOfflineAccess(resourceScopes: string[], authServerScopes?: string[]): string[] {
	const offered = authServerScopes?.includes(OFFLINE_ACCESS_SCOPE) ?? false;
	return offered && !resourceScopes.includes(OFFLINE_ACCESS_SCOPE)
		? [...resourceScopes, OFFLINE_ACCESS_SCOPE]
		: resourceScopes;
}

/** The user who started the flow. An externally started dynamic-credential flow has none. */
const csrfUserId = (csrfData: CreateCsrfStateData) =>
	typeof csrfData.userId === 'string' ? csrfData.userId : undefined;

export class InvalidTargetError extends BadRequestError {
	constructor(message: string) {
		super(message, undefined, 'invalid_target');
		this.name = 'InvalidTargetError';
	}
}

export class InvalidOAuthUrlError extends BadRequestError {
	constructor(message: string) {
		super(message);
		this.name = 'InvalidOAuthUrlError';
	}
}

@Service()
export class OauthService {
	private readonly oauth2Refreshes = new SingleFlightLease<OAuth2CredentialRefreshResult | null>();

	constructor(
		protected readonly logger: Logger,
		private readonly lockService: LockService,
		private readonly credentialsHelper: CredentialsHelper,
		private readonly credentialsRepository: CredentialsRepository,
		private readonly credentialsFinderService: CredentialsFinderService,
		private readonly urlService: UrlService,
		private readonly globalConfig: GlobalConfig,
		private readonly externalHooks: ExternalHooks,
		private readonly dynamicCredentialsProxy: DynamicCredentialsProxy,
		private readonly authService: AuthService,
		private readonly oauthJweServiceProxy: OAuthJweServiceProxy,
		private readonly browserBindingService: OAuthBrowserBindingService,
		private readonly eventService: EventService,
		private readonly cacheService: CacheService,
		outboundHttp: OutboundHttp,
		private readonly ssrfProtectionService: SsrfProtectionService,
		private readonly ssrfProtectionConfig: SsrfProtectionConfig,
	) {
		// These URLs can be user-, instance- or remote-server-supplied (discovery /
		// dynamic client registration), so the default safe mode applies. Self-hosted
		// users with an internal OAuth/MCP server are accommodated via the SSRF
		// allowlist config, not by bypassing the guard.
		this.http = outboundHttp.requests({
			timeout: OAUTH_REQUEST_TIMEOUT_MS,
		});
	}

	private readonly http: HttpRequestClient;

	/**
	 * The bridge to hand to `ClientOAuth2` so token endpoint requests are subject to the
	 * same outbound network policy as discovery / dynamic client registration.
	 * `undefined` when the guard is disabled for this instance.
	 */
	getSsrfBridge(): SsrfBridge | undefined {
		return this.ssrfProtectionConfig.enabled ? this.ssrfProtectionService : undefined;
	}

	private oauthFlowCacheKey(token: string): string {
		return `${OAUTH_FLOW_CACHE_PREFIX}${token}`;
	}

	private validateOAuthUrlOrThrow(url: string): void {
		try {
			validateOAuthUrl(url);
		} catch (e) {
			this.logger.error('Invalid OAuth URL', { url, error: e });
			throw e;
		}
	}

	private validateAuthServerUrlOrThrow(url: string): void {
		// NOTE: validateOAuthUrl silently passes undefined/empty strings,
		// but we only call this with a non-empty string from a length‑guarded
		// authorization_servers array. This call is defense‑in‑depth.
		try {
			this.validateOAuthUrlOrThrow(url);
		} catch (error) {
			if (error instanceof BadRequestError) {
				throw new InvalidOAuthUrlError(error.message);
			}
			throw error;
		}
	}

	/**
	 * Normalizes a resource URL by removing trailing slashes.
	 *
	 * RFC 8707 treats the resource indicator as an opaque identifier, and in
	 * theory servers could differentiate between https://example.com and
	 * https://example.com/. In practice, MCP servers consistently treat them as
	 * equivalent, and the n8n server‑side OAuth fix (PR #30558) already applies
	 * the same normalization. We follow that precedent to avoid false mismatches
	 * when users inadvertently add a trailing slash.
	 *
	 * If a real‑world server is discovered that requires exact preservation of
	 * a trailing slash, this normalization should be revisited.
	 *
	 */
	private normalizeResourceUrl(url: string): string {
		return url.trim().replace(/\/+$/, '');
	}

	private parseUrlOriginOrThrow(url: string, message: string): string {
		try {
			return new URL(url).origin;
		} catch (error) {
			this.logger.debug('Invalid OAuth URL format', { url, error });
			throw new InvalidTargetError(message);
		}
	}

	private validateResourceUrlOrThrow(resourceUrl: string): string {
		const normalizedResourceUrl = this.normalizeResourceUrl(resourceUrl);

		try {
			this.validateOAuthUrlOrThrow(normalizedResourceUrl);
			new URL(normalizedResourceUrl);
		} catch (error) {
			this.logger.debug('Invalid OAuth resource URL', { resourceUrl, error });
			throw new InvalidTargetError('Invalid resource URL format.');
		}

		return normalizedResourceUrl;
	}

	private resolveResourceUrl(
		suppliedResourceUrl: string | undefined,
		discoveredResource: string | undefined,
		serverUrl: string,
	): string | undefined {
		if (!suppliedResourceUrl) return discoveredResource;

		if (discoveredResource && suppliedResourceUrl !== discoveredResource) {
			this.logger.debug('OAuth resource URL does not match discovered resource', {
				suppliedResourceUrl,
				discoveredResource,
			});
			throw new InvalidTargetError(
				"The provided resource URL does not match the server's advertised resource.",
			);
		}

		if (!discoveredResource) {
			const resourceOrigin = this.parseUrlOriginOrThrow(
				suppliedResourceUrl,
				'Invalid resource URL format.',
			);
			const serverOrigin = this.parseUrlOriginOrThrow(
				serverUrl,
				'Invalid OAuth server URL format.',
			);

			if (resourceOrigin !== serverOrigin) {
				this.logger.debug('OAuth resource URL origin does not match server URL origin', {
					resourceOrigin,
					serverOrigin,
				});
				throw new InvalidTargetError('Resource URL origin must match the server URL origin.');
			}
		}

		return suppliedResourceUrl;
	}

	getBaseUrl(oauthVersion: OauthVersion) {
		const restUrl = `${this.urlService.getInstanceBaseUrl()}/${this.globalConfig.endpoints.rest}`;
		return `${restUrl}/oauth${oauthVersion}-credential`;
	}

	async getCredentialForAuthFlow(
		req: OAuthRequest.OAuth1Credential.Auth | OAuthRequest.OAuth2Credential.Auth,
	): Promise<CredentialsEntity> {
		const { id: credentialId } = req.query;

		if (!credentialId) {
			throw new BadRequestError('Required credential ID is missing');
		}

		// Private credentials are connected per-user, so executing users can authorize
		// their own account without edit rights. Shared/static credentials store the
		// token on the shared credential itself, so connecting them still requires edit.
		const existingCredential = await this.credentialsFinderService.findById(credentialId, {
			includeInstanceCredentials: true,
		});
		const requiredScope = existingCredential?.isResolvable
			? 'credential:connect'
			: 'credential:update';

		const credential = await this.credentialsFinderService.findCredentialForUser(
			credentialId,
			req.user,
			[requiredScope],
			{ includeInstanceCredentials: true },
		);

		if (!credential) {
			this.logger.error(
				'OAuth credential authorization failed because the current user does not have the correct permissions',
				{ userId: req.user.id, credentialId },
			);
			throw new NotFoundError(RESPONSE_ERROR_MESSAGES.NO_CREDENTIAL);
		}

		return credential;
	}

	async buildCsrfStateData(
		credential: CredentialsEntity,
		req: OAuthRequest.OAuth1Credential.Auth | OAuthRequest.OAuth2Credential.Auth,
	): Promise<CreateCsrfStateData> {
		if (credential.isResolvable) {
			const resolverId = this.dynamicCredentialsProxy.getSystemResolverId();
			if (resolverId !== null) {
				const cookieToken = this.authService.getCookieToken(req as Request);
				if (cookieToken) {
					return {
						cid: credential.id,
						origin: 'dynamic-credential',
						userId: req.user.id,
						credentialResolverId: resolverId,
						authorizationHeader: `Bearer ${cookieToken}`,
						authMetadata: { source: 'manual-execution' },
					};
				}
			}
		}
		return {
			cid: credential.id,
			origin: 'static-credential',
			userId: req.user.id,
		};
	}

	/** `userId` names the user on a policy block while the credential is decrypted. */
	protected async getAdditionalData(userId?: string) {
		return await WorkflowExecuteAdditionalData.getBase({ userId });
	}

	/**
	 * Allow decrypted data to evaluate expressions that include $secrets and apply overwrites
	 */
	protected async getDecryptedDataForAuthUri(
		credential: ICredentialsDb,
		additionalData: IWorkflowExecuteAdditionalData,
		managedVersion?: number,
	) {
		return await this.getDecryptedData(credential, additionalData, false, managedVersion);
	}

	/**
	 * Do not apply overwrites here because that removes the CSRF state, and breaks the oauth flow
	 */
	protected async getDecryptedDataForCallback(
		credential: ICredentialsDb,
		additionalData: IWorkflowExecuteAdditionalData,
	) {
		return await this.getDecryptedData(credential, additionalData, true);
	}

	private async getDecryptedData(
		credential: ICredentialsDb,
		additionalData: IWorkflowExecuteAdditionalData,
		raw: boolean,
		managedVersion?: number,
	) {
		return await this.credentialsHelper.getDecrypted(
			additionalData,
			credential,
			credential.type,
			'internal',
			undefined,
			raw,
			undefined,
			{ managedVersion },
		);
	}

	protected async applyDefaultsAndOverwrites<T>(
		credential: ICredentialsDb,
		decryptedData: ICredentialDataDecryptedObject,
		additionalData: IWorkflowExecuteAdditionalData,
		managedVersion?: number,
	) {
		await this.credentialsHelper.limitExternalSecretProvidersToCredentialProject(
			additionalData,
			credential.id,
		);
		return (await this.credentialsHelper.applyDefaultsAndOverwrites(
			additionalData,
			decryptedData,
			credential.type,
			'internal',
			undefined,
			undefined,
			managedVersion,
		)) as unknown as T;
	}

	async encryptAndSaveData(
		credential: ICredentialsDb,
		toUpdate: ICredentialDataDecryptedObject,
		toDelete: string[] = [],
	) {
		const identifier = extractAccountIdentifierFromData(toUpdate);
		if (identifier) {
			toUpdate.accountIdentifier = identifier;
		}

		const credentials = new Credentials(credential, credential.type, credential.data);
		await credentials.updateData(toUpdate, toDelete);
		// Ciphertext only. `name` and `type` would be written back unchanged, and a payload
		// that cannot carry `type` keeps this off the sealed `credentialSave` path.
		// Only a token ends the pending state: dynamic client registration writes
		// client data through here before the user has seen the consent screen.
		const update: Pick<ICredentialsDb, 'data' | 'updatedAt'> &
			Partial<Pick<CredentialsEntity, 'pendingAuthorizationExpiresAt'>> = {
			data: credentials.getDataToSave().data,
			...(toUpdate.oauthTokenData !== undefined && { pendingAuthorizationExpiresAt: null }),
			updatedAt: new Date(),
		};
		await this.credentialsRepository.update(credential.id, update);
	}

	/** Get a credential without user check */
	protected async getCredentialWithoutUser(
		credentialId: string,
		options: { onlyProjectCredentials?: boolean } = {},
	): Promise<CredentialsEntity | null> {
		return await this.credentialsRepository.findOneBy({
			id: credentialId,
			...(options.onlyProjectCredentials ? { usageScope: 'project' as const } : {}),
		});
	}

	/**
	 * Mint a CSRF secret and the matching `state` URL parameter. The state carries
	 * only the signed token and a timestamp — the rest of the flow payload is stashed
	 * server-side in the per-flow cache (see {@link storeOauthFlowState}) so the
	 * authorization URL does not balloon with an encrypted blob.
	 */
	async createCsrfState(): Promise<[string, string, string]> {
		const token = new Csrf();
		const csrfSecret = token.secretSync();
		const stateToken = token.create(csrfSecret);
		const state: CsrfState = {
			token: stateToken,
			createdAt: Date.now(),
		};

		const base64State = Buffer.from(JSON.stringify(state)).toString('base64');
		return [csrfSecret, base64State, stateToken];
	}

	/**
	 * Stash per-flow OAuth state (CSRF secret + optional PKCE verifier) in the cache
	 * keyed by the CSRF state token. Replaces the previous behavior of writing this
	 * state to the shared CredentialsEntity.data — which races when multiple users
	 * initiate OAuth against the same credential blueprint.
	 */
	async storeOauthFlowState(stateToken: string, flowState: OauthFlowState): Promise<void> {
		await this.cacheService.set(this.oauthFlowCacheKey(stateToken), flowState, MAX_CSRF_AGE);
	}

	/**
	 * Read the per-flow OAuth state without consuming it. Used while decoding the
	 * callback `state` to recover the flow payload; the entry is still consumed
	 * (deleted) later by {@link consumeOauthFlowState}.
	 */
	protected async peekOauthFlowState(stateToken: string): Promise<OauthFlowState | undefined> {
		return await this.cacheService.get<OauthFlowState>(this.oauthFlowCacheKey(stateToken));
	}

	/** Reads the flow state of an encoded callback `state` without consuming it. */
	async peekCallbackFlowState(encodedState: unknown): Promise<OauthFlowState | undefined> {
		if (typeof encodedState !== 'string') return undefined;
		const decoded = jsonParse<unknown>(Buffer.from(encodedState, 'base64').toString(), {
			fallbackValue: null,
		});
		if (!isRecord(decoded) || typeof decoded.token !== 'string') return undefined;
		return await this.peekOauthFlowState(decoded.token);
	}

	/**
	 * Read and consume the per-flow OAuth state. Consume-once: the entry is deleted
	 * after a successful read to prevent replay.
	 */
	async consumeOauthFlowState(stateToken: string): Promise<OauthFlowState | undefined> {
		const key = this.oauthFlowCacheKey(stateToken);
		const value = await this.cacheService.get<OauthFlowState>(key);
		if (value === undefined) return undefined;
		await this.cacheService.delete(key);
		return value;
	}

	protected async decodeCsrfState(
		encodedState: unknown,
		req: AuthenticatedRequest,
	): Promise<[CsrfState & CreateCsrfStateData, CredentialsEntity | null]> {
		// The query parser can also produce an array or an object for `state`.
		if (typeof encodedState !== 'string') {
			throw new BadRequestError(INVALID_CALLBACK_STATE_MESSAGE);
		}
		const decoded = jsonParse<unknown>(Buffer.from(encodedState, 'base64').toString(), {
			fallbackValue: null,
		});
		if (!isRecord(decoded) || typeof decoded.token !== 'string') {
			throw new BadRequestError(INVALID_CALLBACK_STATE_MESSAGE);
		}

		// The CSRF state payload lives only in the per-flow cache, keyed by the state
		// token. Other fields in the URL state are ignored. A missing entry means the
		// flow never existed, was already consumed, or expired. All invalid states
		// produce the same error.
		const flowState = await this.peekOauthFlowState(decoded.token);
		const stateData = flowState?.stateData;
		if (!stateData || typeof stateData.cid !== 'string') {
			throw new BadRequestError(INVALID_CALLBACK_STATE_MESSAGE);
		}

		const csrfState: CsrfState = {
			token: decoded.token,
			createdAt: typeof decoded.createdAt === 'number' ? decoded.createdAt : 0,
		};

		// Browser binding check runs before any origin-specific branch, so that
		// dynamic-credential and N8N_SKIP_AUTH_ON_OAUTH_CALLBACK flows — which
		// otherwise have no user-identity check at callback time — are also
		// protected. A bindingHash is only set when binding was enabled at /auth;
		// states without it pre-date the feature and are accepted.
		if (typeof stateData.bindingHash === 'string' && stateData.bindingHash.length > 0) {
			const result = this.browserBindingService.verifyBinding(req, stateData.bindingHash);
			if (!result.ok) {
				this.eventService.emit('oauth-callback-binding-rejected', {
					reason: result.reason,
					credentialId: stateData.cid,
					origin: stateData.origin,
				});
				throw new AuthError(
					'This OAuth flow was started in a different browser. Please retry from your original window.',
				);
			}
		}

		// Dynamic credentials: the credential may be shared, so there is no per-user
		// ownership check. But a userId in the state means an n8n user started the flow
		// (editor connect, chat-hub, or a user-bound short link), and the callback must
		// run as that same user. This stops a completion from another browser binding the
		// provider tokens to the initiator. The legitimate surfaces all carry that
		// session, so a sessionless completion is the attack. The static-callback skip
		// flag does not relax this: a dynamic flow that cannot carry the session uses
		// N8N_OAUTH_BROWSER_BINDING instead. Externally started flows (external-subject
		// resolvers) carry no userId and keep the unauthenticated path.
		if (stateData.origin === 'dynamic-credential') {
			if (stateData.userId !== undefined && stateData.userId !== req.user?.id) {
				throw new AuthError('Unauthorized');
			}
			return [
				{ ...csrfState, ...stateData },
				await this.getCredentialWithoutUser(stateData.cid, { onlyProjectCredentials: true }),
			];
		}

		// Static credentials: skip user validation only when N8N_SKIP_AUTH_ON_OAUTH_CALLBACK is true (e.g. embed/iframe)
		if (skipAuthOnOAuthCallback) {
			return [{ ...csrfState, ...stateData }, await this.getCredentialWithoutUser(stateData.cid)];
		}

		if (req.user?.id === undefined || stateData.userId !== req.user.id) {
			throw new AuthError('Unauthorized');
		}

		const credential = await this.credentialsFinderService.findCredentialForUser(
			stateData.cid,
			req.user,
			['credential:update'],
			{ includeInstanceCredentials: true },
		);

		return [{ ...csrfState, ...stateData }, credential];
	}

	protected verifyCsrfState(flowState: OauthFlowState | undefined, state: CsrfState): boolean {
		// Expiry is enforced by the cache TTL (MAX_CSRF_AGE): an expired flow is evicted
		// and surfaces here as `flowState === undefined`. So a missing entry covers both
		// "never existed / already consumed" (replay) and "expired".
		if (!flowState) return false;

		const token = new Csrf();

		return (
			typeof flowState.csrfSecret === 'string' && token.verify(flowState.csrfSecret, state.token)
		);
	}

	async resolveCredential<T>(
		req: OAuthRequest.OAuth1Credential.Callback | OAuthRequest.OAuth2Credential.Callback,
	): Promise<
		[
			CredentialsEntity,
			ICredentialDataDecryptedObject,
			T,
			CsrfState & CreateCsrfStateData,
			OauthFlowState,
		]
	> {
		const { state: encodedState } = req.query;
		const [state, credential] = await this.decodeCsrfState(encodedState, req);
		if (!credential) {
			throw new NotFoundError(RESPONSE_ERROR_MESSAGES.NO_CREDENTIAL);
		}

		// The flow state pins the managed app that the authorization URL used, so it is
		// read before the credential data is resolved.
		const flowState = await this.consumeOauthFlowState(state.token);

		if (!flowState || !this.verifyCsrfState(flowState, state)) {
			throw new BadRequestError(INVALID_CALLBACK_STATE_MESSAGE);
		}

		// The state holds the verified starter; the callback request may carry no user at all.
		const additionalData = await this.getAdditionalData(csrfUserId(state));
		const decryptedDataOriginal = await this.getDecryptedDataForCallback(
			credential,
			additionalData,
		);

		const oauthCredentials = await this.applyDefaultsAndOverwrites<T>(
			credential,
			decryptedDataOriginal,
			additionalData,
			flowState.managedVersion,
		);

		return [credential, decryptedDataOriginal, oauthCredentials, state, flowState];
	}

	/**
	 * The stored token data that a new token can build on, for providers that omit fields such as
	 * `refresh_token` on a repeat grant. The data belongs to one app, so it is kept only when the
	 * new connection uses that same app. After a change of app or version the connection is fresh.
	 */
	getCarriedOverTokenData(
		credentialType: string,
		storedData: ICredentialDataDecryptedObject,
		managedVersion: number | undefined,
	): Record<string, unknown> {
		const { oauthTokenData } = storedData;
		if (!isRecord(oauthTokenData)) return {};

		const storedVersion = this.credentialsHelper.getBoundVersion(credentialType, storedData);
		if (storedVersion !== managedVersion) return {};

		// The version is set again from the flow state, so an old one must not survive.
		const { [MANAGED_VERSION_KEY]: _version, ...tokenData } = oauthTokenData;
		return tokenData;
	}

	renderCallbackError(res: Response, message: string, reason?: string, code?: string) {
		const safeCode = isOAuth2ErrorCode(code) ? code : undefined;
		res.render('oauth-error-callback', {
			error: { message, reason, ...(safeCode ? { code: safeCode } : {}) },
		});
	}

	/**
	 * Extract the provider's OAuth2 error code and description from an `AuthError`.
	 * `Logger.serializeError` drops `AuthError.body`, so callers log both fields as
	 * top-level metadata while only `errorCode` is passed to the callback error page.
	 */
	extractOAuthErrorDetails(error: Error): {
		errorCode?: string;
		errorDescription?: string;
	} {
		if (!(error instanceof OAuth2AuthError) || !isRecord(error.body)) {
			return {};
		}

		const details: { errorCode?: string; errorDescription?: string } = {};
		if (typeof error.body.error === 'string' && error.body.error.length > 0) {
			details.errorCode = error.body.error;
		}
		if (
			typeof error.body.error_description === 'string' &&
			error.body.error_description.length > 0
		) {
			details.errorDescription = error.body.error_description;
		}
		return details;
	}

	/**
	 * Derive the heading for the OAuth callback error page.
	 * Some token endpoints (e.g. Meta Graph API) send `error` as an object with its own text.
	 * The page shows that text only when the credential type fixes the token endpoint,
	 * so a user cannot point the request at a host of their choice.
	 * Callers log the full error before rendering.
	 */
	extractCallbackErrorMessage(error: Error, credentialType?: string): string {
		const hasServerText = error instanceof OAuth2AuthError && error.fromErrorObject;
		if (hasServerText && !(credentialType && this.hasFixedTokenEndpoint(credentialType))) {
			return 'The OAuth2 server rejected the token request';
		}
		return error.message;
	}

	/**
	 * Derive a human-readable reason for the OAuth callback error page.
	 * Surfaces the fixed OAuth2 error code when the authorization server returned one,
	 * then falls back to the wrapped `cause` chain so errors like
	 * {@link CredentialStorageError} surface their root cause instead of rendering an
	 * empty "More details" section.
	 *
	 * The reason is rendered into a page, so it is limited to values n8n produces or a
	 * known OAuth2 code — never free-form content read back from the token endpoint.
	 * Callers log the full error before rendering.
	 */
	extractCallbackErrorReason(error: Error): string | undefined {
		if (error instanceof OAuth2AuthError) {
			return this.extractOAuthErrorDetails(error).errorCode;
		}

		const causes: string[] = [];
		let cause: unknown = error.cause;
		while (cause instanceof Error) {
			causes.push(cause.message);
			cause = cause.cause;
		}

		return causes.length ? causes.join(': ') : undefined;
	}

	/**
	 * The OAuth credentials of an existing connection. A managed app is the one that the
	 * credential stores.
	 */
	async getOAuthCredentials<T>(credential: CredentialsEntity, userId?: string): Promise<T> {
		const additionalData = await this.getAdditionalData(userId);
		const decryptedData = await this.loadCredentialData(credential, additionalData);

		return await this.applyDefaultsAndOverwrites<T>(credential, decryptedData, additionalData);
	}

	/**
	 * The OAuth credentials for a new connection. A managed app is the default one, also when
	 * the credential is connected to another one. `managedVersion` is the version of that app,
	 * or `undefined` for a user-owned app. Store it with the tokens.
	 */
	async getNewConnectionCredentials<T>(
		credential: CredentialsEntity,
		userId?: string,
	): Promise<{ oauthCredentials: T; managedVersion?: number }> {
		const additionalData = await this.getAdditionalData(userId);

		// The stored data has no overwrite applied. Whether the credential uses a managed app
		// follows from its own client fields, which an overwrite would fill.
		const storedData = await this.getDecryptedDataForCallback(credential, additionalData);
		const managedVersion = this.credentialsHelper.getNewConnectionVersion(
			credential.type,
			storedData,
		);

		const decryptedData = await this.loadCredentialData(credential, additionalData, managedVersion);
		const oauthCredentials = await this.applyDefaultsAndOverwrites<T>(
			credential,
			decryptedData,
			additionalData,
			managedVersion,
		);

		return { oauthCredentials, managedVersion };
	}

	private async loadCredentialData(
		credential: CredentialsEntity,
		additionalData: IWorkflowExecuteAdditionalData,
		managedVersion?: number,
	) {
		const decryptedDataOriginal = await this.getDecryptedDataForAuthUri(
			credential,
			additionalData,
			managedVersion,
		);

		// At some point in the past we saved hidden scopes to credentials (but shouldn't)
		// Delete scope before applying defaults to make sure new scopes are present on reconnect
		// Skip the cleanup when the credential exposes scope as user-editable (directly or via
		// inheritance) so that manually entered scopes survive reconnects.
		// For managed credentials we always strip the scope so that the pre-registered default
		// scope on n8n's OAuth app is used, regardless of credential type.
		const userCanEditScope =
			GENERIC_OAUTH2_CREDENTIALS_WITH_EDITABLE_SCOPE.includes(credential.type) ||
			this.hasEditableScopeProperty(credential.type);

		if (
			decryptedDataOriginal?.scope &&
			credential.type.includes('OAuth2') &&
			(credential.isManaged || !userCanEditScope)
		) {
			delete decryptedDataOriginal.scope;
		}

		return decryptedDataOriginal;
	}

	private credentialIsAccessibleToProject(credential: CredentialsEntity, projectId: string) {
		return credential.isGlobal || (credential.shared ?? []).some((s) => s.projectId === projectId);
	}

	private resolveOAuth2Resource(
		oauthCredentials: OAuth2CredentialData,
		oauthTokenData: ClientOAuth2TokenData,
	) {
		// oauthTokenData.resource: persisted resource from the original token exchange.
		// oauthCredentials.resource: resolved resource from discovery/validation during setup.
		// oauthCredentials.resourceUrl: raw credential input used before a resolved value exists.
		return oauthTokenData.resource ?? oauthCredentials.resource ?? oauthCredentials.resourceUrl;
	}

	private createOAuth2ClientForRefresh(oauthCredentials: OAuth2CredentialData, resource?: string) {
		if (!oauthCredentials.clientId || !oauthCredentials.accessTokenUrl) {
			throw new UserError(
				'This credential is missing its OAuth client details. Reconnect it to continue.',
			);
		}

		const scopes = oauthCredentials.scope
			?.split(' ')
			.map((s) => s.trim())
			.filter(Boolean);

		return new ClientOAuth2({
			clientId: oauthCredentials.clientId,
			...resolveClientAuthOptions(oauthCredentials),
			accessTokenUri: oauthCredentials.accessTokenUrl,
			scopes: scopes?.length ? scopes : undefined,
			...(resource ? { resource } : {}),
			ignoreSSLIssues: oauthCredentials.ignoreSSLIssues,
			authentication: oauthCredentials.authentication ?? 'header',
			ssrfBridge: this.getSsrfBridge(),
		});
	}

	private mergeRefreshedOAuthTokenData(
		oauthTokenData: ClientOAuth2TokenData,
		refreshedData: ClientOAuth2TokenData,
		resource?: string,
	) {
		const merged = {
			...oauthTokenData,
			...refreshedData,
			...(!refreshedData.resource && resource ? { resource } : {}),
		};
		const expiresInSeconds = Number(merged.expires_in);
		return Number.isFinite(expiresInSeconds) && expiresInSeconds > 0
			? {
					...merged,
					n8n_expires_at: String(Date.now() + expiresInSeconds * 1000),
				}
			: merged;
	}

	private oauth2TokenRevisionChanged(
		initial: OAuth2CredentialTokenRevision,
		current: ClientOAuth2TokenData,
	): boolean {
		const currentRevision = getOAuth2TokenRevision(current);
		return (
			initial.accessToken !== currentRevision.accessToken ||
			initial.expiresAt !== currentRevision.expiresAt
		);
	}

	private buildOAuth2RefreshResult(
		tokenData: ClientOAuth2TokenData,
		accessToken = getOAuth2AccessToken(tokenData),
	): OAuth2CredentialRefreshResult | null {
		if (!accessToken) return null;

		const expiresAt = Number(tokenData.n8n_expires_at);
		const expiresInSeconds = Number(tokenData.expires_in);
		return {
			headers: { Authorization: `Bearer ${accessToken}` },
			...(Number.isFinite(expiresAt) ? { expiresAt } : {}),
			...(Number.isFinite(expiresInSeconds) && expiresInSeconds > 0 ? { expiresInSeconds } : {}),
		};
	}

	private isRevokedOAuth2GrantError(error: unknown): boolean {
		if (!(error instanceof OAuth2AuthError)) return false;
		return (error.body as { error?: unknown } | undefined)?.error === 'invalid_grant';
	}

	/**
	 * Refresh the OAuth2 token stored on a credential by ID. Save the new token data.
	 * Return the auth headers and expiry time for outbound requests.
	 */
	async refreshOAuth2CredentialById(
		credentialId: string,
		projectId: string,
		knownTokenRevision?: OAuth2CredentialTokenRevision,
	): Promise<OAuth2CredentialRefreshResult | null> {
		const credential = await this.credentialsRepository.findOne({
			where: { id: credentialId, usageScope: 'project' },
			relations: { shared: true },
		});
		if (!credential) return null;

		if (!this.credentialIsAccessibleToProject(credential, projectId)) return null;

		const oauthCredentials = await this.getOAuthCredentials<OAuth2CredentialData>(credential);
		const oauthTokenData = oauthCredentials.oauthTokenData as ClientOAuth2TokenData | undefined;
		if (!oauthTokenData) return null;
		const tokenRevision = knownTokenRevision ?? getOAuth2TokenRevision(oauthTokenData);

		let lostLeaseToHolder = false;

		// Never throws: a failure here must not hide the refresh error, so it is only logged.
		const readNewerStoredTokenData = async (): Promise<ClientOAuth2TokenData | undefined> => {
			try {
				if (lostLeaseToHolder) {
					// Only waits for the lock holder to save its token. The read below decides, not the wait.
					await this.lockService
						.withLease(LockNamespace.CREDENTIALS, credentialId, async () => {}, {
							waitTimeoutMs: 5_000,
						})
						.catch(() => {});
				}
				const storedCredential = await this.credentialsRepository.findOne({
					where: { id: credentialId, usageScope: 'project' },
					relations: { shared: true },
				});
				if (!storedCredential) return undefined;
				if (!this.credentialIsAccessibleToProject(storedCredential, projectId)) return undefined;

				const storedOAuthCredentials =
					await this.getOAuthCredentials<OAuth2CredentialData>(storedCredential);
				const storedTokenData = storedOAuthCredentials.oauthTokenData as
					| ClientOAuth2TokenData
					| undefined;
				if (storedTokenData && this.oauth2TokenRevisionChanged(tokenRevision, storedTokenData)) {
					return storedTokenData;
				}
				return undefined;
			} catch (error) {
				this.logger.warn('Could not read the stored OAuth2 token after a failed refresh', {
					credentialId,
					error: error instanceof Error ? error.message : String(error),
				});
				return undefined;
			}
		};

		const runRefresh = async (): Promise<OAuth2CredentialRefreshResult | null> => {
			const currentCredential = await this.credentialsRepository.findOne({
				where: { id: credentialId, usageScope: 'project' },
				relations: { shared: true },
			});
			if (!currentCredential) return null;
			if (!this.credentialIsAccessibleToProject(currentCredential, projectId)) return null;

			const currentOAuthCredentials =
				await this.getOAuthCredentials<OAuth2CredentialData>(currentCredential);
			const currentTokenData = currentOAuthCredentials.oauthTokenData as
				| ClientOAuth2TokenData
				| undefined;
			if (!currentTokenData) return null;

			if (this.oauth2TokenRevisionChanged(tokenRevision, currentTokenData)) {
				return this.buildOAuth2RefreshResult(currentTokenData);
			}

			const resource = this.resolveOAuth2Resource(currentOAuthCredentials, currentTokenData);
			const oAuthClient = this.createOAuth2ClientForRefresh(currentOAuthCredentials, resource);
			const token = oAuthClient.createToken(
				{
					...currentTokenData,
					...(currentTokenData.access_token ? { access_token: currentTokenData.access_token } : {}),
					...(currentTokenData.refresh_token
						? { refresh_token: currentTokenData.refresh_token }
						: {}),
				},
				currentTokenData.token_type,
			);

			let refreshed;
			try {
				refreshed =
					currentOAuthCredentials.grantType === 'clientCredentials'
						? await token.client.credentials.getToken()
						: await token.refresh();
			} catch (error) {
				const isRevoked = this.isRevokedOAuth2GrantError(error);
				if (lostLeaseToHolder || isRevoked) {
					const storedTokenData = await readNewerStoredTokenData();
					const result = storedTokenData && this.buildOAuth2RefreshResult(storedTokenData);
					if (result) return result;
				}
				if (isRevoked) {
					throw new UserError('This credential needs to be reconnected.', { cause: error });
				}
				this.logger.warn('Failed to refresh OAuth2 token for credential', {
					credentialId,
					error: error instanceof Error ? error.message : String(error),
				});
				return null;
			}

			const refreshedTokenData = this.mergeRefreshedOAuthTokenData(
				currentTokenData,
				refreshed.data,
				resource,
			);

			try {
				await this.encryptAndSaveData(currentCredential, { oauthTokenData: refreshedTokenData });
			} catch (error) {
				this.logger.warn('Refreshed OAuth2 token but failed to persist new token data', {
					credentialId,
					error: error instanceof Error ? error.message : String(error),
				});
				throw new OperationalError('Could not save the refreshed OAuth2 token.', { cause: error });
			}

			return this.buildOAuth2RefreshResult(refreshedTokenData, refreshed.accessToken);
		};

		return await this.oauth2Refreshes.run(credentialId, runRefresh, {
			lockService: this.lockService,
			namespace: LockNamespace.CREDENTIALS,
			waitTimeoutMs: 10_000,
			leaseTtlMs: 30_000,
			onLeaseTimeout: (error) => {
				lostLeaseToHolder = error.sawContention;
				this.logger.warn('Refreshing the OAuth2 credential without cross-process coordination', {
					credentialId,
					error: error.message,
				});
			},
		});
	}

	/**
	 * Whether the credential type sets `accessTokenUrl` to a static hidden value.
	 * Stored data never overrides a hidden endpoint (see `OAUTH_PINNED_FIELDS`).
	 */
	private hasFixedTokenEndpoint(credentialType: string): boolean {
		try {
			const tokenUrl = this.credentialsHelper
				.getCredentialsProperties(credentialType)
				.find((property) => property.name === 'accessTokenUrl');
			return (
				tokenUrl?.type === 'hidden' &&
				typeof tokenUrl.default === 'string' &&
				!tokenUrl.default.startsWith('=')
			);
		} catch {
			return false;
		}
	}

	/**
	 * Checks whether the credential type (after merging inherited properties) exposes
	 * a user-editable `scope` property. A property is considered editable when it is
	 * defined and its `type` is not `'hidden'`.
	 */
	private hasEditableScopeProperty(credentialType: string): boolean {
		try {
			const properties = this.credentialsHelper.getCredentialsProperties(credentialType);
			const scopeProperty = properties.find((property) => property.name === 'scope');
			return scopeProperty !== undefined && scopeProperty.type !== 'hidden';
		} catch {
			return false;
		}
	}

	private async discoverAndResolveResource(
		oauthCredentials: OAuth2CredentialData,
		csrfData: CreateCsrfStateData,
		authorizationServerUrl: string,
	): Promise<{
		authorizationServerUrl: string;
		discoveredResource: string | undefined;
		discoveredScopes: string[] | undefined;
	}> {
		let discoveredResource: string | undefined;
		let discoveredScopes: string[] | undefined;
		let suppliedResourceUrl: string | undefined;

		if (oauthCredentials.resourceUrl) {
			suppliedResourceUrl = this.validateResourceUrlOrThrow(oauthCredentials.resourceUrl);
		}

		try {
			const protectedResourceMetadata = await this.discoverProtectedResourceMetadata(
				oauthCredentials.serverUrl!,
			);

			if (oauthCredentials.useDynamicClientRegistration) {
				const discoveredAuthorizationServerUrl =
					protectedResourceMetadata.authorization_servers[0]?.trim();
				if (!discoveredAuthorizationServerUrl) {
					throw new InvalidOAuthUrlError('OAuth url is not a valid URL.');
				}
				authorizationServerUrl = discoveredAuthorizationServerUrl;
				this.validateAuthServerUrlOrThrow(authorizationServerUrl);
			}

			discoveredResource = protectedResourceMetadata.resource;
			discoveredScopes = protectedResourceMetadata.scopes_supported;

			this.logger.debug('Protected resource discovery succeeded', {
				resourceUrl: oauthCredentials.serverUrl,
				...(oauthCredentials.useDynamicClientRegistration ? { authorizationServerUrl } : {}),
				discoveredResource,
				discoveredScopes,
			});
		} catch (error) {
			if (error instanceof InvalidOAuthUrlError) {
				throw error;
			}

			this.logger.debug(
				oauthCredentials.useDynamicClientRegistration
					? 'Protected resource discovery failed, assuming serverUrl is authorization server'
					: 'Protected resource discovery failed',
				{
					serverUrl: oauthCredentials.serverUrl,
					error: (error as Error).message,
				},
			);
			if (oauthCredentials.useDynamicClientRegistration) {
				authorizationServerUrl = oauthCredentials.serverUrl!;
			}
		}

		const resolvedResource = this.resolveResourceUrl(
			suppliedResourceUrl,
			discoveredResource,
			oauthCredentials.serverUrl!,
		);

		if (resolvedResource) {
			oauthCredentials.resource = resolvedResource;
			csrfData.resource = resolvedResource;
		}

		return { authorizationServerUrl, discoveredResource, discoveredScopes };
	}
	/**
	 * Mutates `csrfData` to include a `bindingHash` when browser binding is
	 * enabled and a request/response pair is available. No-op otherwise — so
	 * server-initiated flows (e.g. workflow-execution credential checks) that
	 * don't carry a browser context naturally skip binding.
	 */
	private applyBrowserBindingIfEnabled(
		csrfData: CreateCsrfStateData,
		req?: Request,
		res?: Response,
	): void {
		if (!req || !res) return;
		if (!this.browserBindingService.isEnabled()) return;
		const nonce = this.browserBindingService.ensureBindingCookie(req, res);
		csrfData.bindingHash = this.browserBindingService.computeHash(nonce);
	}

	async generateAOauth2AuthUri(
		credential: CredentialsEntity,
		csrfData: CreateCsrfStateData,
		req?: Request,
		res?: Response,
	): Promise<string> {
		this.applyBrowserBindingIfEnabled(csrfData, req, res);

		const { oauthCredentials, managedVersion } =
			await this.getNewConnectionCredentials<OAuth2CredentialData>(
				credential,
				csrfUserId(csrfData),
			);

		const toUpdate: ICredentialDataDecryptedObject = {};
		const toDelete: string[] = [];

		let authorizationServerUrl = oauthCredentials.serverUrl;
		let discoveredScopes: string[] | undefined;

		if (oauthCredentials.serverUrl) {
			// Validate serverUrl to prevent SSRF attacks before any HTTP requests
			this.validateOAuthUrlOrThrow(oauthCredentials.serverUrl);

			const { authorizationServerUrl: resolvedAuthUrl, discoveredScopes: resolvedScopes } =
				await this.discoverAndResolveResource(oauthCredentials, csrfData, authorizationServerUrl!);
			authorizationServerUrl = resolvedAuthUrl;
			discoveredScopes = resolvedScopes;
		} else if (oauthCredentials.resourceUrl) {
			// Static credential with no serverUrl – validate resource URL and wire it through
			const resolvedResource = this.validateResourceUrlOrThrow(oauthCredentials.resourceUrl);
			oauthCredentials.resource = resolvedResource;
			csrfData.resource = resolvedResource;
		}

		// Automatic registration returns the server metadata. The callback checks `iss` against its issuer.
		let authorizationServerMetadata: OAuthAuthorizationServerMetadata | undefined;
		if (oauthCredentials.useDynamicClientRegistration && oauthCredentials.serverUrl) {
			const registration: ClientRegistrationResult = {};
			let success = false;
			try {
				authorizationServerMetadata = await this.registerClient(
					oauthCredentials,
					authorizationServerUrl!,
					toUpdate,
					toDelete,
					discoveredScopes,
					this.getDeclaredScope(credential.type),
					registration,
				);
				success = true;
			} finally {
				this.eventService.emit('oauth-client-registered', {
					userId: csrfUserId(csrfData),
					credentialId: credential.id,
					credentialType: credential.type,
					...registration,
					success,
					cimdEnabled: this.globalConfig.auth.oauthCimdEnabled,
				});
			}
		}

		this.validateOAuthUrlOrThrow(oauthCredentials.authUrl ?? '');
		this.validateOAuthUrlOrThrow(oauthCredentials.accessTokenUrl ?? '');

		// Generate a CSRF prevention token and send it as an OAuth2 state string
		const [csrfSecret, state, stateToken] = await this.createCsrfState();

		const oAuthOptions = {
			...this.convertCredentialToOptions(oauthCredentials),
			state,
		};

		if (oauthCredentials.authQueryParameters) {
			oAuthOptions.query = qs.parse(oauthCredentials.authQueryParameters);
		}

		await this.externalHooks.run('oauth2.authenticate', [oAuthOptions]);

		const flowState: OauthFlowState = {
			csrfSecret,
			stateData: csrfData,
			managedVersion,
			issuer: authorizationServerMetadata?.issuer,
			isIssuerParameterRequired:
				authorizationServerMetadata?.authorization_response_iss_parameter_supported,
		};
		if (this.shouldUsePkce(oauthCredentials)) {
			const { code_verifier, code_challenge } = await pkceChallenge();
			oAuthOptions.query = {
				...oAuthOptions.query,
				code_challenge,
				code_challenge_method: 'S256',
			};
			flowState.codeVerifier = code_verifier;
		}

		await this.storeOauthFlowState(stateToken, flowState);

		// Only persist DCR-driven updates to the credential. CSRF/PKCE state lives in the cache
		// to avoid cross-user races on shared credentials.
		if (Object.keys(toUpdate).length > 0 || toDelete.length > 0) {
			await this.encryptAndSaveData(credential, toUpdate, toDelete);
		}

		const oAuthObj = new ClientOAuth2(oAuthOptions);
		const returnUri = oAuthObj.code.getUri();

		this.logger.debug('OAuth2 authorization url created for credential', {
			credentialId: credential.id,
			origin: csrfData.origin,
		});

		return returnUri.toString();
	}

	private getDeclaredScope(type: string): string | undefined {
		if (!this.credentialsHelper.supportsDynamicClientRegistration(type)) return undefined;
		const scope = this.credentialsHelper
			.getCredentialsProperties(type)
			.find((property) => property.name === 'scope')?.default;
		return typeof scope === 'string' && scope ? scope : undefined;
	}

	/**
	 * Registers n8n as a client of the authorization server. Uses a client ID metadata
	 * document (CIMD) when possible, else dynamic client registration (DCR).
	 */
	private async registerClient(
		oauthCredentials: OAuth2CredentialData,
		authorizationServerUrl: string,
		toUpdate: ICredentialDataDecryptedObject,
		toDelete: string[],
		discoveredResourceScopes?: string[],
		declaredScope?: string,
		registration: ClientRegistrationResult = {},
	): Promise<OAuthAuthorizationServerMetadata> {
		// Step 2: Discover Authorization Server Metadata (RFC 8414 / OpenID Connect)
		const dcrAuthorizationServerUrl = authorizationServerUrl ?? oauthCredentials.serverUrl;
		const issuerUrl = new URL(dcrAuthorizationServerUrl);
		const pathComponent = issuerUrl.pathname.replace(/\/$/, ''); // Remove trailing slash

		// Build discovery URLs in priority order per MCP specification
		// If the path already contains /.well-known/, skip path-insertion variants to avoid
		// double well-known paths (e.g. /.well-known/openid-configuration/.well-known/openid-configuration)
		const pathIsWellKnown = pathComponent.startsWith('/.well-known');
		// Each URL is paired with the issuer identifier that it was built from.
		const pathIssuer = `${issuerUrl.origin}${pathComponent}`;
		const discoveryCandidates =
			pathComponent && !pathIsWellKnown
				? [
						// 1. RFC 8414: OAuth 2.0 Authorization Server Metadata (path insertion)
						[
							`${issuerUrl.origin}/.well-known/oauth-authorization-server${pathComponent}`,
							pathIssuer,
						],
						// 2. OpenID Connect Discovery 1.0 (path insertion)
						[`${issuerUrl.origin}/.well-known/openid-configuration${pathComponent}`, pathIssuer],
						// 3. OpenID Connect Discovery 1.0 (path appending)
						[`${dcrAuthorizationServerUrl}/.well-known/openid-configuration`, pathIssuer],
						// 4. RFC 8414 origin-only fallback (matches MCP TypeScript SDK behavior)
						[`${issuerUrl.origin}/.well-known/oauth-authorization-server`, issuerUrl.origin],
					]
				: [
						// For root-level issuers or already-well-known paths
						[`${issuerUrl.origin}/.well-known/oauth-authorization-server`, issuerUrl.origin],
						[`${issuerUrl.origin}/.well-known/openid-configuration`, issuerUrl.origin],
					];

		let data: unknown;
		let lastError: Error | undefined;

		// Try each discovery URL until one succeeds
		for (const [url, expectedIssuer] of discoveryCandidates) {
			try {
				// Validate each URL before making request (defense-in-depth)
				this.validateOAuthUrlOrThrow(url);

				const document = await this.fetchDiscoveryDocument(url);
				// RFC 8414 3.3: do not use metadata for another issuer. A terminating "/" is ignored,
				// because RFC 8414 3.1 removes it before it builds the well-known URL.
				const issuer = isRecord(document) ? document.issuer : undefined;
				if (typeof issuer !== 'string' || issuer.replace(/\/$/, '') !== expectedIssuer) {
					throw new OperationalError(
						`Issuer ${String(issuer)} in ${url} does not match expected issuer ${expectedIssuer}`,
					);
				}
				data = document;
				break; // Success - exit loop
			} catch (error) {
				lastError = error as Error;
				// Continue to next URL
			}
		}

		if (!data) {
			throw new BadRequestError(
				`Failed to discover OAuth2 authorization server metadata. Tried: ${discoveryCandidates.map(([url]) => url).join(', ')}. Last error: ${lastError?.message}`,
			);
		}

		// Validate the metadata response
		const metadataValidation = oAuthAuthorizationServerMetadataSchema.safeParse(data);
		if (!metadataValidation.success) {
			throw new BadRequestError(
				`Invalid OAuth2 server metadata: ${metadataValidation.error.issues.map((e) => e.message).join(', ')}`,
			);
		}

		const metadata = metadataValidation.data;
		const { authorization_endpoint, token_endpoint, registration_endpoint, scopes_supported } =
			metadata;
		// Prefer the scopes advertised by the protected resource (RFC 9728) over the
		// authorization server's scopes_supported (RFC 8414). Some servers only
		// advertise the required scopes on the protected resource document.
		const effectiveScopes = discoveredResourceScopes?.length
			? withOfflineAccess(discoveredResourceScopes, scopes_supported)
			: scopes_supported;
		// A credential type's own scope is what its nodes need. `scopes_supported` can be far broader.
		const scope =
			declaredScope ?? (effectiveScopes?.length ? effectiveScopes.join(' ') : undefined);
		if (scope) {
			oauthCredentials.scope = scope;
			toUpdate.scope = scope;
		}

		const clientMetadataUrl = this.selectClientMetadataUrl(metadata, oauthCredentials);
		registration.serverSupportsCimd = metadata.client_id_metadata_document_supported === true;
		registration.serverSupportsDcr = registration_endpoint !== undefined;
		if (clientMetadataUrl) {
			registration.method = 'cimd';
			// With CIMD the metadata document URL is the client ID, so no registration request is sent.
			this.applyDcrManagedFields(oauthCredentials, toUpdate, toDelete, {
				authUrl: authorization_endpoint,
				accessTokenUrl: token_endpoint,
				grantType: 'pkce',
				authentication: undefined,
				usePkce: true,
				clientId: clientMetadataUrl,
				clientSecret: undefined,
			});
			return metadata;
		}

		if (!registration_endpoint) {
			registration.method = 'none_available';
			throw new BadRequestError(
				'The OAuth2 server does not support automatic client registration. Enter the client ID of your own OAuth app instead.',
			);
		}
		registration.method = 'dcr';

		const { grantType, authentication, usePkce } = this.selectGrantTypeAndAuthenticationMethod(
			metadata.grant_types_supported ?? ['authorization_code', 'implicit'],
			metadata.token_endpoint_auth_methods_supported ?? [],
			metadata.code_challenge_methods_supported ?? [],
		);
		const { grant_types, token_endpoint_auth_method } = this.mapGrantTypeAndAuthenticationMethod(
			grantType,
			authentication,
		);
		const redirectUri = `${this.getBaseUrl(OauthVersion.V2)}/callback`;
		const { hostname } = new URL(redirectUri);
		const registerPayload = {
			// The MCP spec requires `application_type`: `native` for local instances, else `web`.
			application_type: ['localhost', '127.0.0.1', '[::1]'].includes(hostname) ? 'native' : 'web',
			redirect_uris: [redirectUri],
			token_endpoint_auth_method,
			grant_types,
			response_types: ['code'],
			client_name: 'n8n',
			client_uri: 'https://n8n.io/',
			// RFC 7591 separates scopes with spaces; credential types may use commas.
			scope: scope?.split(/[\s,]+/).join(' '),
			...(oauthCredentials.jweEnabled === true
				? await this.oauthJweServiceProxy.getDcrJweFields(oauthCredentials.inlineJwks === true)
				: {}),
		};

		await this.externalHooks.run('oauth2.dynamicClientRegistration', [registerPayload]);

		const registerResult = await this.http.request({
			url: registration_endpoint,
			method: 'POST',
			body: registerPayload,
			json: true,
		});
		const registrationValidation =
			dynamicClientRegistrationResponseSchema.safeParse(registerResult);
		if (!registrationValidation.success) {
			throw new BadRequestError(
				`Invalid client registration response: ${registrationValidation.error.issues.map((e) => e.message).join(', ')}`,
			);
		}

		const { client_id, client_secret } = registrationValidation.data;

		this.applyDcrManagedFields(oauthCredentials, toUpdate, toDelete, {
			authUrl: authorization_endpoint,
			accessTokenUrl: token_endpoint,
			grantType,
			authentication,
			usePkce,
			clientId: client_id,
			clientSecret: authentication ? client_secret : undefined,
		});
		return metadata;
	}

	/**
	 * Returns the client metadata document URL to use as the client ID, or `undefined`
	 * when CIMD is off or not possible. CIMD needs server support, `S256` PKCE and public
	 * clients. Credentials with JWE need DCR to register their keys.
	 */
	private selectClientMetadataUrl(
		metadata: OAuthAuthorizationServerMetadata,
		oauthCredentials: OAuth2CredentialData,
	): string | undefined {
		if (!this.globalConfig.auth.oauthCimdEnabled || oauthCredentials.jweEnabled === true) return;

		const authMethods = metadata.token_endpoint_auth_methods_supported ?? [];
		const isSupported =
			metadata.client_id_metadata_document_supported === true &&
			(metadata.code_challenge_methods_supported ?? []).includes('S256') &&
			(authMethods.length === 0 || authMethods.includes('none')) &&
			(metadata.grant_types_supported ?? ['authorization_code']).includes('authorization_code');
		if (!isSupported) return;

		const clientMetadataUrl = this.getClientMetadataUrl();
		// The spec requires an HTTPS URL with a path. Fall back to DCR, for example on a local instance.
		const url = URL.canParse(clientMetadataUrl) ? new URL(clientMetadataUrl) : undefined;
		if (url?.protocol !== 'https:' || url.pathname === '/') {
			this.logger.warn(
				'Client ID metadata document URL is not an HTTPS URL with a path, using DCR instead',
				{
					clientMetadataUrl,
				},
			);
			return;
		}

		return clientMetadataUrl;
	}

	/** URL of the client ID metadata document that n8n sends as its client ID. */
	private getClientMetadataUrl(): string {
		return (
			this.globalConfig.auth.oauthClientMetadataUrl ||
			`${this.getBaseUrl(OauthVersion.V2)}/client-metadata.json`
		);
	}

	/** Client ID metadata document that this instance serves. */
	getClientMetadataDocument() {
		if (!this.globalConfig.auth.oauthCimdEnabled) {
			throw new NotFoundError('Client ID metadata document is not enabled');
		}
		const baseUrl = this.getBaseUrl(OauthVersion.V2);
		return {
			client_id: `${baseUrl}/client-metadata.json`,
			client_name: 'n8n',
			client_uri: 'https://n8n.io/',
			redirect_uris: [`${baseUrl}/callback`],
			grant_types: ['authorization_code', 'refresh_token'],
			response_types: ['code'],
			token_endpoint_auth_method: 'none',
		};
	}

	/** Clears the fields the authorization server did not grant. */
	private applyDcrManagedFields(
		oauthCredentials: OAuth2CredentialData,
		toUpdate: ICredentialDataDecryptedObject,
		toDelete: string[],
		negotiated: DcrManagedCredentialValues,
	): void {
		for (const field of DCR_MANAGED_CREDENTIAL_FIELDS) {
			const value = negotiated[field];
			if (value === undefined) {
				Reflect.deleteProperty(oauthCredentials, field);
				toDelete.push(field);
				continue;
			}

			Object.assign(oauthCredentials, { [field]: value });
			toUpdate[field] = value;
		}
	}

	async generateAOauth1AuthUri(
		credential: CredentialsEntity,
		csrfData: CreateCsrfStateData,
		req?: Request,
		res?: Response,
	): Promise<string> {
		this.applyBrowserBindingIfEnabled(csrfData, req, res);

		const { oauthCredentials, managedVersion } =
			await this.getNewConnectionCredentials<OAuth1CredentialData>(
				credential,
				csrfUserId(csrfData),
			);

		this.validateOAuthUrlOrThrow(oauthCredentials.authUrl ?? '');
		this.validateOAuthUrlOrThrow(oauthCredentials.requestTokenUrl ?? '');
		this.validateOAuthUrlOrThrow(oauthCredentials.accessTokenUrl ?? '');

		const [csrfSecret, state, stateToken] = await this.createCsrfState();

		const signatureMethod = oauthCredentials.signatureMethod;

		const oAuthOptions: clientOAuth1.Options = {
			consumer: {
				key: oauthCredentials.consumerKey,
				secret: oauthCredentials.consumerSecret,
			},
			signature_method: signatureMethod,

			hash_function(base, key) {
				const algorithm = algorithmMap[signatureMethod] ?? 'sha1';
				return createHmac(algorithm, key).update(base).digest('base64');
			},
		};

		const oauthRequestData = {
			oauth_callback: `${this.getBaseUrl(OauthVersion.V1)}/callback?state=${state}`,
		};

		await this.externalHooks.run('oauth1.authenticate', [oAuthOptions, oauthRequestData]);

		const oauth = new clientOAuth1(oAuthOptions);

		const options: RequestOptions = {
			method: 'POST',
			url: oauthCredentials.requestTokenUrl,
			data: oauthRequestData,
		};

		const data = oauth.toHeader(oauth.authorize(options));

		const response = await this.http.request({
			url: options.url,
			method: 'POST',
			headers: { ...data },
			encoding: 'text',
		});

		// Response comes as x-www-form-urlencoded string so convert it to JSON
		if (typeof response !== 'string') {
			throw new BadRequestError(
				'Expected string response from OAuth1 request token endpoint, but received invalid response type',
			);
		}

		const paramsParser = new URLSearchParams(response);
		const responseJson = Object.fromEntries(paramsParser.entries());

		if (!responseJson.oauth_token) {
			throw new BadRequestError(
				'OAuth1 request token response is missing required oauth_token parameter',
			);
		}

		const returnUriUrl = new URL(oauthCredentials.authUrl);
		returnUriUrl.searchParams.set('oauth_token', responseJson.oauth_token);
		const returnUri = returnUriUrl.toString();

		// The request-token secret is required to sign the later access-token request, so it
		// must outlive this call. It lives in the cache (not on the shared credential) so
		// concurrent flows by different users don't clobber each other's secret.
		await this.storeOauthFlowState(stateToken, {
			csrfSecret,
			stateData: csrfData,
			oauthTokenSecret: responseJson.oauth_token_secret ?? '',
			managedVersion,
		});

		this.logger.debug('OAuth1 authorization url created for credential', {
			credentialId: credential.id,
			origin: csrfData.origin,
		});

		return returnUri;
	}

	/**
	 * Exchanges an authorized OAuth1 request token for an access token.
	 *
	 * The access token request must be signed with the consumer credentials and
	 * the request token key/secret obtained during {@link generateAOauth1AuthUri}.
	 * Returns the parsed token data from the (x-www-form-urlencoded) response.
	 */
	async getOAuth1AccessToken(
		oauthCredentials: OAuth1CredentialData,
		params: { oauthToken: string; oauthVerifier: string; oauthTokenSecret: string },
	): Promise<Record<string, string>> {
		const { signatureMethod } = oauthCredentials;

		const oauth = new clientOAuth1({
			consumer: {
				key: oauthCredentials.consumerKey,
				secret: oauthCredentials.consumerSecret,
			},
			signature_method: signatureMethod,
			hash_function(base, key) {
				const algorithm = algorithmMap[signatureMethod] ?? 'sha1';
				return createHmac(algorithm, key).update(base).digest('base64');
			},
		});

		const requestData: RequestOptions = {
			method: 'POST',
			url: oauthCredentials.accessTokenUrl,
			data: { oauth_verifier: params.oauthVerifier },
		};

		const token = { key: params.oauthToken, secret: params.oauthTokenSecret };
		const headers = oauth.toHeader(oauth.authorize(requestData, token));

		// `oauth_verifier` is part of the signature base string but is not emitted
		// into the Authorization header by `toHeader`, so it must travel in the
		// form-encoded body for the server to receive and verify it.
		const response = await this.http.request({
			url: oauthCredentials.accessTokenUrl,
			method: 'POST',
			body: new URLSearchParams({ oauth_verifier: params.oauthVerifier }).toString(),
			headers: {
				...headers,
				'content-type': 'application/x-www-form-urlencoded',
			},
			encoding: 'text',
		});

		// Response comes as x-www-form-urlencoded string so convert it to JSON
		if (typeof response !== 'string') {
			throw new BadRequestError(
				'Expected string response from OAuth1 access token endpoint, but received invalid response type',
			);
		}

		return Object.fromEntries(new URLSearchParams(response).entries());
	}

	// Builds options for the authorization-redirect leg, consumed by the `oauth2.authenticate`
	// hook and `code.getUri()`. Neither authenticates the client. The certificate is deliberately
	// not mapped here — it would only leak the private key to the hook with no benefit. `clientSecret`
	// is also unused by `getUri()` and reaches only the hook (pre-existing). The resulting asymmetry
	// (secret reaches the hook, certificate does not) is intentional.
	private convertCredentialToOptions(credential: OAuth2CredentialData): ClientOAuth2Options {
		const options: ClientOAuth2Options = {
			clientId: credential.clientId,
			clientSecret: credential.clientSecret ?? '',
			accessTokenUri: credential.accessTokenUrl ?? '',
			authorizationUri: credential.authUrl ?? '',
			authentication: credential.authentication ?? 'header',
			redirectUri: `${this.getBaseUrl(OauthVersion.V2)}/callback`,
			// With automatic registration the scope comes from discovery. When the server
			// advertises none, the MCP spec omits the parameter.
			scopes:
				credential.useDynamicClientRegistration && !credential.scope
					? undefined
					: split(credential.scope ?? 'openid', ','),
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

	private shouldUsePkce(credential: OAuth2CredentialData): boolean {
		return (
			credential.grantType === 'pkce' ||
			(credential.grantType === 'authorizationCode' && credential.usePkce === true)
		);
	}

	/**
	 * Fetches a `.well-known` discovery document and returns its parsed JSON body.
	 * Only a 200 is accepted (RFC 8414 / RFC 9728 / OpenID Connect discovery endpoints respond with 200).
	 * Any other status, a non-object body, or a transport/SSRF failure throws,
	 * so the discovery loops can uniformly catch and fall through to the next candidate URL.
	 */
	private async fetchDiscoveryDocument(url: string): Promise<unknown> {
		const response = await this.http.request({
			url,
			method: 'GET',
			json: true,
			returnFullResponse: true,
		});
		if (response.statusCode !== 200) {
			throw new OperationalError(`Request failed with status code ${response.statusCode}`);
		}
		if (!isRecord(response.body)) {
			throw new OperationalError('Discovery response must be a JSON object');
		}
		return response.body;
	}

	/**
	 * Discovers OAuth 2.0 Protected Resource Metadata per RFC 9728.
	 * This is the first step in MCP-compliant OAuth discovery.
	 * Returns the authorization_servers array from the metadata.
	 */
	private async discoverProtectedResourceMetadata(
		resourceUrl: string,
	): Promise<{ authorization_servers: string[]; resource?: string; scopes_supported?: string[] }> {
		// Validate input to prevent SSRF (defense-in-depth)
		this.validateOAuthUrlOrThrow(resourceUrl);

		const url = new URL(resourceUrl);
		const pathComponent = url.pathname.replace(/\/$/, ''); // Remove trailing slash

		// Try discovery URLs per MCP spec and RFC 9728
		const discoveryUrls = pathComponent
			? [
					// Path-specific first (e.g., https://mcp.notion.com/.well-known/oauth-protected-resource/mcp)
					`${url.origin}/.well-known/oauth-protected-resource${pathComponent}`,
					// Root fallback (e.g., https://mcp.notion.com/.well-known/oauth-protected-resource)
					`${url.origin}/.well-known/oauth-protected-resource`,
				]
			: [
					// Root only for root-level URLs
					`${url.origin}/.well-known/oauth-protected-resource`,
				];

		for (const discoveryUrl of discoveryUrls) {
			try {
				// Validate each URL before making request (defense-in-depth)
				this.validateOAuthUrlOrThrow(discoveryUrl);

				const data = await this.fetchDiscoveryDocument(discoveryUrl);

				// Validate has authorization_servers field per RFC 9728
				if (data && typeof data === 'object') {
					const record = data as Record<string, unknown>;
					const authorizationServers = record.authorization_servers;
					if (Array.isArray(authorizationServers) && authorizationServers.length > 0) {
						const rawResource = record.resource;
						const resource =
							typeof rawResource === 'string'
								? this.validateResourceUrlOrThrow(rawResource)
								: undefined;
						// Per RFC 9728 the protected resource advertises the scopes required to
						// access it. Some authorization servers (e.g. Atlassian) omit
						// scopes_supported from their RFC 8414 metadata, so these are the only
						// scopes available for the request.
						const rawScopes = record.scopes_supported;
						const scopes_supported = Array.isArray(rawScopes)
							? rawScopes.filter((s): s is string => typeof s === 'string')
							: undefined;
						return {
							authorization_servers: authorizationServers,
							...(resource ? { resource } : {}),
							...(scopes_supported?.length ? { scopes_supported } : {}),
						};
					}
				}
			} catch (error) {
				// Continue to next URL
			}
		}

		throw new BadRequestError(
			`Failed to discover protected resource metadata. Tried: ${discoveryUrls.join(', ')}`,
		);
	}

	private selectGrantTypeAndAuthenticationMethod(
		grantTypes: string[],
		tokenEndpointAuthMethods: string[],
		codeChallengeMethods: string[],
	): {
		grantType: OAuth2GrantType;
		authentication?: OAuth2AuthenticationMethod;
		usePkce: boolean;
	} {
		const supportsPkce = codeChallengeMethods.includes('S256');

		if (grantTypes.includes('authorization_code')) {
			// The MCP spec requires the client to stop when the server does not advertise PKCE.
			if (!supportsPkce) {
				throw new BadRequestError(
					'The OAuth2 server does not support PKCE with the S256 method, which automatic client registration requires',
				);
			}

			// Use a client secret only when the server needs one. Else use public-client PKCE.
			const authentication = this.selectClientSecretAuthenticationMethod(tokenEndpointAuthMethods);
			if (authentication && !tokenEndpointAuthMethods.includes('none')) {
				return { grantType: 'authorizationCode', authentication, usePkce: true };
			}

			return { grantType: 'pkce', usePkce: true };
		}

		if (grantTypes.includes('client_credentials')) {
			const authentication = this.selectClientSecretAuthenticationMethod(tokenEndpointAuthMethods);
			if (authentication) {
				return { grantType: 'clientCredentials', authentication, usePkce: false };
			}

			// Server omitted token_endpoint_auth_methods_supported: default to client_secret_basic (RFC 8414).
			if (tokenEndpointAuthMethods.length === 0) {
				return { grantType: 'clientCredentials', authentication: 'header', usePkce: false };
			}
		}

		throw new BadRequestError('No supported grant type and authentication method found');
	}

	private selectClientSecretAuthenticationMethod(
		tokenEndpointAuthMethods: string[],
	): OAuth2AuthenticationMethod | undefined {
		for (const authMethod of tokenEndpointAuthMethods) {
			if (authMethod === 'client_secret_basic') return 'header';
			if (authMethod === 'client_secret_post') return 'body';
		}

		return undefined;
	}

	private mapGrantTypeAndAuthenticationMethod(
		grantType: OAuth2GrantType,
		authentication?: OAuth2AuthenticationMethod,
	) {
		if (grantType === 'pkce') {
			return {
				grant_types: ['authorization_code', 'refresh_token'],
				token_endpoint_auth_method: 'none',
			};
		}

		const tokenEndpointAuthMethod =
			authentication === 'header' ? 'client_secret_basic' : 'client_secret_post';
		if (grantType === 'authorizationCode') {
			return {
				grant_types: ['authorization_code', 'refresh_token'],
				token_endpoint_auth_method: tokenEndpointAuthMethod,
			};
		}

		return {
			grant_types: ['client_credentials'],
			token_endpoint_auth_method: tokenEndpointAuthMethod,
		};
	}

	async saveDynamicCredential(
		credential: CredentialsEntity,
		oauthTokenData: ICredentialDataDecryptedObject,
		authHeader: string,
		credentialResolverId: string,
		authMetadata: Record<string, unknown> = {},
	) {
		const credentials = new Credentials(credential, credential.type, credential.data);
		await credentials.updateData(oauthTokenData);

		const credentialStoreMetadata: CredentialStoreMetadata = {
			id: credential.id,
			name: credential.name,
			type: credential.type,
			isResolvable: credential.isResolvable,
			resolverId: credentialResolverId,
		};

		await this.dynamicCredentialsProxy.storeIfNeeded(
			credentialStoreMetadata,
			oauthTokenData,
			{ version: 1, identity: authHeader, metadata: authMetadata },
			await credentials.getData(),
			{ credentialResolverId },
		);
	}
}
