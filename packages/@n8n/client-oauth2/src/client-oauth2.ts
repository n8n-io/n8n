/* eslint-disable @typescript-eslint/no-explicit-any */
import type { SsrfBridge } from '@n8n/backend-network';
import {
	createHttpProxyAgent,
	createHttpsProxyAgent,
	resolveProxyUrl,
} from '@n8n/backend-network/proxy';
import axios from 'axios';
import type { AxiosRequestConfig, AxiosResponse } from 'axios';
import * as qs from 'querystring';

import type { ClientOAuth2TokenData } from './client-oauth2-token';
import { ClientOAuth2Token } from './client-oauth2-token';
import { CodeFlow } from './code-flow';
import { CredentialsFlow } from './credentials-flow';
import type {
	ClientCertificate,
	Headers,
	OAuth2AccessTokenErrorResponse,
	OAuth2AuthenticationMethod,
	OAuth2ClientCredentialType,
} from './types';
import { getAuthError, tryParseUrl } from './utils';

export interface ClientOAuth2RequestObject {
	url: string;
	method: 'DELETE' | 'GET' | 'HEAD' | 'PATCH' | 'POST' | 'PUT';
	body?: Record<string, any>;
	query?: qs.ParsedUrlQuery;
	headers?: Headers;
	ignoreSSLIssues?: boolean;
}

export interface ClientOAuth2Options {
	clientId: string;
	clientCredentialType?: OAuth2ClientCredentialType;
	clientSecret?: string;
	clientCertificate?: ClientCertificate;
	accessTokenUri: string;
	authentication?: OAuth2AuthenticationMethod;
	authorizationUri?: string;
	redirectUri?: string;
	scopes?: string[];
	scopesSeparator?: ',' | ' ';
	authorizationGrants?: string[];
	state?: string;
	additionalBodyProperties?: Record<string, any>;
	body?: Record<string, any>;
	query?: qs.ParsedUrlQuery;
	resource?: string;
	ignoreSSLIssues?: boolean;
	/**
	 * Extra headers to send on the token request (e.g. a caller-identifying
	 * User-Agent). Only honored by the client-credentials grant today
	 * ({@link CredentialsFlow}); applied before it sets its own `Authorization`,
	 * so a caller can't use this to override the credential's auth header.
	 */
	headers?: Headers;
	/**
	 * When provided, token endpoint requests are validated against the host's
	 * outbound network policy before dispatch, at DNS resolution time, and on
	 * every redirect. Omit to leave the request unchecked. Narrowed to the
	 * methods this client uses so node-facing filters (`NodeEgressFilter`)
	 * qualify as well as the full bridge.
	 */
	ssrfBridge?: Pick<SsrfBridge, 'validateUrl' | 'validateRedirectSync' | 'createSecureLookup'>;
	/**
	 * Proxy URL for token endpoint requests, used instead of the environment's proxy
	 * settings. n8n's simulated-services eval runs set it so token requests reach the
	 * sim server, like the run's other requests.
	 */
	proxy?: string;
}

export class ResponseError extends Error {
	constructor(
		readonly status: number,
		readonly body: unknown,
		readonly code = 'ESTATUS',
		readonly message = `HTTP status ${status}`,
	) {
		super(message);
	}
}

/**
 * Construct an object that can handle the multiple OAuth 2.0 flows.
 */
export class ClientOAuth2 {
	code: CodeFlow;

	credentials: CredentialsFlow;

	constructor(readonly options: ClientOAuth2Options) {
		this.code = new CodeFlow(this);
		this.credentials = new CredentialsFlow(this);
	}

	/**
	 * Create a new token from existing data.
	 */
	createToken(data: ClientOAuth2TokenData, type?: string): ClientOAuth2Token {
		return new ClientOAuth2Token(this, {
			...data,
			...(typeof type === 'string' ? { token_type: type } : type),
		});
	}

	/**
	 * Request an access token from the OAuth2 server.
	 *
	 * @throws {ResponseError} If the response is an unexpected status code.
	 * @throws {AuthError} If the response is an authentication error.
	 */
	async accessTokenRequest(options: ClientOAuth2RequestObject): Promise<ClientOAuth2TokenData> {
		let url = options.url;
		const query = qs.stringify(options.query);

		if (query) {
			url += (url.indexOf('?') === -1 ? '?' : '&') + query;
		}

		const requestConfig: AxiosRequestConfig = {
			url,
			method: options.method,
			data: qs.stringify(options.body),
			headers: options.headers,
			transformResponse: (res: unknown) => res,
			// Axios rejects the promise by default for all status codes 4xx.
			// We override this to reject promises only on 5xxs
			validateStatus: (status) => status < 500,
			// In the shipped artifact this package resolves its own axios copy, which
			// n8n's shared axios defaults (including the 300s timeout) do not reach —
			// so bound the request explicitly. Matches the shared default.
			timeout: 300_000,
			// Disable axios's built-in proxy handling; the agents built below own
			// env-proxy routing, avoiding double-proxying in corporate proxy-chain
			// environments.
			proxy: false,
		};

		const { ssrfBridge } = this.options;

		if (ssrfBridge) {
			const parsed = tryParseUrl(url);
			if (parsed) {
				const result = await ssrfBridge.validateUrl(parsed);
				if (!result.ok) throw result.error;
			}
		}

		const buildAgents = (targetUrl: string) => {
			const proxyUrl = this.options.proxy ?? resolveProxyUrl(targetUrl);

			// Re-check DNS on the agent so a hostname that changes address between
			// validation and connect is still caught. Skip the lookup behind a proxy:
			// the agent resolves the proxy host, not the final target.
			const lookup = proxyUrl ? undefined : ssrfBridge?.createSecureLookup();

			return {
				httpsAgent: createHttpsProxyAgent(targetUrl, this.options.proxy, {
					...(options.ignoreSSLIssues ? { rejectUnauthorized: false } : {}),
					...(lookup ? { lookup } : {}),
				}),
				httpAgent: createHttpProxyAgent(targetUrl, this.options.proxy, {
					...(lookup ? { lookup } : {}),
				}),
			};
		};

		// Always build explicit agents per request. In shipped artifacts this package
		// resolves its own axios copy, outside n8n's shared agent interceptor. Passing
		// explicit agents enforces env-proxy routing and avoids falling back to
		// process-global http(s).globalAgent or axios defaults.
		const { httpAgent, httpsAgent } = buildAgents(url);
		requestConfig.httpsAgent = httpsAgent;
		requestConfig.httpAgent = httpAgent;

		// Re-resolve agents on redirects so a hop across the NO_PROXY boundary or
		// between HTTP and HTTPS uses the proxy and SSRF lookup for the new target.
		requestConfig.beforeRedirect = (redirected) => {
			const redirectUrl = String(redirected.href);

			if (ssrfBridge) {
				ssrfBridge.validateRedirectSync(redirectUrl);
			}

			const { httpAgent: redirectHttpAgent, httpsAgent: redirectHttpsAgent } =
				buildAgents(redirectUrl);
			redirected.agents = { http: redirectHttpAgent, https: redirectHttpsAgent };
			redirected.agent = redirectUrl.toLowerCase().startsWith('https:')
				? redirectHttpsAgent
				: redirectHttpAgent;
		};

		const response = await axios.request(requestConfig);

		if (response.status >= 400) {
			const body = this.parseResponseBody<OAuth2AccessTokenErrorResponse>(response);
			const authErr = getAuthError(body);

			if (authErr) throw authErr;
			else throw new ResponseError(response.status, response.data);
		}

		if (response.status >= 300) {
			throw new ResponseError(response.status, response.data);
		}

		// Some providers (such as Zoho and GitHub) return OAuth2 errors with HTTP 200.
		const body = this.parseResponseBody<ClientOAuth2TokenData>(response);
		const authErr = getAuthError(body);

		if (authErr && !body.access_token) throw authErr;

		return body;
	}

	/**
	 * Attempt to parse response body based on the content type.
	 */
	private parseResponseBody<T extends object>(response: AxiosResponse<unknown>): T {
		const contentType = (response.headers['content-type'] as string) ?? '';
		const body = response.data as string;

		if (contentType.startsWith('application/x-www-form-urlencoded')) {
			return qs.parse(body) as T;
		}

		// RFC 6749 §5.1 mandates a JSON body, not a JSON content-type header.
		// Parse by body shape so providers that mislabel JSON (e.g. text/plain) still work.
		try {
			return JSON.parse(body) as T;
		} catch {
			const preview = body.length > 100 ? body.slice(0, 100) + '...' : body;
			throw new ResponseError(
				response.status,
				body,
				undefined,
				`Expected JSON response from OAuth2 token endpoint (content-type: ${contentType || 'none'}) but received: ${preview}`,
			);
		}
	}
}
