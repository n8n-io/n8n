import { Logger } from '@n8n/backend-common';
import { Container } from '@n8n/di';
import { UserError } from '@n8n/errors';
import { isRecord } from '@n8n/utils/is-record';
import type { AxiosRequestConfig, AxiosResponse } from 'axios';
import axios from 'axios';
import crypto from 'crypto';
import FormData from 'form-data';
import type { AgentOptions } from 'https';
import {
	assertUrlAllowed,
	type IHttpRequestOptions,
	type IRequestOptions,
	type IgnoreStatusErrorConfig,
} from 'n8n-workflow';
import net from 'node:net';
import { Readable } from 'node:stream';

import { hasProxyEnvironmentVariables } from '../../proxy/proxy-resolution';
import type { SsrfBridge } from '../../ssrf';
import { buildNodeAgents, isSupportedProxyUrl } from '../node-agents';
import type { ProxyOption, SsrfOption } from '../node-agents';

export function throwIfDomainNotAllowed(
	configOrUrl: AxiosRequestConfig | string,
	allowedDomains?: string,
): void {
	// Resolve the bare target rather than `axios.getUri()`, which also serializes
	// `config.params` onto the string. The allowlist check only needs the hostname,
	// and this URL is what the thrown message embeds.
	const url =
		typeof configOrUrl === 'string'
			? configOrUrl
			: (buildTargetUrl(configOrUrl.url, configOrUrl.baseURL) ?? configOrUrl.url ?? '');
	assertUrlAllowed({ url, allowedDomains });
}

export function throwIfProxyNotAllowed(
	proxyConfig: IHttpRequestOptions['proxy'] | string | undefined,
	allowedDomains?: string,
): void {
	const proxyUrl = getUrlFromProxyConfig(proxyConfig);
	if (!isSupportedProxyUrl(proxyUrl)) return;

	assertUrlAllowed({ url: proxyUrl, allowedDomains });
}

/** Attempts to parse a string as a URL. Returns the parsed `URL` or `null` on failure. */
export function tryParseUrl(url: string): URL | null {
	try {
		return new URL(url);
	} catch {
		return null;
	}
}

/** Type guard for `IgnoreStatusErrorConfig` objects. */
export function isIgnoreStatusErrorConfig(
	ignoreHttpStatusErrors: unknown,
): ignoreHttpStatusErrors is IgnoreStatusErrorConfig {
	return (
		typeof ignoreHttpStatusErrors === 'object' &&
		ignoreHttpStatusErrors !== null &&
		'ignore' in ignoreHttpStatusErrors &&
		ignoreHttpStatusErrors.ignore === true
	);
}

/** Case-insensitive lookup of a header name in an axios config. */
export function searchForHeader(config: AxiosRequestConfig, headerName: string) {
	if (config.headers === undefined) {
		return undefined;
	}

	const headerNames = Object.keys(config.headers);
	headerName = headerName.toLowerCase();
	return headerNames.find((thisHeader) => thisHeader.toLowerCase() === headerName);
}

/**
 * The SNI to announce when connecting to `host`.
 *
 * @returns the host, or `undefined` when it carries no name to announce: SNI takes a
 * hostname and never an IP literal (RFC 6066 §3), and Node ignores IP values.
 */
export function sniFor(host: string | null | undefined): string | undefined {
	if (!host) {
		return undefined;
	}
	// A URL hostname keeps the brackets of an IPv6 literal; `net.isIP` expects it bare.
	const unbracketed = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
	if (net.isIP(unbracketed)) {
		return undefined;
	}
	return host;
}

/** Extracts the hostname from a request object's URL or URI. */
export const getHostFromRequestObject = (
	requestObject: Partial<{
		url: string;
		uri: string;
		baseURL: string;
	}>,
): string | null => {
	try {
		const url = (requestObject.url ?? requestObject.uri) as string;
		return new URL(url, requestObject.baseURL).hostname;
	} catch (error) {
		return null;
	}
};

/**
 * Resolves a custom proxy URL (a runtime string) into a {@link ProxyOption}.
 * Falls back to `'env'` when no custom proxy is configured,
 * or when the configured value is not a supported proxy URL.
 */
export function resolveProxyOption(customProxyUrl: string | null): ProxyOption {
	if (!customProxyUrl) {
		return 'env';
	}

	if (isSupportedProxyUrl(customProxyUrl)) {
		return customProxyUrl;
	}

	Container.get(Logger).warn(
		`Ignoring unsupported proxy URL "${customProxyUrl}", falling back to environment proxy settings`,
	);
	return 'env';
}

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access */

/** Matches the names of headers that carry credentials, in any case. */
export const CREDENTIAL_HEADER_PATTERN = /^(?:authorization|proxy-authorization|cookie)$/i;

/**
 * Whether a redirect only upgrades `http` to `https` on the same host and default ports.
 * @returns {boolean} `false` when either URL cannot be parsed.
 */
export function isSameHostHttpsUpgrade(fromUrl: string, toUrl: string): boolean {
	const from = tryParseUrl(fromUrl);
	const to = tryParseUrl(toUrl);
	return (
		from?.protocol === 'http:' &&
		to?.protocol === 'https:' &&
		from.hostname === to.hostname &&
		from.port === '' &&
		to.port === ''
	);
}

/**
 * Whether a redirect targets a subdomain of the original host on the same port
 * without downgrading the protocol.
 */
function isSubdomainWithoutProtocolDowngrade(from: URL, to: URL): boolean {
	const isProtocolAllowed =
		to.protocol === from.protocol || (from.protocol === 'http:' && to.protocol === 'https:');
	return (
		isProtocolAllowed &&
		from.port === to.port &&
		to.hostname.length > from.hostname.length + 1 &&
		to.hostname.endsWith(`.${from.hostname}`)
	);
}

export type RedirectCredentialPolicy =
	| { allowCredentials: false }
	| {
			allowCredentials: true;
			allowCookie: boolean;
			allowAnyCaseAuthorization: boolean;
	  };

/**
 * Decides which credentials may carry over from `originalUrl` to `targetUrl`.
 * Shared by the axios `beforeRedirect` callback and the manual SSRF redirect follower.
 */
export function getRedirectCredentialPolicy(
	originalUrl: string | undefined,
	targetUrl: string,
	sendCredentialsOnCrossOriginRedirect: boolean,
): RedirectCredentialPolicy {
	// Stryker disable next-line ConditionalExpression: tryParseUrl returns null for undefined as well
	const originalParsed = originalUrl !== undefined ? tryParseUrl(originalUrl) : null;
	const targetParsed = tryParseUrl(targetUrl);
	if (originalParsed === null || targetParsed === null) {
		return sendCredentialsOnCrossOriginRedirect
			? { allowCredentials: true, allowCookie: false, allowAnyCaseAuthorization: false }
			: { allowCredentials: false };
	}

	const isSameOriginOrHttpsUpgrade =
		originalParsed.origin === targetParsed.origin ||
		isSameHostHttpsUpgrade(originalParsed.href, targetParsed.href);
	if (isSameOriginOrHttpsUpgrade) {
		return {
			allowCredentials: true,
			allowCookie: true,
			allowAnyCaseAuthorization: true,
		};
	}

	if (!sendCredentialsOnCrossOriginRedirect) {
		return { allowCredentials: false };
	}

	return {
		allowCredentials: true,
		allowCookie: false,
		allowAnyCaseAuthorization: isSubdomainWithoutProtocolDowngrade(originalParsed, targetParsed),
	};
}

function decodeURIComponentSafe(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

/** Extracts decoded HTTP Basic credentials embedded in a URL, matching axios's http adapter. */
export function extractUrlCredentials(
	url: string | undefined,
): { username: string; password: string } | undefined {
	// Stryker disable next-line ConditionalExpression: tryParseUrl returns null for undefined as well
	const parsed = url !== undefined ? tryParseUrl(url) : null;
	if (!parsed || (!parsed.username && !parsed.password)) {
		return undefined;
	}
	return {
		username: decodeURIComponentSafe(parsed.username),
		password: decodeURIComponentSafe(parsed.password),
	};
}

/** Removes credential headers and request auth from a `follow-redirects` request. */
function removeCredentials(redirectedRequest: Record<string, any>): void {
	for (const name of Object.keys(redirectedRequest.headers ?? {})) {
		if (CREDENTIAL_HEADER_PATTERN.test(name.trim())) {
			delete redirectedRequest.headers[name];
		}
	}
	delete redirectedRequest.auth;
}

function hasExactCaseAuthorizationHeader(headers: AxiosRequestConfig['headers']): boolean {
	return Object.entries(headers ?? {}).some(
		([name, value]) => Boolean(value) && name.trim() === 'Authorization',
	);
}

/**
 * Whether a credential header may carry over to the next redirect hop.
 * Shared by the axios `beforeRedirect` callback and the manual SSRF redirect follower:
 * - `Cookie`: only when `credentialPolicy.allowCookie`
 * - `Authorization`: any case when `allowAnyCaseAuthorization`, else exact-case `Authorization`
 *   (or when `options.hasExactCaseAuthorization` is true, e.g. axios merged a lowercase
 *   `authorization` param with an exact-case `Authorization` credential header)
 * - `Proxy-Authorization`: only when `options.includeProxyAuthorization` is true
 */
export function shouldRestoreCredentialHeaderOnRedirect(
	rawName: string,
	credentialPolicy: Extract<RedirectCredentialPolicy, { allowCredentials: true }>,
	options?: {
		includeProxyAuthorization?: boolean;
		hasExactCaseAuthorization?: boolean;
	},
): boolean {
	const name = rawName.trim();
	const lowerName = name.toLowerCase();

	if (!CREDENTIAL_HEADER_PATTERN.test(name)) return false;
	if (lowerName === 'cookie') return credentialPolicy.allowCookie;
	if (lowerName === 'authorization') {
		return (
			credentialPolicy.allowAnyCaseAuthorization ||
			name === 'Authorization' ||
			options?.hasExactCaseAuthorization === true
		);
	}
	return options?.includeProxyAuthorization === true;
}

/**
 * Restores credential headers and `auth` on a redirect request.
 * Axios removes `authorization` and `cookie` before `beforeRedirect` on any origin change,
 * including same-host `http:` to `https:` upgrades and subdomain hops.
 * Uses the first hop's `requestDetails.headers` (snapshotted per redirect chain) so
 * redirects reflect the normalized, sanitized headers axios actually sent (including
 * Digest headers and Basic-auth precedence) while preserving credentials across chains
 * that leave and return to the original origin.
 * When `axiosConfig.auth` or URL credentials are set and no `authorization` header was sent
 * on the first hop, restores Basic `auth`.
 */
function restoreCredentials(
	redirectedRequest: Record<string, any>,
	axiosConfig: AxiosRequestConfig,
	options: {
		sentHeaders?: Record<string, unknown>;
		credentialPolicy: Extract<RedirectCredentialPolicy, { allowCredentials: true }>;
		urlCredentials: AxiosRequestConfig['auth'];
	},
): void {
	const basicAuth = axiosConfig.auth ?? options.urlCredentials;
	let sentAuthorizationHeader = false;

	if (options.sentHeaders && redirectedRequest.headers) {
		const hasExactCaseAuthorization = hasExactCaseAuthorizationHeader(axiosConfig.headers);
		for (const [name, value] of Object.entries(options.sentHeaders)) {
			if (!value) {
				continue;
			}
			const trimmedName = name.trim();
			const lowerName = trimmedName.toLowerCase();
			if (lowerName === 'authorization') {
				sentAuthorizationHeader = true;
			}
			if (
				!shouldRestoreCredentialHeaderOnRedirect(trimmedName, options.credentialPolicy, {
					hasExactCaseAuthorization,
				})
			) {
				continue;
			}
			for (const existingName of Object.keys(redirectedRequest.headers)) {
				if (existingName.trim().toLowerCase() === lowerName) {
					delete redirectedRequest.headers[existingName];
				}
			}
			redirectedRequest.headers[trimmedName] = value;
		}
	}
	if (basicAuth && !sentAuthorizationHeader) {
		redirectedRequest.auth = `${basicAuth.username}:${basicAuth.password}`;
	}
}

/** Returns an axios `beforeRedirect` callback that re-applies agents and auth headers. */
export const getBeforeRedirectFn = (
	agentOptions: AgentOptions,
	axiosConfig: AxiosRequestConfig,
	proxyConfig: IHttpRequestOptions['proxy'] | string | undefined,
	sendCredentialsOnCrossOriginRedirect: boolean,
	allowedDomains?: string,
	ssrf: SsrfOption = 'disabled',
) => {
	// Snapshot the first hop's sent headers per redirect chain (`redirectedRequest` is
	// follow-redirects' `this._options`, reused across hops of one request and freshly
	// allocated on each new axios call such as a Digest retry).
	const initialHeadersByRequest = new WeakMap<object, Record<string, unknown>>();

	return (
		redirectedRequest: Record<string, any>,
		_responseDetails?: Record<string, any>,
		requestDetails?: { headers?: Record<string, unknown> },
	) => {
		throwIfDomainNotAllowed(redirectedRequest.href, allowedDomains);
		// SSRF: validate redirect target synchronously for direct-IP URIs.
		// Hostname-based redirect targets are caught by secureLookup on the agent.
		if (ssrf !== 'disabled') {
			ssrf.validateRedirectSync(redirectedRequest.href);
		}

		const redirectAgentOptions: AgentOptions = {
			...agentOptions,
			servername: sniFor(redirectedRequest.hostname as string | undefined),
		};
		const customProxyUrl = proxyConfig ? getUrlFromProxyConfig(proxyConfig) : null;
		const proxy = resolveProxyOption(customProxyUrl);

		const targetUrl = redirectedRequest.href;
		const { httpAgent, httpsAgent } = buildNodeAgents(proxy, ssrf, redirectAgentOptions);

		redirectedRequest.agent = redirectedRequest.href.startsWith('https://')
			? httpsAgent
			: httpAgent;
		redirectedRequest.agents = { http: httpAgent, https: httpsAgent };

		let sentHeaders = initialHeadersByRequest.get(redirectedRequest);
		if (!sentHeaders && requestDetails?.headers) {
			sentHeaders = { ...requestDetails.headers };
			initialHeadersByRequest.set(redirectedRequest, sentHeaders);
		}

		// An original target that cannot be resolved counts as cross-origin.
		const originalHref = buildTargetUrl(axiosConfig.url, axiosConfig.baseURL);
		const credentialPolicy = getRedirectCredentialPolicy(
			originalHref,
			targetUrl,
			sendCredentialsOnCrossOriginRedirect,
		);
		// Copy auth headers
		if (credentialPolicy.allowCredentials) {
			restoreCredentials(redirectedRequest, axiosConfig, {
				sentHeaders,
				credentialPolicy,
				urlCredentials: extractUrlCredentials(originalHref),
			});
		} else {
			// follow-redirects keeps credential headers on subdomain and http-to-https hops.
			removeCredentials(redirectedRequest);
		}
	};
};

/** Builds a Digest-Auth `Authorization` header from a 401 challenge response. */
export function digestAuthAxiosConfig(
	axiosConfig: AxiosRequestConfig,
	response: AxiosResponse,
	auth: AxiosRequestConfig['auth'],
): AxiosRequestConfig {
	const authDetails = response.headers['www-authenticate']
		.split(',')
		.map((v: string) => v.split('='));
	if (authDetails) {
		const nonceCount = '000000001';
		const cnonce = crypto.randomBytes(24).toString('hex');
		const realm: string = authDetails
			.find((el: any) => el[0].toLowerCase().indexOf('realm') > -1)[1]
			.replace(/"/g, '');
		// If authDetails does not have opaque, we should not add it to authorization.
		const opaqueKV = authDetails.find((el: any) => el[0].toLowerCase().indexOf('opaque') > -1);
		const opaque: string = opaqueKV ? opaqueKV[1].replace(/"/g, '') : undefined;
		const nonce: string = authDetails
			.find((el: any) => el[0].toLowerCase().indexOf('nonce') > -1)[1]
			.replace(/"/g, '');
		const ha1 = crypto
			.createHash('md5')
			.update(`${auth?.username as string}:${realm}:${auth?.password as string}`)
			.digest('hex');
		const url = new URL(axios.getUri(axiosConfig));
		const path = url.pathname + url.search;
		const ha2 = crypto
			.createHash('md5')
			.update(`${axiosConfig.method ?? 'GET'}:${path}`)
			.digest('hex');
		const response = crypto
			.createHash('md5')
			.update(`${ha1}:${nonce}:${nonceCount}:${cnonce}:auth:${ha2}`)
			.digest('hex');
		let authorization =
			`Digest username="${auth?.username as string}",realm="${realm}",` +
			`nonce="${nonce}",uri="${path}",qop="auth",algorithm="MD5",` +
			`response="${response}",nc="${nonceCount}",cnonce="${cnonce}"`;
		// Only when opaque exists, add it to authorization.
		if (opaque) {
			authorization += `,opaque="${opaque}"`;
		}
		if (axiosConfig.headers) {
			axiosConfig.headers.authorization = authorization;
		} else {
			axiosConfig.headers = { authorization };
		}
	}
	return axiosConfig;
}

const pushFormDataValue = (form: FormData, key: string, value: any) => {
	if (typeof value === 'object' && value !== null && 'value' in value && 'options' in value) {
		form.append(key, value.value, value.options);
	} else {
		form.append(key, value);
	}
};
/* eslint-enable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access */

const streamOfFormDataValue = (value: unknown) => {
	if (value instanceof Readable) return value;
	if (isRecord(value) && 'options' in value && value.value instanceof Readable) return value.value;
	return undefined;
};

/**
 * Destroys the streams in a request body: a stream, a `FormData`, or form fields that hold
 * streams. A request that fails leaves an unread file stream open until garbage collection.
 */
export const destroyRequestBody = (body: unknown) => {
	if (body instanceof Readable) {
		body.destroy();
	} else if (isFormDataInstance(body)) {
		// `isFormDataInstance` matches on `getHeaders` and `append` only.
		if (typeof body.destroy === 'function') body.destroy();
	} else if (isRecord(body) && !ArrayBuffer.isView(body)) {
		for (const field of Object.values(body)) {
			const values: unknown[] = Array.isArray(field) ? field : [field];
			values.forEach((value) => streamOfFormDataValue(value)?.destroy());
		}
	}
};

/** Converts a plain object into a `FormData` instance, handling arrays and option objects. */
export const createFormDataObject = (data: Record<string, unknown>) => {
	const formData = new FormData();
	const keys = Object.keys(data);
	keys.forEach((key) => {
		const formField = data[key];

		if (formField instanceof Array) {
			formField.forEach((item) => {
				pushFormDataValue(formData, key, item);
			});
		} else {
			pushFormDataValue(formData, key, formField);
		}
	});
	return formData;
};

/**
 * Duck-type check for FormData instances. Using `instanceof` fails when
 * multiple copies of the `form-data` package are installed
 * (e.g. one instance in one package, another in another package),
 * because each copy has its own constructor reference.
 */
export function isFormDataInstance(data: unknown): data is FormData {
	return (
		data instanceof FormData ||
		(typeof data === 'object' &&
			data !== null &&
			'getHeaders' in data &&
			typeof data.getHeaders === 'function' &&
			'append' in data &&
			typeof (data as { append: unknown }).append === 'function')
	);
}

/**
 * Builds the per-request Node agent options (TLS `servername`, cert validation, ...) from an `IHttpRequestOptions`.
 * Shared by the axios config builder and the manual redirect follower so both derive agents the same way.
 */
export function buildAgentOptions(n8nRequest: IHttpRequestOptions): AgentOptions {
	const servername = sniFor(getHostFromRequestObject(n8nRequest));
	const agentOptions: AgentOptions = { ...n8nRequest.agentOptions };
	if (servername) {
		agentOptions.servername = servername;
	}
	if (n8nRequest.skipSslCertificateValidation === true) {
		agentOptions.rejectUnauthorized = false;
	}
	return agentOptions;
}

/**
 * @returns true when a status code is in the 3xx range.
 *
 * Mirrors `follow-redirects`, which follows any 3xx response carrying a `Location` header
 * (RFC 7231 §6.4) rather than an allow-list of specific codes. The `Location` is checked
 * separately at the follow site, so a 3xx without one (e.g. `304`) is not followed and falls
 * through to the caller's status policy.
 */
export function isRedirectStatus(status: number): boolean {
	return status >= 300 && status < 400;
}

/**
 * @returns the `Location` header from an axios response, if present and a string.
 */
export function getRedirectLocation(response: AxiosResponse): string | undefined {
	const headers = response.headers as Record<string, unknown> | undefined;
	const location = headers?.location;
	return typeof location === 'string' ? location : undefined;
}

/**
 * Whether a proxy may carry this request.
 * @returns true when an explicit proxy is set, or any proxy environment variable is configured
 */
export function isProxyPotentiallyActive(
	proxyConfig?: IHttpRequestOptions['proxy'] | string,
): boolean {
	const configSupported = isSupportedProxyUrl(getUrlFromProxyConfig(proxyConfig));
	return configSupported || hasProxyEnvironmentVariables();
}

/** Sets the `content-length` header by measuring the FormData stream length. */
export async function generateContentLengthHeader(config: AxiosRequestConfig) {
	if (!isFormDataInstance(config.data)) {
		return;
	}

	const formData = config.data;
	try {
		const length = await new Promise<number>((res, rej) => {
			formData.getLength((error: Error | null, dataLength: number) => {
				if (error) rej(error);
				else res(dataLength);
			});
		});
		config.headers = {
			...config.headers,
			'content-length': length,
		};
	} catch (error) {
		Container.get(Logger).error('Unable to calculate form data length', { error });
	}
}

/** Converts an `IHttpRequestOptions['proxy']` (object or string) into a proxy URL string. */
export function getUrlFromProxyConfig(
	proxyConfig: IHttpRequestOptions['proxy'] | string | undefined | null,
): string | null {
	if (!proxyConfig) {
		return null;
	}

	if (typeof proxyConfig === 'string') {
		const isValidUrl = !!tryParseUrl(proxyConfig);
		return isValidUrl ? proxyConfig : null;
	}

	if (!proxyConfig?.host) return null;

	const { protocol, host, port, auth } = proxyConfig;
	const safeProtocol = protocol?.endsWith(':') ? protocol.slice(0, -1) : (protocol ?? 'http');

	try {
		const url = new URL(`${safeProtocol}://${host}`);
		if (port !== undefined) url.port = String(port);
		if (auth?.username) {
			url.username = auth.username;
			url.password = auth.password ?? '';
		}
		return url.href;
	} catch {
		return null;
	}
}

// Same pattern as axios `isAbsoluteURL`.
const ABSOLUTE_URL_REGEX = /^([a-z][a-z\d+\-.]*:)?\/\//i;

/**
 * Resolves `url` against an optional `baseURL`, returning the absolute href.
 *
 * Mirrors how axios composes the request target, including the case of an absent
 * or empty `url`, where the request goes to `baseURL` on its own.
 */
export function buildTargetUrl(url?: string, baseURL?: string): string | undefined {
	try {
		if (!url) {
			return baseURL ? new URL(baseURL).href : undefined;
		}
		// Join and parse the way axios does (`buildFullPath` and the http adapter), so
		// the checked target is the dispatched one. Axios ignores `baseURL` for an
		// absolute `url`.
		if (!baseURL || ABSOLUTE_URL_REGEX.test(url)) return new URL(url).href;
		// A loop, not `/\/+$/`, which backtracks on long runs of slashes.
		let end = baseURL.length;
		while (end > 0 && baseURL.charCodeAt(end - 1) === 47) end--;
		return new URL(`${baseURL.slice(0, end)}/${url.replace(/^\/+/, '')}`).href;
	} catch {
		return undefined;
	}
}

/**
 * Like `buildTargetUrl`, but throws when `url` or `baseURL` is set and no target
 * can be resolved from them. Callers use it so that an unresolvable target
 * stops the request instead of skipping the URL checks.
 */
export function resolveTargetUrl(url?: string, baseURL?: string): string | undefined {
	const target = buildTargetUrl(url, baseURL);
	if (target === undefined && (url || baseURL)) {
		throw new UserError('The request target is not a valid URL');
	}
	return target;
}

/** Sets `httpAgent` and `httpsAgent` on an axios config, respecting proxy and SSRF settings. */
export function setAxiosAgents(
	config: AxiosRequestConfig,
	agentOptions?: AgentOptions,
	proxyConfig?: IHttpRequestOptions['proxy'] | string,
	ssrf: SsrfOption = 'disabled',
): void {
	if (config.httpAgent || config.httpsAgent) return;

	const targetUrl =
		ssrf === 'disabled'
			? buildTargetUrl(config.url, config.baseURL)
			: resolveTargetUrl(config.url, config.baseURL);

	if (!targetUrl) return;

	const customProxyUrl = proxyConfig ? getUrlFromProxyConfig(proxyConfig) : null;
	const proxy = resolveProxyOption(customProxyUrl);

	const { httpAgent, httpsAgent } = buildNodeAgents(proxy, ssrf, agentOptions);
	config.httpAgent = httpAgent;
	config.httpsAgent = httpsAgent;
}

/** Validates a URL against SSRF protection rules. Throws UserError if blocked. */
export async function validateUrlSsrf(
	url: string | undefined,
	ssrfBridge?: SsrfBridge,
): Promise<void> {
	if (!ssrfBridge || !url) return;

	const parsed = tryParseUrl(url);
	if (!parsed) return;

	const result = await ssrfBridge.validateUrl(parsed);
	if (!result.ok) {
		throw result.error;
	}
}

export async function validateProxySsrf(
	proxyConfig: IHttpRequestOptions['proxy'] | string | undefined,
	ssrfBridge?: SsrfBridge,
): Promise<void> {
	const proxyUrl = getUrlFromProxyConfig(proxyConfig);
	if (!isSupportedProxyUrl(proxyUrl)) return;

	await validateUrlSsrf(proxyUrl, ssrfBridge);
}

/**
 * Resolves the raw target of a legacy request object, i.e. the value the axios
 * config carries as its `url`.
 *
 * `url` wins over its `uri` alias whenever it is set, mirroring the precedence of
 * the `request` library. Single source of truth for the legacy target so the
 * pre-flight SSRF check and the dispatched request can never read different
 * fields.
 */
// oxlint-disable-next-line typescript/no-deprecated
export function resolveLegacyRequestTarget(requestObject: IRequestOptions): string | undefined {
	return (requestObject.url ?? requestObject.uri)?.toString();
}

/** Resolves the absolute target of a legacy request object, honouring `baseURL`. */
// oxlint-disable-next-line typescript/no-deprecated
export function resolveLegacyRequestUrl(requestObject: IRequestOptions): string | undefined {
	const rawUrl = resolveLegacyRequestTarget(requestObject);
	const baseURL = requestObject.baseURL?.toString();
	return resolveTargetUrl(rawUrl, baseURL);
}
