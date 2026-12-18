import { Logger } from '@n8n/backend-common';
import { Container } from '@n8n/di';
import type { AxiosRequestConfig, AxiosResponse } from 'axios';
import axios from 'axios';
import crypto from 'crypto';
import FormData from 'form-data';
import type { AgentOptions } from 'https';
import {
	ApplicationError,
	isDomainAllowed,
	UserError,
	type IHttpRequestOptions,
} from 'n8n-workflow';

import { createHttpProxyAgent, createHttpsProxyAgent } from '@/http-proxy';

export function throwIfDomainNotAllowed(
	configOrUrl: AxiosRequestConfig | string,
	allowedDomains?: string,
): void {
	const url =
		typeof configOrUrl === 'string'
			? configOrUrl
			: (buildTargetUrl(configOrUrl.url, configOrUrl.baseURL) ?? configOrUrl.url ?? '');
	if (allowedDomains && !isDomainAllowed(url, { allowedDomains })) {
		throw new ApplicationError(
			`Domain not allowed: This credential is restricted from accessing ${tryParseUrl(url)?.host ?? url}. Only the following domains are allowed: ${allowedDomains}`,
		);
	}
}

/** Attempts to parse a string as a URL. Returns the parsed `URL` or `null` on failure. */
export function tryParseUrl(url: string): URL | null {
	try {
		return new URL(url);
	} catch {
		return null;
	}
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

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access */

const isSameOriginOrHttpToHttpsUpgrade = (fromUrl: URL, toUrl: URL): boolean =>
	fromUrl.origin === toUrl.origin ||
	(fromUrl.protocol === 'http:' && toUrl.protocol === 'https:' && fromUrl.host === toUrl.host);

const deleteHeaderCaseInsensitive = (
	headers: Record<string, unknown> | undefined,
	headerName: string,
): void => {
	if (!headers) {
		return;
	}

	const targetHeader = headerName.toLowerCase();
	for (const key of Object.keys(headers)) {
		if (key.toLowerCase() === targetHeader) {
			delete headers[key];
		}
	}
};

/** Returns an axios `beforeRedirect` callback that re-applies agents and auth headers. */
export const getBeforeRedirectFn = (
	agentOptions: AgentOptions,
	axiosConfig: AxiosRequestConfig,
	proxyConfig: IHttpRequestOptions['proxy'] | string | undefined,
	sendCredentialsOnCrossOriginRedirect: boolean,
	allowedDomains?: string,
) => {
	const untrustedChains = new WeakSet<object>();

	return (
		redirectedRequest: Record<string, any>,
		_responseDetails?: Record<string, any>,
		requestDetails?: { url?: string; headers?: Record<string, string>; method?: string },
	) => {
		throwIfDomainNotAllowed(redirectedRequest.href, allowedDomains);

		const redirectAgentOptions: AgentOptions = {
			...agentOptions,
			servername: redirectedRequest.hostname,
		};
		const customProxyUrl = proxyConfig ? getUrlFromProxyConfig(proxyConfig) : null;

		// Create both agents and set them
		const targetUrl = redirectedRequest.href;
		const httpAgent = createHttpProxyAgent(customProxyUrl, targetUrl, redirectAgentOptions);
		const httpsAgent = createHttpsProxyAgent(customProxyUrl, targetUrl, redirectAgentOptions);

		redirectedRequest.agent = redirectedRequest.href.startsWith('https://')
			? httpsAgent
			: httpAgent;
		redirectedRequest.agents = { http: httpAgent, https: httpsAgent };

		const originalUrl = axiosConfig.baseURL
			? new URL(axiosConfig.url ?? '', axiosConfig.baseURL)
			: new URL(axiosConfig.url ?? '');
		const parsedTargetUrl = new URL(targetUrl);
		const previousUrl =
			requestDetails?.url !== undefined ? tryParseUrl(requestDetails.url) : originalUrl;
		const isTrustedRedirect =
			!untrustedChains.has(redirectedRequest) &&
			previousUrl !== null &&
			isSameOriginOrHttpToHttpsUpgrade(originalUrl, parsedTargetUrl) &&
			isSameOriginOrHttpToHttpsUpgrade(previousUrl, parsedTargetUrl);

		if (!isTrustedRedirect) {
			untrustedChains.add(redirectedRequest);
		}

		// Copy auth headers
		if (isTrustedRedirect || sendCredentialsOnCrossOriginRedirect) {
			const authHeaderKey = searchForHeader(axiosConfig, 'authorization');
			if (authHeaderKey && axiosConfig.headers?.[authHeaderKey]) {
				redirectedRequest.headers ??= {};
				redirectedRequest.headers[authHeaderKey] = axiosConfig.headers[authHeaderKey];
			}
			if (axiosConfig.auth) {
				redirectedRequest.auth = `${axiosConfig.auth.username}:${axiosConfig.auth.password}`;
			}
		} else {
			// Clear Basic auth and any surviving Authorization header on untrusted redirects
			// (e.g. when axios's internal beforeRedirects.auth restores auth on return to the
			// initial origin, or headers survive a cross-origin/subdomain redirect before this hook runs).
			redirectedRequest.auth = undefined;
			deleteHeaderCaseInsensitive(redirectedRequest.headers, 'authorization');
		}
		if (isTrustedRedirect) {
			const cookieHeaderKey = searchForHeader(axiosConfig, 'cookie');
			if (cookieHeaderKey && axiosConfig.headers?.[cookieHeaderKey]) {
				redirectedRequest.headers ??= {};
				redirectedRequest.headers[cookieHeaderKey] = axiosConfig.headers[cookieHeaderKey];
			}
		} else {
			deleteHeaderCaseInsensitive(redirectedRequest.headers, 'cookie');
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
	if (value?.hasOwnProperty('value') && value.hasOwnProperty('options')) {
		form.append(key, value.value, value.options);
	} else {
		form.append(key, value);
	}
};
/* eslint-enable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access */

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

/** Sets the `content-length` header by measuring the FormData stream length. */
export async function generateContentLengthHeader(config: AxiosRequestConfig) {
	if (!(config.data instanceof FormData)) {
		return;
	}

	try {
		const length = await new Promise<number>((res, rej) => {
			// eslint-disable-next-line @typescript-eslint/no-unsafe-call
			config.data.getLength((error: Error | null, dataLength: number) => {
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
	proxyConfig: IHttpRequestOptions['proxy'] | string,
): string | null {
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

export function throwIfProxyNotAllowed(
	proxyConfig: IHttpRequestOptions['proxy'] | string | undefined,
	allowedDomains?: string,
): void {
	const proxyUrl = getUrlFromProxyConfig(proxyConfig);
	if (!proxyUrl) return;

	throwIfDomainNotAllowed(proxyUrl, allowedDomains);
}

/** Resolves `url` against an optional `baseURL`, returning the absolute href. */
export function buildTargetUrl(url?: string, baseURL?: string): string | undefined {
	if (!url) return undefined;

	try {
		return baseURL ? new URL(url, baseURL).href : url;
	} catch {
		return undefined;
	}
}

const SOCKET_PATH_KEYS = ['socketPath', 'path'] as const;

/** Throws when `agentOptions` names a socket path, which replaces the request's host and port as the connection target. */
export function throwIfSocketPath(agentOptions?: AgentOptions): void {
	if (!agentOptions) return;
	for (const key of SOCKET_PATH_KEYS) {
		if (key in agentOptions && (agentOptions as Record<string, unknown>)[key]) {
			throw new UserError(
				`\`agentOptions.${key}\` is not supported. Remove it from \`agentOptions\`.`,
			);
		}
	}
}

/** Sets `httpAgent` and `httpsAgent` on an axios config, respecting proxy and SSRF settings. */
export function setAxiosAgents(
	config: AxiosRequestConfig,
	agentOptions?: AgentOptions,
	proxyConfig?: IHttpRequestOptions['proxy'] | string,
): void {
	throwIfSocketPath(agentOptions);

	if (config.httpAgent || config.httpsAgent) return;

	const customProxyUrl = getUrlFromProxyConfig(proxyConfig);

	const targetUrl = buildTargetUrl(config.url, config.baseURL);

	if (!targetUrl) return;

	config.httpAgent = createHttpProxyAgent(customProxyUrl, targetUrl, agentOptions);
	config.httpsAgent = createHttpsProxyAgent(customProxyUrl, targetUrl, agentOptions);
}
