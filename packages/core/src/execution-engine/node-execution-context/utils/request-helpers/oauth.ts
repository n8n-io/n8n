// oxlint-disable typescript/no-deprecated
/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable @typescript-eslint/prefer-nullish-coalescing */
/* eslint-disable @typescript-eslint/no-unsafe-assignment */
/* eslint-disable @typescript-eslint/no-unsafe-return */
/* eslint-disable @typescript-eslint/no-unsafe-member-access */

import { LockNamespace, LockService, SingleFlightLease } from '@n8n/backend-common';
import { isFormDataInstance, removeEmptyBody, type SsrfBridge } from '@n8n/backend-network';
import type {
	ClientOAuth2Options,
	ClientOAuth2RequestObject,
	ClientOAuth2Token,
	ClientOAuth2TokenData,
	OAuth2CredentialData,
} from '@n8n/client-oauth2';
import { AuthError, ClientOAuth2, resolveClientAuthOptions } from '@n8n/client-oauth2';
import { Container } from '@n8n/di';
import { isRecord } from '@n8n/utils/is-record';
import type { AxiosError } from 'axios';
import { createHmac } from 'crypto';
import get from 'lodash/get';
import type {
	IAllExecuteFunctions,
	ICredentialDataDecryptedObject,
	IDataObject,
	IHttpRequestOptions,
	INode,
	INodeCredentialsDetails,
	IOAuth2Options,
	IRequestOptions,
	IWorkflowExecuteAdditionalData,
	WorkflowExecuteMode,
	Logger as WorkflowLogger,
} from 'n8n-workflow';
import { jsonParse, NodeOperationError } from 'n8n-workflow';
import { OperationalError, UserError, UnexpectedError } from '@n8n/errors';
import type { Token } from 'oauth-1.0a';
import clientOAuth1 from 'oauth-1.0a';
import { Stream } from 'stream';

import type { IResponseError } from '@/interfaces';

function createOAuth2Client(
	credentials: OAuth2CredentialData,
	ssrfBridge?: SsrfBridge,
): ClientOAuth2 {
	// Split and trim scopes; empty scope tokens are not RFC 6749-compliant and may be rejected by authorization servers
	const scopes = credentials.scope
		?.split(' ')
		.map((s) => s.trim())
		.filter(Boolean);
	const resource =
		credentials.oauthTokenData?.resource ?? credentials.resource ?? credentials.resourceUrl;

	return new ClientOAuth2({
		clientId: credentials.clientId,
		...resolveClientAuthOptions(credentials),
		accessTokenUri: credentials.accessTokenUrl,
		scopes: scopes?.length ? scopes : undefined,
		...(resource ? { resource } : {}),
		ignoreSSLIssues: credentials.ignoreSSLIssues,
		authentication: credentials.authentication ?? 'header',
		ssrfBridge,
		...(credentials.additionalBodyProperties && {
			additionalBodyProperties: jsonParse(credentials.additionalBodyProperties, {
				fallbackValue: {},
			}),
		}),
	});
}

function buildSigningToken(
	client: ClientOAuth2,
	tokenData: ClientOAuth2TokenData,
	oAuth2Options?: IOAuth2Options,
): ClientOAuth2Token {
	const accessToken = get(tokenData, oAuth2Options?.property as string) || tokenData.accessToken;
	const refreshToken = tokenData.refreshToken;
	return client.createToken(
		{
			...tokenData,
			...(accessToken ? { access_token: accessToken } : {}),
			...(refreshToken ? { refresh_token: refreshToken } : {}),
		},
		oAuth2Options?.tokenType || tokenData.tokenType,
	);
}

function addExpiresAt(tokenData: ClientOAuth2TokenData): ClientOAuth2TokenData {
	const expiresInSeconds = Number(tokenData.expires_in);
	if (!Number.isFinite(expiresInSeconds) || expiresInSeconds <= 0) {
		return tokenData;
	}

	return {
		...tokenData,
		n8n_expires_at: String(Date.now() + expiresInSeconds * 1000),
	};
}

interface RefreshOAuth2TokenContext {
	credentials: OAuth2CredentialData;
	token: ClientOAuth2Token;
	credentialsType: string;
	node: INode;
	additionalData: IWorkflowExecuteAdditionalData;
	oAuth2Options?: IOAuth2Options;
	logger: WorkflowLogger;
	mode: WorkflowExecuteMode;
	helpers: IAllExecuteFunctions['helpers'];
}

async function decryptOAuth2TokenDataIfConfigured<T extends IDataObject | undefined>(
	additionalData: IWorkflowExecuteAdditionalData,
	tokenData: T,
	jweEnabled: boolean,
): Promise<T | IDataObject> {
	if (!jweEnabled) return tokenData;
	const proxy = additionalData['oauth-jwe']?.oauthJweProxyProvider;
	if (!proxy || !tokenData) return tokenData;
	return await proxy.decryptOAuth2TokenData(tokenData);
}

function isRevokedOAuth2GrantError(error: unknown): boolean {
	if (!(error instanceof AuthError)) return false;
	const body = error.body as { error?: unknown } | undefined;
	return body?.error === 'invalid_grant';
}

function buildOAuth2ReconnectError(node: INode, credentialsType: string): NodeOperationError {
	const credentialName = node.credentials?.[credentialsType]?.name;
	const credentialLabel = credentialName ? `"${credentialName}"` : `of type "${credentialsType}"`;
	return new NodeOperationError(
		node,
		`The credential ${credentialLabel} needs to be reconnected.`,
		{
			description:
				'Access could not be refreshed because the connected account has revoked access, the refresh token expired, or the account password or permissions changed. Open the credential and reconnect it to continue.',
			level: 'warning',
			failure: { cause: 'credential-invalid' },
		},
	);
}

/**
 * Removes a per-user token whose refresh token the provider rejected, so the
 * next run asks the caller to connect again. A failure here must not hide the
 * reconnect error, so it is only logged.
 */
async function discardRejectedToken(
	ctx: RefreshOAuth2TokenContext,
	nodeCredentials: INodeCredentialsDetails,
): Promise<void> {
	const rejectedRefreshToken = ctx.token.refreshToken;
	if (!rejectedRefreshToken) return;

	try {
		await ctx.additionalData.credentialsHelper.discardRejectedOauthTokenData?.(
			nodeCredentials,
			ctx.credentialsType,
			rejectedRefreshToken,
			ctx.additionalData,
		);
	} catch (error) {
		ctx.logger.warn(`Could not discard the rejected OAuth2 token for "${ctx.credentialsType}"`, {
			error,
		});
	}
}

const inFlightRefreshes = new SingleFlightLease<ClientOAuth2Token>();

/**
 * Whether the node's credential is n8n Connect's: its token comes from the AI gateway for
 * each execution, and it has no stored credential to refresh it on.
 */
function isAiGatewayManaged(node: INode, credentialsType: string): boolean {
	return node.credentials?.[credentialsType]?.__aiGatewayManaged === true;
}

async function refreshOrFetchToken(ctx: RefreshOAuth2TokenContext): Promise<ClientOAuth2Token> {
	const nodeCredentials = ctx.node.credentials?.[ctx.credentialsType];
	const credentialId = nodeCredentials?.id;

	if (!credentialId) {
		throw new UnexpectedError('Found credential with no ID.', {
			extra: { credentialName: nodeCredentials?.name },
			tags: { credentialType: ctx.credentialsType },
		});
	}

	let lostLeaseToHolder = false;

	const runRefresh = async () => {
		const {
			credentials,
			token,
			credentialsType,
			node,
			additionalData,
			oAuth2Options,
			logger,
			helpers,
		} = ctx;
		const readTokenRefreshedElsewhere = async () => {
			const currentCredential = (await additionalData.credentialsHelper.getDecrypted(
				additionalData,
				nodeCredentials,
				ctx.credentialsType,
				ctx.mode,
				undefined,
				true,
			)) as unknown as OAuth2CredentialData;

			// Resolve the stored token through the same property path used to build `token`,
			// otherwise the comparison misfires for nodes using `oAuth2Options.property` (e.g. Slack),
			// where `token.accessToken` is a nested value rather than the top-level `access_token`.
			const currentAccessToken =
				get(currentCredential?.oauthTokenData, oAuth2Options?.property as string) ||
				currentCredential?.oauthTokenData?.access_token;

			// if the access token value changed, the refresh already happend in another process, so we can just return the new token
			if (currentAccessToken && currentAccessToken !== token.accessToken) {
				return buildSigningToken(
					token.client,
					currentCredential?.oauthTokenData as ClientOAuth2TokenData,
					oAuth2Options,
				);
			}
			return undefined;
		};

		// Never throws: a failure here must not hide the refresh error, so it is only logged.
		const readNewerStoredToken = async () => {
			try {
				if (lostLeaseToHolder) {
					// Only waits for the lock holder to save its token. The read below decides, not the wait.
					await Container.get(LockService)
						.withLease(LockNamespace.CREDENTIALS, credentialId, async () => {}, {
							waitTimeoutMs: 5_000,
						})
						.catch(() => {});
				}
				return await readTokenRefreshedElsewhere();
			} catch (error) {
				logger.warn(
					`Could not read the stored OAuth2 token for "${credentialsType}" after a failed refresh`,
					{ error },
				);
				return undefined;
			}
		};

		const tokenRefreshedElsewhere = await readTokenRefreshedElsewhere();
		if (tokenRefreshedElsewhere) return tokenRefreshedElsewhere;

		const tokenRefreshOptions: IDataObject = {};
		if (oAuth2Options?.includeCredentialsOnRefreshOnBody) {
			const body: IDataObject = {
				client_id: credentials.clientId,
				...(credentials.grantType === 'authorizationCode' &&
					credentials.clientCredentialType !== 'certificate' && {
						client_secret: credentials.clientSecret,
					}),
			};
			tokenRefreshOptions.body = body;
			tokenRefreshOptions.headers = { Authorization: '' };
		}

		logger.debug(
			`OAuth2 token for "${credentialsType}" used by node "${node.name}" expired. Revalidating.`,
		);

		const refreshResource = credentials.oauthTokenData?.resource;
		if (typeof refreshResource === 'string' && refreshResource.length > 0) {
			tokenRefreshOptions.resource = refreshResource;
		}

		let newToken;
		try {
			if (credentials.grantType === 'clientCredentials') {
				newToken = await token.client.credentials.getToken();
			} else {
				newToken = await token.refresh(tokenRefreshOptions as unknown as ClientOAuth2Options);
			}
		} catch (error) {
			const isRevoked = isRevokedOAuth2GrantError(error);
			if (lostLeaseToHolder || isRevoked) {
				const storedToken = await readNewerStoredToken();
				if (storedToken) return storedToken;
			}
			if (isRevoked) {
				if (credentials.grantType !== 'clientCredentials' && !lostLeaseToHolder) {
					await discardRejectedToken(ctx, nodeCredentials);
				}
				throw buildOAuth2ReconnectError(node, credentialsType);
			}
			throw error;
		}

		logger.debug(
			`OAuth2 token for "${credentialsType}" used by node "${node.name}" has been renewed.`,
		);

		// Merge old and new token data so fields that the authorization server
		// does not echo back on refresh (e.g. `resource`) are preserved from the
		// original token response.
		const newOAuthTokenData = addExpiresAt({ ...token.data, ...newToken.data });

		// If the server doesn't echo the resource back, restore it from the
		// previous token data to ensure it's not lost on refresh.
		if (!newOAuthTokenData.resource && token.data.resource) {
			newOAuthTokenData.resource = token.data.resource;
		}

		// Salesforce requires the instance URL even when the refresh response returns an empty value.
		if (!newOAuthTokenData.instance_url && token.data.instance_url) {
			newOAuthTokenData.instance_url = token.data.instance_url;
		}

		const refreshedTokenData = await decryptOAuth2TokenDataIfConfigured(
			additionalData,
			newOAuthTokenData,
			credentials.jweEnabled === true,
		);

		credentials.oauthTokenData = refreshedTokenData as typeof credentials.oauthTokenData;

		// Apply preAuthentication so custom credential types extending oAuth2Api can transform
		// refreshed token data (e.g. extracting a claim from a decrypted JWE/JWT) before signing.
		// runPreAuthentication runs on every refresh without persisting — the transformed
		// oauthTokenData is persisted by the updateCredentialsOauthTokenData call below.
		const preAuthData = await additionalData.credentialsHelper.runPreAuthentication(
			{ helpers },
			credentials as unknown as ICredentialDataDecryptedObject,
			credentialsType,
		);
		let signingToken = buildSigningToken(
			token.client,
			credentials.oauthTokenData as ClientOAuth2TokenData,
			oAuth2Options,
		);
		if (preAuthData) {
			Object.assign(credentials, preAuthData);
			signingToken = buildSigningToken(
				token.client,
				credentials.oauthTokenData as ClientOAuth2TokenData,
				oAuth2Options,
			);
		}

		if (!node.credentials?.[credentialsType]) {
			throw new UserError('Node does not have credential type', {
				extra: { nodeName: node.name, credentialType: credentialsType },
			});
		}

		await additionalData.credentialsHelper.updateCredentialsOauthTokenData(
			nodeCredentials,
			credentialsType,
			credentials as unknown as ICredentialDataDecryptedObject,
			additionalData,
		);

		return signingToken;
	};

	return await inFlightRefreshes.run(credentialId, runRefresh, {
		lockService: Container.get(LockService),
		namespace: LockNamespace.CREDENTIALS,
		waitTimeoutMs: 10_000,
		leaseTtlMs: 30_000,
		onLeaseTimeout: (error) => {
			lostLeaseToHolder = error.sawContention;
			ctx.logger.warn(
				`Could not acquire refresh lock for credential "${credentialId}"; refreshing without cross-process coordination`,
				{ error },
			);
		},
	});
}

function resolveTokenExpiredStatusCode(
	oAuth2Options?: IOAuth2Options,
	credentials?: OAuth2CredentialData,
): number | number[] {
	const credentialStatusCode = credentials?.tokenExpiredStatusCode;
	if (credentialStatusCode === undefined) {
		return oAuth2Options?.tokenExpiredStatusCode ?? 401;
	}

	return Array.isArray(credentialStatusCode)
		? credentialStatusCode.map((statusCode) => Number(statusCode))
		: Number(credentialStatusCode);
}

// Some gateways signal an expired token with different codes on different endpoints
// (e.g. 403 on legacy paths, 404 on newer ones), so a single caller may need to match more
// than one status.
export function isTokenExpiredStatusCode(
	status: unknown,
	tokenExpiredStatusCode: number | number[],
) {
	return Array.isArray(tokenExpiredStatusCode)
		? tokenExpiredStatusCode.includes(status as number)
		: status === tokenExpiredStatusCode;
}

/** Refresh a little before the stored expiry, so a token that dies mid-request still refreshes. */
const TOKEN_EXPIRY_BUFFER_MS = 60_000;

/**
 * Whether the stored token still has time left on it. An absent or unparsable expiry counts as
 * expired, so callers fall back to refreshing when the expiry is unknown.
 */
export function isTokenExpiryInFuture(expiresAt: unknown): boolean {
	const timestamp = Number(expiresAt);
	return Number.isFinite(timestamp) && Date.now() + TOKEN_EXPIRY_BUFFER_MS < timestamp;
}

function isSingleUseValue(value: unknown): boolean {
	return isFormDataInstance(value) || value instanceof Stream;
}

function hasMultipartContentType(headers: unknown): boolean {
	if (!isRecord(headers)) return false;
	return Object.entries(headers).some(
		([name, value]) =>
			name.toLowerCase() === 'content-type' &&
			typeof value === 'string' &&
			value.includes('multipart/form-data'),
	);
}

// Mirrors createFormDataObject's traversal: fields may be arrays and {value, options} tuples
function descriptorContainsSingleUseValue(descriptor: unknown): boolean {
	if (!isRecord(descriptor)) return false;
	return Object.values(descriptor).some((field) => {
		const items = Array.isArray(field) ? field : [field];
		return items.some(
			(item) => isSingleUseValue(item) || (isRecord(item) && isSingleUseValue(item.value)),
		);
	});
}

/**
 * Whether the request body is drained by sending it once: form-data instances
 * and stream values cannot be resent, so replaying them makes the retried
 * request advertise a body it never delivers and hang until timeout.
 * A plain `formData` descriptor is rebuilt per send and stays replayable
 * unless one of its field values is itself a stream.
 */
export function hasSingleUseBody(requestOptions: {
	body?: unknown;
	formData?: unknown;
	headers?: unknown;
}): boolean {
	const { body, formData, headers } = requestOptions;
	if (isSingleUseValue(body) || isSingleUseValue(formData)) return true;
	if (descriptorContainsSingleUseValue(formData)) return true;
	// Under an explicit multipart content-type the legacy transport also merges
	// `body` fields into the form payload, so their streams are drained too
	return hasMultipartContentType(headers) && descriptorContainsSingleUseValue(body);
}

/** @deprecated make these requests using httpRequestWithAuthentication */
export async function requestOAuth2(
	this: IAllExecuteFunctions,
	credentialsType: string,
	requestOptions: IHttpRequestOptions | IRequestOptions,
	node: INode,
	additionalData: IWorkflowExecuteAdditionalData,
	oAuth2Options?: IOAuth2Options,
	isN8nRequest = false,
) {
	removeEmptyBody(requestOptions);

	const credentials = (await this.getCredentials(
		credentialsType,
	)) as unknown as OAuth2CredentialData;

	// Only the OAuth2 with authorization code grant needs connection
	if (credentials.grantType === 'authorizationCode' && credentials.oauthTokenData === undefined) {
		throw new UserError('OAuth credentials not connected');
	}

	const oAuthClient = createOAuth2Client(credentials, additionalData.ssrfBridge);

	let oauthTokenData = credentials.oauthTokenData as ClientOAuth2TokenData;
	// if it's the first time using the credentials, get the access token and save it into the DB.
	if (
		credentials.grantType === 'clientCredentials' &&
		(oauthTokenData === undefined ||
			Object.keys(oauthTokenData).length === 0 ||
			oauthTokenData.access_token === '') // stub
	) {
		let tokenResult: Awaited<ReturnType<typeof oAuthClient.credentials.getToken>>;
		try {
			tokenResult = await oAuthClient.credentials.getToken();
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throw new OperationalError(`Failed to acquire OAuth2 access token: ${message}`, {
				cause: error,
			});
		}
		const { data } = tokenResult;
		// Find the credentials
		if (!node.credentials?.[credentialsType]) {
			throw new UserError('Node does not have credential type', {
				extra: { nodeName: node.name },
				tags: { credentialType: credentialsType },
			});
		}

		const nodeCredentials = node.credentials[credentialsType];
		// Stamp the expiry now so `skipRefreshWhileTokenIsFresh` can tell a live first token
		// from one that must be renewed.
		const initialTokenData = (await decryptOAuth2TokenDataIfConfigured(
			additionalData,
			addExpiresAt(data),
			credentials.jweEnabled === true,
		)) as ClientOAuth2TokenData;
		credentials.oauthTokenData = initialTokenData;

		// Save the refreshed token
		await additionalData.credentialsHelper.updateCredentialsOauthTokenData(
			nodeCredentials,
			credentialsType,
			credentials as unknown as ICredentialDataDecryptedObject,
			additionalData,
		);

		oauthTokenData = initialTokenData;
	}

	// Apply preAuthentication for custom OAuth2 credential types extending oAuth2Api.
	// Enables transforming token data on every request (e.g. extracting a claim from a
	// decrypted JWE/JWT) as a pure in-memory transform — no DB write per request.
	const preAuthData = await additionalData.credentialsHelper.runPreAuthentication(
		{ helpers: this.helpers },
		credentials as unknown as ICredentialDataDecryptedObject,
		credentialsType,
	);
	if (preAuthData) {
		Object.assign(credentials, preAuthData);
		oauthTokenData = credentials.oauthTokenData as ClientOAuth2TokenData;
	}

	const token = buildSigningToken(oAuthClient, oauthTokenData, oAuth2Options);

	(requestOptions as IRequestOptions).rejectUnauthorized = !credentials.ignoreSSLIssues;

	// Signs the request by adding authorization headers or query parameters depending
	// on the token-type used.
	const newRequestOptions = token.sign(requestOptions as ClientOAuth2RequestObject);
	const newRequestHeaders = (newRequestOptions.headers = newRequestOptions.headers ?? {});
	// If keep bearer is false remove the it from the authorization header
	if (oAuth2Options?.keepBearer === false && typeof newRequestHeaders.Authorization === 'string') {
		newRequestHeaders.Authorization = newRequestHeaders.Authorization.split(' ')[1];
	}
	if (oAuth2Options?.keyToIncludeInAccessTokenHeader) {
		Object.assign(newRequestHeaders, {
			[oAuth2Options.keyToIncludeInAccessTokenHeader]: token.accessToken,
		});
	}
	const tokenExpiredStatusCode = resolveTokenExpiredStatusCode(oAuth2Options, credentials);
	const shouldSkipTokenRefresh = oAuth2Options?.skipTokenRefresh === true;

	/**
	 * A 401 means the server rejected the token, so it always earns a refresh. Any other
	 * configured status can be ambiguous (a gateway that answers 404 for both an expired token
	 * and a missing page), so `skipRefreshWhileTokenIsFresh` lets a caller ask for the stored
	 * expiry to be checked first, instead of paying a refresh per missing item.
	 */
	const shouldRefreshToken = (status: unknown): boolean => {
		if (shouldSkipTokenRefresh || isAiGatewayManaged(node, credentialsType)) return false;
		if (!isTokenExpiredStatusCode(status, tokenExpiredStatusCode)) return false;
		if (status === 401 || oAuth2Options?.skipRefreshWhileTokenIsFresh !== true) return true;
		return !isTokenExpiryInFuture(credentials.oauthTokenData?.n8n_expires_at);
	};

	const refreshCtx: RefreshOAuth2TokenContext = {
		credentials,
		token,
		credentialsType,
		node,
		additionalData,
		oAuth2Options,
		logger: this.logger,
		helpers: this.helpers,
		mode: this.getMode?.() ?? 'internal',
	};

	const retryWithNewToken = async (
		makeRequest: (opts: ClientOAuth2RequestObject) => Promise<any>,
		// Not `() => never`: the legacy caller resolves with the original response
		// under `simple: false` instead of throwing
		surfaceOriginalError: () => unknown,
	) => {
		// Refresh even when the request cannot be resent, so the next run starts with a valid token
		const newToken = await refreshOrFetchToken(refreshCtx);
		if (hasSingleUseBody(requestOptions)) {
			this.logger.warn(
				`OAuth2 request for credential type "${credentialsType}" was not retried after the token refresh: its multipart/stream body was consumed by the first attempt and cannot be sent again. Surfacing the original response instead.`,
			);
			return surfaceOriginalError();
		}
		const refreshedRequestOptions = newToken.sign(requestOptions as ClientOAuth2RequestObject);
		refreshedRequestOptions.headers = refreshedRequestOptions.headers ?? {};
		if (oAuth2Options?.keyToIncludeInAccessTokenHeader) {
			Object.assign(refreshedRequestOptions.headers, {
				[oAuth2Options.keyToIncludeInAccessTokenHeader]: newToken.accessToken,
			});
		}
		return await makeRequest(refreshedRequestOptions);
	};

	if (isN8nRequest) {
		return await this.helpers.httpRequest(newRequestOptions).catch(async (error: AxiosError) => {
			if (shouldRefreshToken(error.response?.status)) {
				return await retryWithNewToken(
					async (opts) => await this.helpers.httpRequest(opts),
					() => {
						throw error;
					},
				);
			}
			throw error;
		});
	}

	return await this.helpers
		.request(newRequestOptions as IRequestOptions)
		.then((response) => {
			const requestOptions = newRequestOptions as any;
			if (
				requestOptions.resolveWithFullResponse === true &&
				requestOptions.simple === false &&
				shouldRefreshToken(response.statusCode)
			) {
				throw response;
			}
			return response;
		})
		.catch(async (error: IResponseError) => {
			if (shouldRefreshToken(error.statusCode)) {
				return await retryWithNewToken(
					async (opts) => await this.helpers.request(opts),
					() => {
						// Under simple:false the "error" is the full 401 response thrown above;
						// hand it back resolved, matching what the caller gets without a retry
						if (
							'simple' in requestOptions &&
							requestOptions.simple === false &&
							requestOptions.resolveWithFullResponse === true
						) {
							return error;
						}
						throw error;
					},
				);
			}
			throw error;
		});
}

/** @deprecated make these requests using httpRequestWithAuthentication */
export async function requestOAuth1(
	this: IAllExecuteFunctions,
	credentialsType: string,
	requestOptions: IHttpRequestOptions | IRequestOptions,
	isN8nRequest = false,
) {
	removeEmptyBody(requestOptions);

	const credentials = await this.getCredentials(credentialsType);

	if (credentials === undefined) {
		throw new UserError('No credentials were returned');
	}

	if (credentials.oauthTokenData === undefined) {
		throw new UserError('OAuth credentials not connected');
	}

	const oauth = new clientOAuth1({
		consumer: {
			key: credentials.consumerKey as string,
			secret: credentials.consumerSecret as string,
		},
		signature_method: credentials.signatureMethod as string,
		hash_function(base, key) {
			let algorithm: string;
			switch (credentials.signatureMethod) {
				case 'HMAC-SHA256':
					algorithm = 'sha256';
					break;
				case 'HMAC-SHA512':
					algorithm = 'sha512';
					break;
				default:
					algorithm = 'sha1';
					break;
			}
			return createHmac(algorithm, key).update(base).digest('base64');
		},
	});

	const oauthTokenData = credentials.oauthTokenData as IDataObject;

	const token: Token = {
		key: oauthTokenData.oauth_token as string,
		secret: oauthTokenData.oauth_token_secret as string,
	};

	// @ts-expect-error @TECH_DEBT: Remove request library
	requestOptions.data = { ...requestOptions.qs, ...requestOptions.form };

	// Fixes issue that OAuth1 library only works with "url" property and not with "uri"
	if ('uri' in requestOptions && !requestOptions.url) {
		requestOptions.url = requestOptions.uri;
		delete requestOptions.uri;
	}

	requestOptions.headers = oauth.toHeader(
		oauth.authorize(requestOptions as unknown as clientOAuth1.RequestOptions, token),
	) as unknown as Record<string, string>;
	if (isN8nRequest) {
		return await this.helpers.httpRequest(requestOptions as IHttpRequestOptions);
	}

	return await this.helpers
		.request(requestOptions as IRequestOptions)
		.catch(async (error: IResponseError) => {
			// Unknown error so simply throw it
			throw error;
		});
}

export async function refreshOAuth2Token(
	this: IAllExecuteFunctions,
	credentialsType: string,
	node: INode,
	additionalData: IWorkflowExecuteAdditionalData,
	oAuth2Options?: IOAuth2Options,
) {
	const credentials = (await this.getCredentials(
		credentialsType,
	)) as unknown as OAuth2CredentialData;
	// Nothing to refresh: the node's next request surfaces the gateway's own error.
	if (isAiGatewayManaged(node, credentialsType)) {
		return credentials.oauthTokenData as ClientOAuth2TokenData;
	}
	if (credentials.grantType === 'authorizationCode' && credentials.oauthTokenData === undefined) {
		throw new UserError('OAuth credentials not connected');
	}

	const oAuthClient = createOAuth2Client(credentials, additionalData.ssrfBridge);
	const oauthTokenData = credentials.oauthTokenData as ClientOAuth2TokenData | undefined;
	// Client-credentials grants acquire their first token through refreshOrFetchToken as well.
	const token = buildSigningToken(
		oAuthClient,
		oauthTokenData ?? { access_token: '', refresh_token: '' },
		oAuth2Options,
	);

	const newToken = await refreshOrFetchToken({
		credentials,
		token,
		credentialsType,
		node,
		additionalData,
		oAuth2Options,
		logger: this.logger,
		helpers: this.helpers,
		mode: this.getMode?.() ?? 'internal',
	});

	return newToken.data;
}
