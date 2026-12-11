import { Logger } from '@n8n/backend-common';
import { Container } from '@n8n/di';
import type { AxiosRequestConfig, AxiosResponse } from 'axios';
import axios from 'axios';
import FormData from 'form-data';
import { createServer } from 'node:http';
import { PassThrough } from 'node:stream';
import { mock } from 'vitest-mock-extended';

import { makeSsrfBridge } from '../../../ssrf/__tests__/mock-ssrf-bridge';
import { buildNodeAgents } from '../../node-agents';
import {
	buildAgentOptions,
	buildTargetUrl,
	createFormDataObject,
	destroyRequestBody,
	digestAuthAxiosConfig,
	extractUrlCredentials,
	generateContentLengthHeader,
	getBeforeRedirectFn,
	getHostFromRequestObject,
	getRedirectCredentialPolicy,
	getRedirectLocation,
	getUrlFromProxyConfig,
	isIgnoreStatusErrorConfig,
	isProxyPotentiallyActive,
	isRedirectStatus,
	isSameHostHttpsUpgrade,
	resolveLegacyRequestTarget,
	resolveLegacyRequestUrl,
	searchForHeader,
	setAxiosAgents,
	shouldRestoreCredentialHeaderOnRedirect,
	throwIfDomainNotAllowed,
	tryParseUrl,
	validateProxySsrf,
} from '../utils';

// Agent construction is owned by `buildNodeAgents` (./factory).
// SSRF lookup injection is exercised there; here we only assert the transport
// policy (proxy + ssrf option) that the axios utils forward to it.
vi.mock('../../node-agents', () => ({
	buildNodeAgents: vi.fn((_proxy, _ssrf, opts?: Record<string, unknown>) => ({
		httpAgent: { type: 'http', ...opts },
		httpsAgent: { type: 'https', ...opts },
	})),
	isSupportedProxyUrl: (value: string | null | undefined) =>
		typeof value === 'string' && (value.startsWith('http://') || value.startsWith('https://')),
}));

describe('isIgnoreStatusErrorConfig', () => {
	test('should return true for valid IgnoreStatusErrorConfig', () => {
		expect(isIgnoreStatusErrorConfig({ ignore: true, except: [401] })).toBe(true);
		expect(isIgnoreStatusErrorConfig({ ignore: true })).toBe(true);
	});

	test('should return false when ignore is not true', () => {
		expect(isIgnoreStatusErrorConfig({ ignore: false })).toBe(false);
	});

	test('should return false for non-object values', () => {
		expect(isIgnoreStatusErrorConfig(true)).toBe(false);
		expect(isIgnoreStatusErrorConfig(null)).toBe(false);
		expect(isIgnoreStatusErrorConfig(undefined)).toBe(false);
		expect(isIgnoreStatusErrorConfig('string')).toBe(false);
	});
});

describe('searchForHeader', () => {
	test('should find header case-insensitively', () => {
		const config: AxiosRequestConfig = {
			headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token' },
		};
		expect(searchForHeader(config, 'content-type')).toBe('Content-Type');
		expect(searchForHeader(config, 'AUTHORIZATION')).toBe('Authorization');
	});

	test('should return undefined when header is not found', () => {
		const config: AxiosRequestConfig = { headers: { 'Content-Type': 'application/json' } };
		expect(searchForHeader(config, 'Authorization')).toBeUndefined();
	});

	test('should return undefined when headers are undefined', () => {
		expect(searchForHeader({}, 'Content-Type')).toBeUndefined();
	});
});

describe('getHostFromRequestObject', () => {
	test('should extract hostname from url', () => {
		expect(getHostFromRequestObject({ url: 'https://example.com/path' })).toBe('example.com');
	});

	test('should extract hostname from uri', () => {
		expect(getHostFromRequestObject({ uri: 'https://example.com/path' })).toBe('example.com');
	});

	test('should resolve relative url with baseURL', () => {
		expect(getHostFromRequestObject({ url: '/path', baseURL: 'https://example.com' })).toBe(
			'example.com',
		);
	});

	test('should return null for invalid URLs', () => {
		expect(getHostFromRequestObject({ url: 'not-a-url' })).toBeNull();
		expect(getHostFromRequestObject({})).toBeNull();
	});
});

describe('throwIfDomainNotAllowed', () => {
	test('should not throw when the host is on the allowlist', () => {
		expect(() =>
			throwIfDomainNotAllowed({ url: 'https://example.com/api' }, 'example.com'),
		).not.toThrow();
	});

	test('should not throw when no allowlist is configured', () => {
		expect(() => throwIfDomainNotAllowed({ url: 'https://other.com/api' })).not.toThrow();
	});

	test('should throw when the host is off the allowlist', () => {
		expect(() => throwIfDomainNotAllowed({ url: 'https://other.com/api' }, 'example.com')).toThrow(
			'Domain not allowed: This credential is restricted from accessing other.com. Only the following domains are allowed: example.com',
		);
	});

	test('should exclude query parameters from the message', () => {
		expect(() =>
			throwIfDomainNotAllowed(
				{ url: 'https://other.com/api', params: { api_key: 'query-param-value' } },
				'example.com',
			),
		).not.toThrow(/query-param-value/);
	});

	test('should exclude a query string already present on the url', () => {
		expect(() =>
			throwIfDomainNotAllowed({ url: 'https://other.com/api?api_key=inline-value' }, 'example.com'),
		).not.toThrow(/inline-value/);
	});

	test('should resolve the target against baseURL', () => {
		expect(() =>
			throwIfDomainNotAllowed({ baseURL: 'https://example.com', url: '/api' }, 'example.com'),
		).not.toThrow();

		expect(() =>
			throwIfDomainNotAllowed(
				{ baseURL: 'https://other.com', url: '/api', params: { api_key: 'base-url-value' } },
				'example.com',
			),
		).not.toThrow(/base-url-value/);
	});

	test('should accept a plain url string', () => {
		expect(() => throwIfDomainNotAllowed('https://example.com/api', 'example.com')).not.toThrow();
		expect(() => throwIfDomainNotAllowed('https://other.com/api', 'example.com')).toThrow(
			'Domain not allowed',
		);
	});
});

describe('getRedirectCredentialPolicy', () => {
	test.each([
		['https://example.com/a', 'https://example.com/b', false],
		['http://example.com/a', 'https://example.com/b', false],
	])(
		'allows all credentials and cookies on same-origin or https upgrade from %s to %s',
		(fromUrl, toUrl, sendCrossOrigin) => {
			expect(getRedirectCredentialPolicy(fromUrl, toUrl, sendCrossOrigin)).toEqual({
				allowCredentials: true,
				allowCookie: true,
				allowAnyCaseAuthorization: true,
			});
		},
	);

	test.each([
		['https://example.com/a', 'https://other.com/b'],
		['https://example.com/a', 'https://api.example.com/b'],
		[undefined, 'https://example.com/b'],
		['https://example.com/a', 'not-a-url'],
	])(
		'denies credentials when cross-origin credentials are disabled from %s to %s',
		(fromUrl, toUrl) => {
			expect(getRedirectCredentialPolicy(fromUrl, toUrl, false)).toEqual({
				allowCredentials: false,
			});
		},
	);

	test.each([
		['https://example.com/a', 'https://api.example.com/b', true],
		['http://example.com/a', 'https://api.example.com/b', true],
		['https://example.com/a', 'https://other.com/b', false],
		['https://example.com/a', 'http://api.example.com/b', false],
		[undefined, 'https://api.example.com/b', false],
		['https://example.com/a', 'not-a-url', false],
	])(
		'allows cross-origin credentials without cookies from %s to %s (anyCaseAuth=%s)',
		(fromUrl, toUrl, allowAnyCaseAuthorization) => {
			expect(getRedirectCredentialPolicy(fromUrl, toUrl, true)).toEqual({
				allowCredentials: true,
				allowCookie: false,
				allowAnyCaseAuthorization,
			});
		},
	);
});

describe('shouldRestoreCredentialHeaderOnRedirect', () => {
	const sameOriginPolicy = {
		allowCredentials: true as const,
		allowCookie: true,
		allowAnyCaseAuthorization: true,
	};
	const subdomainPolicy = {
		allowCredentials: true as const,
		allowCookie: false,
		allowAnyCaseAuthorization: true,
	};
	const crossOriginPolicy = {
		allowCredentials: true as const,
		allowCookie: false,
		allowAnyCaseAuthorization: false,
	};

	test.each([
		['Cookie', 'same-origin', sameOriginPolicy, undefined, true],
		[' cookie ', 'same-origin', sameOriginPolicy, undefined, true],
		['Cookie', 'subdomain', subdomainPolicy, undefined, false],
		['Cookie', 'cross-origin', crossOriginPolicy, undefined, false],
		['authorization', 'same-origin', sameOriginPolicy, undefined, true],
		['authorization', 'subdomain', subdomainPolicy, undefined, true],
		['Authorization', 'cross-origin', crossOriginPolicy, undefined, true],
		[' Authorization ', 'cross-origin', crossOriginPolicy, undefined, true],
		['authorization', 'cross-origin', crossOriginPolicy, undefined, false],
		['authorization', 'cross-origin', crossOriginPolicy, { hasExactCaseAuthorization: true }, true],
		[
			'authorization',
			'cross-origin',
			crossOriginPolicy,
			{ hasExactCaseAuthorization: false },
			false,
		],
		['Proxy-Authorization', 'same-origin', sameOriginPolicy, undefined, false],
		[
			'Proxy-Authorization',
			'same-origin',
			sameOriginPolicy,
			{ includeProxyAuthorization: true },
			true,
		],
		[
			' Proxy-Authorization ',
			'cross-origin',
			crossOriginPolicy,
			{ includeProxyAuthorization: true },
			true,
		],
		['X-Custom', 'same-origin', sameOriginPolicy, { includeProxyAuthorization: true }, false],
	])(
		'evaluates %j on %s (%j) with options %j -> %s',
		(headerName, _label, policy, options, expected) => {
			expect(shouldRestoreCredentialHeaderOnRedirect(headerName, policy, options)).toBe(expected);
		},
	);
});

describe('getBeforeRedirectFn', () => {
	const agentOptions = { rejectUnauthorized: true };
	const axiosConfig: AxiosRequestConfig = {
		url: 'https://example.com/api',
		headers: { Authorization: 'Bearer token' },
		auth: { username: 'user', password: 'pass' },
	};

	test('should copy authorization header on same-origin redirect', () => {
		const headerOnlyConfig: AxiosRequestConfig = {
			url: 'https://example.com/api',
			headers: { Authorization: 'Bearer token' },
		};
		const beforeRedirect = getBeforeRedirectFn(agentOptions, headerOnlyConfig, undefined, false);
		const redirectedRequest: Record<string, unknown> = {
			href: 'https://example.com/other',
			hostname: 'example.com',
			headers: {} as Record<string, string>,
			agents: {},
		};

		beforeRedirect(redirectedRequest, undefined, {
			headers: { Authorization: 'Bearer token' },
		});

		expect(redirectedRequest.headers).toEqual({ Authorization: 'Bearer token' });
		expect(redirectedRequest.auth).toBeUndefined();
	});

	test('should restore auth and cookie from sent headers without restoring config authorization when axiosConfig.auth is set', () => {
		const basicAuthConfig: AxiosRequestConfig = {
			...axiosConfig,
			headers: {
				authorization: 'Bearer token',
				Cookie: 'session=secret',
			},
		};
		const beforeRedirect = getBeforeRedirectFn(agentOptions, basicAuthConfig, undefined, false);
		const redirectedRequest: Record<string, unknown> = {
			href: 'https://example.com/other',
			hostname: 'example.com',
			headers: {} as Record<string, string>,
			agents: {},
		};

		beforeRedirect(redirectedRequest, undefined, {
			headers: { Cookie: 'session=secret' },
		});

		expect(redirectedRequest.headers).toEqual({ Cookie: 'session=secret' });
		expect(redirectedRequest.auth).toBe('user:pass');
	});

	test.each([
		[
			'https://user:pass@example.com/api',
			'https://example.com/other',
			'example.com',
			false,
			'user:pass',
			{ Cookie: 'session=secret' },
		],
		[
			'https://user:@example.com/api',
			'https://example.com/other',
			'example.com',
			false,
			'user:',
			{ Cookie: 'session=secret' },
		],
		[
			'https://:pass@example.com/api',
			'https://example.com/other',
			'example.com',
			false,
			':pass',
			{ Cookie: 'session=secret' },
		],
		[
			'http://my%40user:p%3Ass@example.com/api',
			'https://example.com/api',
			'example.com',
			false,
			'my@user:p:ss',
			{ Cookie: 'session=secret' },
		],
		[
			'https://user:pass@example.com/api',
			'https://api.example.com/api',
			'api.example.com',
			true,
			'user:pass',
			{},
		],
		[
			'https://user:pass@example.com/api',
			'https://other.com/api',
			'other.com',
			true,
			'user:pass',
			{},
		],
	])(
		'should restore decoded URL credentials as auth on allowed redirect from %s to %s',
		(url, targetHref, targetHostname, allowCrossOrigin, expectedAuth, expectedHeaders) => {
			const urlAuthConfig: AxiosRequestConfig = {
				url,
				headers: {
					Authorization: 'Bearer token',
					authorization: 'Bearer lower-token',
					Cookie: 'session=secret',
				},
			};
			const beforeRedirect = getBeforeRedirectFn(
				agentOptions,
				urlAuthConfig,
				undefined,
				allowCrossOrigin,
			);
			const redirectedRequest: Record<string, unknown> = {
				href: targetHref,
				hostname: targetHostname,
				headers: {} as Record<string, string>,
				agents: {},
			};

			beforeRedirect(redirectedRequest, undefined, {
				headers: { Cookie: 'session=secret' },
			});

			expect(redirectedRequest.headers).toEqual(expectedHeaders);
			expect(redirectedRequest.auth).toBe(expectedAuth);
		},
	);

	test('should not copy auth headers on cross-origin redirect when disabled', () => {
		const beforeRedirect = getBeforeRedirectFn(agentOptions, axiosConfig, undefined, false);
		const redirectedRequest: Record<string, unknown> = {
			href: 'https://other.com/api',
			hostname: 'other.com',
			headers: {} as Record<string, string>,
			agents: {},
		};

		beforeRedirect(redirectedRequest, undefined, {
			headers: { Authorization: 'Bearer token' },
		});

		expect((redirectedRequest.headers as Record<string, string>).Authorization).toBeUndefined();
		expect(redirectedRequest.auth).toBeUndefined();
	});

	test('should compare the redirect origin with the host the request was sent to', () => {
		const beforeRedirect = getBeforeRedirectFn(
			agentOptions,
			{ ...axiosConfig, url: '\\\\other.com/api', baseURL: 'https://example.com' },
			undefined,
			false,
		);
		const redirectedRequest: Record<string, unknown> = {
			href: 'https://other.com/api',
			hostname: 'other.com',
			headers: {} as Record<string, string>,
			agents: {},
		};

		beforeRedirect(redirectedRequest, undefined, {
			headers: { Authorization: 'Bearer token' },
		});

		expect((redirectedRequest.headers as Record<string, string>).Authorization).toBeUndefined();
		expect(redirectedRequest.auth).toBeUndefined();
	});

	test('should not copy auth headers when the original target cannot be resolved', () => {
		const beforeRedirect = getBeforeRedirectFn(
			agentOptions,
			{ ...axiosConfig, url: '/api', baseURL: 'http://[' },
			undefined,
			false,
		);
		const redirectedRequest: Record<string, unknown> = {
			href: 'https://example.com/api',
			hostname: 'example.com',
			headers: {} as Record<string, string>,
			agents: {},
		};

		beforeRedirect(redirectedRequest, undefined, {
			headers: { Authorization: 'Bearer token' },
		});

		expect((redirectedRequest.headers as Record<string, string>).Authorization).toBeUndefined();
	});

	test('should copy only exact-case Authorization on cross-origin redirect when enabled', () => {
		const crossOriginConfig: AxiosRequestConfig = {
			url: 'https://example.com/api',
			headers: {
				Authorization: 'Bearer token',
				Cookie: 'session=secret',
			},
		};
		const beforeRedirect = getBeforeRedirectFn(agentOptions, crossOriginConfig, undefined, true);
		const redirectedRequest: Record<string, unknown> = {
			href: 'https://other.com/api',
			hostname: 'other.com',
			headers: {} as Record<string, string>,
			agents: {},
		};

		beforeRedirect(redirectedRequest, undefined, {
			headers: {
				Authorization: 'Bearer token',
				Cookie: 'session=secret',
			},
		});

		expect(redirectedRequest.headers).toEqual({
			Authorization: 'Bearer token',
		});
		expect(redirectedRequest.auth).toBeUndefined();
	});

	test.each([
		[
			{ authorization: 'Bearer param', Authorization: 'Bearer cred' },
			{ authorization: 'Bearer cred' },
		],
		[
			{ authorization: 'Bearer param', ' Authorization ': 'Bearer cred' },
			{ authorization: 'Bearer cred' },
		],
		[{ Authorization: '', authorization: 'Bearer param' }, {}],
	])(
		'should check axiosConfig exact-case Authorization when restoring merged lowercase authorization on cross-origin redirect (%j)',
		(configHeaders, expectedHeaders) => {
			const crossOriginConfig: AxiosRequestConfig = {
				url: 'https://example.com/api',
				headers: configHeaders,
			};
			const beforeRedirect = getBeforeRedirectFn(agentOptions, crossOriginConfig, undefined, true);
			const redirectedRequest: Record<string, unknown> = {
				href: 'https://other.com/api',
				hostname: 'other.com',
				headers: {} as Record<string, string>,
				agents: {},
			};

			beforeRedirect(redirectedRequest, undefined, {
				headers: {
					authorization: 'Bearer cred',
					Cookie: 'session=secret',
				},
			});

			expect(redirectedRequest.headers).toEqual(expectedHeaders);
			expect(redirectedRequest.auth).toBeUndefined();
		},
	);

	test.each([
		['https://example.com/api', 'https://www.example.com/api', 'www.example.com'],
		['http://example.com/api', 'http://www.example.com/api', 'www.example.com'],
		['http://example.com/api', 'https://www.example.com/api', 'www.example.com'],
		['https://example.com:8443/api', 'https://www.example.com:8443/api', 'www.example.com'],
	])(
		'should copy lowercase authorization without cookie on subdomain redirect from %s to %s when enabled',
		(fromUrl, toUrl, toHostname) => {
			const subdomainConfig: AxiosRequestConfig = {
				url: fromUrl,
				headers: {
					authorization: 'Bearer token',
					Cookie: 'session=secret',
				},
			};
			const beforeRedirect = getBeforeRedirectFn(agentOptions, subdomainConfig, undefined, true);
			const redirectedRequest: Record<string, unknown> = {
				href: toUrl,
				hostname: toHostname,
				headers: {} as Record<string, string>,
				agents: {},
			};

			beforeRedirect(redirectedRequest, undefined, {
				headers: {
					authorization: 'Bearer token',
					Cookie: 'session=secret',
				},
			});

			expect(redirectedRequest.headers).toEqual({
				authorization: 'Bearer token',
			});
			expect(redirectedRequest.auth).toBeUndefined();
		},
	);

	test.each([
		['https://example.com/api', 'https://other.com/api', 'other.com'],
		['https://example.com/api', 'http://www.example.com/api', 'www.example.com'],
		['ftp://example.com/api', 'https://www.example.com/api', 'www.example.com'],
		['http://example.com/api', 'ftp://www.example.com/api', 'www.example.com'],
		['https://www.example.com/api', 'https://example.com/api', 'example.com'],
		['https://a.example.com/api', 'https://b.example.com/api', 'b.example.com'],
		['https://example.com/api', 'https://notexample.com/api', 'notexample.com'],
		['https://example.com/api', 'https://www.example.com:8443/api', 'www.example.com'],
		['https://example.com/api', 'https://.example.com/api', '.example.com'],
	])(
		'should not copy lowercase authorization on non-subdomain or downgraded redirect from %s to %s when enabled',
		(fromUrl, toUrl, toHostname) => {
			const crossOriginConfig: AxiosRequestConfig = {
				url: fromUrl,
				headers: {
					authorization: 'Bearer token',
					Cookie: 'session=secret',
				},
			};
			const beforeRedirect = getBeforeRedirectFn(agentOptions, crossOriginConfig, undefined, true);
			const redirectedRequest: Record<string, unknown> = {
				href: toUrl,
				hostname: toHostname,
				headers: {} as Record<string, string>,
				agents: {},
			};

			beforeRedirect(redirectedRequest, undefined, {
				headers: {
					authorization: 'Bearer token',
					Cookie: 'session=secret',
				},
			});

			expect(redirectedRequest.headers).toEqual({});
			expect(redirectedRequest.auth).toBeUndefined();
		},
	);

	test('should not copy lowercase authorization when original target cannot be resolved and cross-origin credentials are enabled', () => {
		const unresolvedConfig: AxiosRequestConfig = {
			url: '/api',
			baseURL: 'http://[',
			headers: {
				authorization: 'Bearer token',
				Cookie: 'session=secret',
			},
		};
		const beforeRedirect = getBeforeRedirectFn(agentOptions, unresolvedConfig, undefined, true);
		const redirectedRequest: Record<string, unknown> = {
			href: 'https://www.example.com/api',
			hostname: 'www.example.com',
			headers: {} as Record<string, string>,
			agents: {},
		};

		beforeRedirect(redirectedRequest, undefined, {
			headers: {
				authorization: 'Bearer token',
				Cookie: 'session=secret',
			},
		});

		expect(redirectedRequest.headers).toEqual({});
		expect(redirectedRequest.auth).toBeUndefined();
	});

	test('should copy auth without restoring Authorization or Cookie on cross-origin redirect when enabled', () => {
		const crossOriginConfig: AxiosRequestConfig = {
			...axiosConfig,
			headers: {
				Authorization: 'Bearer token',
				Cookie: 'session=secret',
			},
		};
		const beforeRedirect = getBeforeRedirectFn(agentOptions, crossOriginConfig, undefined, true);
		const redirectedRequest: Record<string, unknown> = {
			href: 'https://other.com/api',
			hostname: 'other.com',
			headers: {} as Record<string, string>,
			agents: {},
		};

		beforeRedirect(redirectedRequest, undefined, {
			headers: {
				Cookie: 'session=secret',
			},
		});

		expect(redirectedRequest.headers).toEqual({});
		expect(redirectedRequest.auth).toBe('user:pass');
	});

	test('should restore lowercase authorization and cookie headers on same-host http-to-https upgrade', () => {
		const upgradeConfig: AxiosRequestConfig = {
			url: 'http://example.com/api',
			headers: {
				authorization: 'Bearer secret',
				cookie: 'session=secret',
				'Proxy-Authorization': 'Basic proxy',
				'X-Custom': 'keep',
			},
		};
		const beforeRedirect = getBeforeRedirectFn(agentOptions, upgradeConfig, undefined, false);
		const redirectedRequest: Record<string, unknown> = {
			href: 'https://example.com/api',
			hostname: 'example.com',
			headers: {
				Authorization: 'stale',
				Cookie: 'stale',
				'X-Custom': 'keep',
			} as Record<string, string>,
			agents: {},
		};

		beforeRedirect(redirectedRequest, undefined, {
			headers: {
				authorization: 'Bearer secret',
				cookie: 'session=secret',
				'Proxy-Authorization': 'Basic proxy',
				'X-Custom': 'keep',
			},
		});

		expect(redirectedRequest.headers).toEqual({
			authorization: 'Bearer secret',
			cookie: 'session=secret',
			'X-Custom': 'keep',
		});
	});

	test('should trim whitespace from credential header names when restoring and removing', () => {
		const upgradeConfig: AxiosRequestConfig = {
			url: 'http://example.com/api',
			headers: {
				'authorization ': 'Bearer secret',
				' cookie ': 'session=secret',
			},
		};
		const beforeUpgrade = getBeforeRedirectFn(agentOptions, upgradeConfig, undefined, false);
		const upgradedRequest: Record<string, unknown> = {
			href: 'https://example.com/api',
			hostname: 'example.com',
			headers: {
				' Authorization ': 'stale',
				' Cookie ': 'stale',
			} as Record<string, string>,
			agents: {},
		};

		beforeUpgrade(upgradedRequest, undefined, {
			headers: {
				'authorization ': 'Bearer secret',
				' cookie ': 'session=secret',
			},
		});

		expect(upgradedRequest.headers).toEqual({
			authorization: 'Bearer secret',
			cookie: 'session=secret',
		});

		const crossOriginConfig: AxiosRequestConfig = {
			url: 'https://example.com/api',
		};
		const beforeCrossOrigin = getBeforeRedirectFn(agentOptions, crossOriginConfig, undefined, true);
		const crossOriginRequest: Record<string, unknown> = {
			href: 'https://other.com/api',
			hostname: 'other.com',
			headers: {} as Record<string, string>,
			agents: {},
		};

		beforeCrossOrigin(crossOriginRequest, undefined, {
			headers: {
				' Authorization ': 'Bearer exact',
				'authorization ': 'Bearer lower',
			},
		});

		expect(crossOriginRequest.headers).toEqual({
			Authorization: 'Bearer exact',
		});

		const beforeStripped = getBeforeRedirectFn(agentOptions, crossOriginConfig, undefined, false);
		const strippedRequest: Record<string, unknown> = {
			href: 'https://other.com/api',
			hostname: 'other.com',
			headers: {
				' authorization ': 'Bearer secret',
				' cookie ': 'session=secret',
				'X-Keep': 'keep',
			} as Record<string, string>,
			agents: {},
		};

		beforeStripped(strippedRequest, undefined, {
			headers: {
				' authorization ': 'Bearer secret',
				' cookie ': 'session=secret',
			},
		});

		expect(strippedRequest.headers).toEqual({
			'X-Keep': 'keep',
		});
	});

	test('should prefer sanitized credential headers from requestDetails over raw axiosConfig values and skip Basic auth when authorization was sent', () => {
		const rawConfig: AxiosRequestConfig = {
			url: 'http://example.com/api',
			auth: { username: 'user', password: 'pass' },
			headers: {
				Authorization: 'Bearer raw\n',
				Cookie: 'session=raw\n',
			},
		};
		const beforeRedirect = getBeforeRedirectFn(agentOptions, rawConfig, undefined, false);
		const redirectedRequest: Record<string, unknown> = {
			href: 'https://example.com/api',
			hostname: 'example.com',
			headers: {} as Record<string, string>,
			agents: {},
		};

		beforeRedirect(redirectedRequest, undefined, {
			headers: {
				authorization: 'Digest username="user",nonce="abc"',
				Cookie: 'session=sanitized',
				'X-Ignored': 'value',
			},
		});

		expect(redirectedRequest.headers).toEqual({
			authorization: 'Digest username="user",nonce="abc"',
			Cookie: 'session=sanitized',
		});
		expect(redirectedRequest.auth).toBeUndefined();
	});

	test('should ignore empty or undefined credential headers and still restore Basic auth', () => {
		const config: AxiosRequestConfig = {
			url: 'http://example.com/api',
			auth: { username: 'user', password: 'pass' },
		};
		const beforeRedirect = getBeforeRedirectFn(agentOptions, config, undefined, false);
		const redirectedRequest: Record<string, unknown> = {
			href: 'https://example.com/api',
			hostname: 'example.com',
			headers: {} as Record<string, unknown>,
			agents: {},
		};

		beforeRedirect(redirectedRequest, undefined, {
			headers: {
				authorization: '',
				Cookie: undefined,
			},
		});

		expect(redirectedRequest.headers).toEqual({});
		expect(redirectedRequest.auth).toBe('user:pass');
	});

	test('should not restore Basic auth when lowercase sent authorization is omitted on cross-origin redirect', () => {
		const config: AxiosRequestConfig = {
			url: 'https://example.com/api',
			auth: { username: 'user', password: 'pass' },
		};
		const beforeRedirect = getBeforeRedirectFn(agentOptions, config, undefined, true);
		const redirectedRequest: Record<string, unknown> = {
			href: 'https://other.com/api',
			hostname: 'other.com',
			headers: {} as Record<string, string>,
			agents: {},
		};

		beforeRedirect(redirectedRequest, undefined, {
			headers: {
				authorization: 'Digest username="user",nonce="abc"',
			},
		});

		expect(redirectedRequest.headers).toEqual({});
		expect(redirectedRequest.auth).toBeUndefined();
	});

	test('should snapshot first-hop requestDetails headers per redirect chain so a chain returning to the original origin restores them while a new request starts fresh', () => {
		const config: AxiosRequestConfig = {
			url: 'https://example.com/start',
			headers: {
				Authorization: 'Bearer raw\n',
				Cookie: 'session=raw\n',
			},
		};
		const beforeRedirect = getBeforeRedirectFn(agentOptions, config, undefined, false);
		const redirectedRequest: Record<string, unknown> = {
			href: 'https://other.com/mid',
			hostname: 'other.com',
			headers: {
				Authorization: 'Bearer sanitized',
				Cookie: 'session=sanitized',
			} as Record<string, string>,
			agents: {},
		};

		beforeRedirect(redirectedRequest, undefined, {
			headers: {
				Authorization: 'Bearer sanitized',
				Cookie: 'session=sanitized',
			},
		});
		expect(redirectedRequest.headers).toEqual({});

		redirectedRequest.href = 'https://example.com/final';
		redirectedRequest.hostname = 'example.com';

		beforeRedirect(redirectedRequest, undefined, {
			headers: {},
		});
		expect(redirectedRequest.headers).toEqual({
			Authorization: 'Bearer sanitized',
			Cookie: 'session=sanitized',
		});

		const nextRequest: Record<string, unknown> = {
			href: 'https://example.com/retry',
			hostname: 'example.com',
			headers: {} as Record<string, string>,
			agents: {},
		};

		beforeRedirect(nextRequest, undefined, {
			headers: {
				authorization: 'Digest username="user",nonce="fresh"',
			},
		});
		expect(nextRequest.headers).toEqual({
			authorization: 'Digest username="user",nonce="fresh"',
		});
	});

	test('should call ssrfBridge.validateRedirectSync when provided', () => {
		const ssrfBridge = {
			validateRedirectSync: vi.fn(),
			createSecureLookup: vi.fn().mockReturnValue(vi.fn()),
			validateIp: vi.fn(),
			validateUrl: vi.fn(),
			validateConnectionHost: vi.fn(),
		};

		const beforeRedirect = getBeforeRedirectFn(
			agentOptions,
			axiosConfig,
			undefined,
			false,
			undefined,
			ssrfBridge,
		);
		const redirectedRequest: Record<string, unknown> = {
			href: 'https://example.com/other',
			hostname: 'example.com',
			headers: {} as Record<string, string>,
			agents: {},
		};

		beforeRedirect(redirectedRequest);

		expect(ssrfBridge.validateRedirectSync).toHaveBeenCalledWith('https://example.com/other');
	});

	test('should resolve proxy URL from proxyConfig and pass it to buildNodeAgents', () => {
		vi.mocked(buildNodeAgents).mockClear();

		const beforeRedirect = getBeforeRedirectFn(
			agentOptions,
			axiosConfig,
			'http://proxy:8080',
			false,
		);
		const redirectedRequest: Record<string, unknown> = {
			href: 'https://example.com/other',
			hostname: 'example.com',
			headers: {} as Record<string, string>,
			agents: {},
		};

		beforeRedirect(redirectedRequest);

		expect(buildNodeAgents).toHaveBeenCalledWith(
			'http://proxy:8080',
			'disabled',
			expect.objectContaining({ servername: 'example.com' }),
		);
	});

	test('should set https agent for https redirects', () => {
		const beforeRedirect = getBeforeRedirectFn(agentOptions, axiosConfig, undefined, false);
		const redirectedRequest: Record<string, unknown> = {
			href: 'https://example.com/other',
			hostname: 'example.com',
			headers: {} as Record<string, string>,
			agents: {},
		};

		beforeRedirect(redirectedRequest);

		expect((redirectedRequest.agent as { type: string }).type).toBe('https');
	});

	test('should set http agent for http redirects', () => {
		const configWithHttp: AxiosRequestConfig = { url: 'http://example.com/api' };
		const beforeRedirect = getBeforeRedirectFn(agentOptions, configWithHttp, undefined, false);
		const redirectedRequest: Record<string, unknown> = {
			href: 'http://example.com/other',
			hostname: 'example.com',
			headers: {} as Record<string, string>,
			agents: {},
		};

		beforeRedirect(redirectedRequest);

		expect((redirectedRequest.agent as { type: string }).type).toBe('http');
	});
});

describe('extractUrlCredentials', () => {
	test.each([
		[undefined, undefined],
		['https://example.com/api', undefined],
		['not-a-url', undefined],
		['https://user:pass@example.com/api', { username: 'user', password: 'pass' }],
		['https://user@example.com/api', { username: 'user', password: '' }],
		['https://:pass@example.com/api', { username: '', password: 'pass' }],
		[
			'https://my%40email.com:p%3Ass@example.com/api',
			{ username: 'my@email.com', password: 'p:ss' },
		],
		['https://user%ZZ:pass%ZZ@example.com/api', { username: 'user%ZZ', password: 'pass%ZZ' }],
	])('extracts credentials from %s', (url, expected) => {
		expect(extractUrlCredentials(url)).toEqual(expected);
	});
});

describe('digestAuthAxiosConfig', () => {
	test('should build a Digest Authorization header', () => {
		const axiosConfig: AxiosRequestConfig = {
			method: 'GET',
			url: 'https://example.com/protected',
		};
		const response = {
			headers: {
				'www-authenticate':
					'Digest realm="test-realm", nonce="test-nonce", qop="auth", opaque="test-opaque"',
			},
		} as unknown as AxiosResponse;
		const auth = { username: 'user', password: 'pass' };

		const result = digestAuthAxiosConfig(axiosConfig, response, auth);

		expect(result.headers?.authorization).toMatch(
			/^Digest username="user",realm="test-realm",nonce="test-nonce"/,
		);
		expect(result.headers?.authorization).toContain('opaque="test-opaque"');
		expect(result.headers?.authorization).toContain('algorithm="MD5"');
	});

	test('should omit opaque when not present in challenge', () => {
		const axiosConfig: AxiosRequestConfig = {
			method: 'GET',
			url: 'https://example.com/protected',
		};
		const response = {
			headers: {
				'www-authenticate': 'Digest realm="test-realm", nonce="test-nonce", qop="auth"',
			},
		} as unknown as AxiosResponse;
		const auth = { username: 'user', password: 'pass' };

		const result = digestAuthAxiosConfig(axiosConfig, response, auth);

		expect(result.headers?.authorization).not.toContain('opaque=');
	});
});

describe('createFormDataObject', () => {
	/** Collects all buffered entries from a FormData instance into a flat list. */
	const getFormDataEntries = (formData: FormData) => {
		// Access the internal _streams array that form-data uses to buffer appended values.
		// Each append produces 3 consecutive entries: header string, value, and footer string.
		// @ts-expect-error accessing internal field
		const streams: unknown[] = formData._streams as unknown[];
		const entries: Array<{ key: string; value: string | Buffer }> = [];
		for (let i = 0; i < streams.length; i += 3) {
			const header = String(streams[i]);
			const nameMatch = header.match(/name="([^"]+)"/);
			if (nameMatch) {
				entries.push({ key: nameMatch[1], value: streams[i + 1] as string | Buffer });
			}
		}
		return entries;
	};

	test('should create FormData with simple key-value pairs', () => {
		const data = { key1: 'value1', key2: 'value2' };
		const formData = createFormDataObject(data);

		const entries = getFormDataEntries(formData);
		expect(entries).toEqual([
			{ key: 'key1', value: 'value1' },
			{ key: 'key2', value: 'value2' },
		]);
	});

	test('should handle array values', () => {
		const data = { files: ['file1.txt', 'file2.txt'] };
		const formData = createFormDataObject(data);

		const entries = getFormDataEntries(formData);
		expect(entries).toEqual([
			{ key: 'files', value: 'file1.txt' },
			{ key: 'files', value: 'file2.txt' },
		]);
	});

	test('should handle complex form data with options', () => {
		const data = {
			file: {
				value: Buffer.from('test content'),
				options: {
					filename: 'test.txt',
					contentType: 'text/plain',
				},
			},
		};

		const formData = createFormDataObject(data);

		const entries = getFormDataEntries(formData);
		expect(entries).toHaveLength(1);
		expect(entries[0].key).toBe('file');
		expect(Buffer.isBuffer(entries[0].value)).toBe(true);
		expect((entries[0].value as Buffer).toString()).toBe('test content');

		// Verify the options were passed through (filename appears in the header)
		// @ts-expect-error accessing internal field
		const streams: unknown[] = formData._streams as unknown[];
		const header = String(streams[0]);
		expect(header).toContain('filename="test.txt"');
		expect(header).toContain('Content-Type: text/plain');
	});
});

describe('destroyRequestBody', () => {
	it('should destroy the streams in form fields', () => {
		const file = new PassThrough();
		const listed = new PassThrough();

		destroyRequestBody({ file: { value: file, options: {} }, files: [listed], name: 'n8n' });

		expect(file.destroyed).toBe(true);
		expect(listed.destroyed).toBe(true);
	});

	it('should not read a Buffer body as form fields', () => {
		const stream = new PassThrough();
		const body = Object.assign(Buffer.alloc(4), { file: stream });

		destroyRequestBody(body);

		expect(stream.destroyed).toBe(false);
	});
});

describe('generateContentLengthHeader', () => {
	test('should set content-length header for FormData', async () => {
		const formData = new FormData();
		formData.append('key', 'value');

		const config: AxiosRequestConfig = { data: formData, headers: {} };
		await generateContentLengthHeader(config);

		expect(config.headers!['content-length']).toBeGreaterThan(0);
	});

	test('should skip non-FormData bodies', async () => {
		const config: AxiosRequestConfig = { data: { key: 'value' }, headers: {} };
		await generateContentLengthHeader(config);

		expect(config.headers!['content-length']).toBeUndefined();
	});
});

describe('tryParseUrl', () => {
	it('should return URL object for valid URL', () => {
		const result = tryParseUrl('https://example.com/path');
		expect(result).toBeInstanceOf(URL);
		expect(result?.href).toBe('https://example.com/path');
	});

	it('should return null for invalid URL', () => {
		expect(tryParseUrl('not-a-url')).toBeNull();
	});

	it('should return null for empty string', () => {
		expect(tryParseUrl('')).toBeNull();
	});
});

describe('getUrlFromProxyConfig', () => {
	it('should return valid string proxy as-is', () => {
		expect(getUrlFromProxyConfig('http://proxy.example.com:8080')).toBe(
			'http://proxy.example.com:8080',
		);
	});

	it('should return null for invalid string proxy', () => {
		expect(getUrlFromProxyConfig('not-a-url')).toBeNull();
	});

	it('should return null for empty string', () => {
		expect(getUrlFromProxyConfig('')).toBeNull();
	});

	it('should build URL from object proxy config', () => {
		expect(getUrlFromProxyConfig({ host: 'proxy.example.com', port: 8080 })).toBe(
			'http://proxy.example.com:8080/',
		);
	});

	it('should use specified protocol', () => {
		expect(
			getUrlFromProxyConfig({ protocol: 'https', host: 'proxy.example.com', port: 9443 }),
		).toBe('https://proxy.example.com:9443/');
	});

	it('should strip trailing colon from protocol', () => {
		expect(
			getUrlFromProxyConfig({ protocol: 'https:', host: 'proxy.example.com', port: 9443 }),
		).toBe('https://proxy.example.com:9443/');
	});

	it('should include auth credentials', () => {
		const result = getUrlFromProxyConfig({
			host: 'proxy.example.com',
			port: 8080,
			auth: { username: 'user', password: 'pass' },
		});
		expect(result).toBe('http://user:pass@proxy.example.com:8080/');
	});

	it('should return null when host is missing', () => {
		expect(getUrlFromProxyConfig({ host: '', port: 8080 })).toBeNull();
	});

	it('should return null for undefined proxy config', () => {
		expect(getUrlFromProxyConfig(undefined as unknown as string)).toBeNull();
	});
});

describe('validateProxySsrf', () => {
	const denyingBridge = (deniedHostname: string, error: Error) =>
		makeSsrfBridge({
			validateUrl: vi.fn(async (url: string | URL) => {
				const hostname = typeof url === 'string' ? new URL(url).hostname : url.hostname;
				return await Promise.resolve(
					hostname === deniedHostname
						? { ok: false as const, error }
						: { ok: true as const, result: undefined },
				);
			}),
		});

	it.each([
		['a proxy URL string', 'http://proxy.example.com:8080'],
		['a proxy config object', { host: 'proxy.example.com', port: 8080 }],
	])('throws when the policy denies the host of %s', async (_label, proxyConfig) => {
		const error = new Error('The proxy host is not permitted by policy');

		await expect(
			validateProxySsrf(proxyConfig, denyingBridge('proxy.example.com', error)),
		).rejects.toBe(error);
	});

	it('validates the URL composed from a proxy config object', async () => {
		const bridge = makeSsrfBridge();

		await validateProxySsrf(
			{
				protocol: 'https',
				host: 'proxy.example.com',
				port: 9443,
				auth: { username: 'user', password: 'pass' },
			},
			bridge,
		);

		expect(bridge.validateUrl).toHaveBeenCalledWith(
			expect.objectContaining({ href: 'https://user:pass@proxy.example.com:9443/' }),
		);
	});

	it.each([
		['no proxy is configured', undefined],
		['the proxy config has no host', { host: '', port: 8080 }],
		['the proxy scheme is not supported', 'socks5://proxy.example.com:1080'],
		['the proxy value is not a URL', 'not-a-url'],
	])('does not consult the policy when %s', async (_label, proxyConfig) => {
		const bridge = makeSsrfBridge();

		await validateProxySsrf(proxyConfig, bridge);

		expect(bridge.validateUrl).not.toHaveBeenCalled();
	});

	it('does not consult the policy when no bridge is provided', async () => {
		await expect(validateProxySsrf('http://proxy.example.com:8080')).resolves.toBeUndefined();
	});
});

describe('buildTargetUrl', () => {
	it('should return url as-is when no baseURL', () => {
		expect(buildTargetUrl('https://example.com/path')).toBe('https://example.com/path');
	});

	it('should resolve relative url against baseURL', () => {
		expect(buildTargetUrl('/path', 'https://example.com')).toBe('https://example.com/path');
	});

	it('should return undefined for falsy url without a baseURL', () => {
		expect(buildTargetUrl(undefined)).toBeUndefined();
		expect(buildTargetUrl('')).toBeUndefined();
	});

	it('should fall back to baseURL for a falsy url', () => {
		expect(buildTargetUrl(undefined, 'https://example.com/path')).toBe('https://example.com/path');
		expect(buildTargetUrl('', 'https://example.com/path')).toBe('https://example.com/path');
	});

	it('should return undefined for invalid URL combination', () => {
		expect(buildTargetUrl('/path', 'http://[')).toBeUndefined();
	});

	it.each([
		['/127.0.0.1:9777/x', 'http:///'],
		['\\\\example.com/x', 'http://127.0.0.1:9777'],
	])('should resolve url %j with baseURL %j to the host axios sends to', (url, baseURL) => {
		expect(new URL(buildTargetUrl(url, baseURL) ?? '').host).toBe('127.0.0.1:9777');
	});

	it('should strip a long run of trailing slashes from baseURL', () => {
		expect(buildTargetUrl('/path', `https://example.com${'/'.repeat(100_000)}`)).toBe(
			'https://example.com/path',
		);
	});

	it('should return undefined for a relative url without a baseURL', () => {
		expect(buildTargetUrl('/path')).toBeUndefined();
	});

	it('should return undefined for a protocol-relative url, which axios cannot send in Node', () => {
		expect(buildTargetUrl('//example.com/path')).toBeUndefined();
		expect(buildTargetUrl('//example.com/path', 'https://base.com')).toBeUndefined();
	});

	it('should prefer absolute url over baseURL', () => {
		expect(buildTargetUrl('https://other.com/path', 'https://example.com')).toBe(
			'https://other.com/path',
		);
	});
});

describe('buildTargetUrl matches the host axios sends to', () => {
	it.each([
		['/HOST/x', 'http:///'],
		['\\\\example.com/x', 'http://HOST'],
		['/x', 'http://HOST/'],
		['/x', 'http://HOST/base/'],
		['http://HOST/x', 'http://other.invalid'],
	])('for url %j and baseURL %j', async (rawUrl, rawBase) => {
		let receivedHost: string | undefined;
		const server = createServer((req, res) => {
			receivedHost = req.headers.host;
			res.end('ok');
		});
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		const address = server.address();
		const host = `127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
		const url = rawUrl.replace('HOST', host);
		const baseURL = rawBase.replace('HOST', host);

		try {
			await axios.get(url, { baseURL, proxy: false });
		} finally {
			server.close();
		}

		expect(receivedHost).toBe(host);
		expect(new URL(buildTargetUrl(url, baseURL) ?? '').host).toBe(host);
	});
});

describe('resolveLegacyRequestTarget', () => {
	it('should return the url', () => {
		expect(resolveLegacyRequestTarget({ url: 'https://example.com/path' })).toBe(
			'https://example.com/path',
		);
	});

	it('should return the uri when no url is set', () => {
		expect(resolveLegacyRequestTarget({ uri: 'https://example.com/path' })).toBe(
			'https://example.com/path',
		);
	});

	it('should prefer url over uri when both are set', () => {
		expect(
			resolveLegacyRequestTarget({
				uri: 'https://uri.example.com/path',
				url: 'https://url.example.com/path',
			}),
		).toBe('https://url.example.com/path');
	});

	it('should return undefined when neither url nor uri is set', () => {
		expect(resolveLegacyRequestTarget({})).toBeUndefined();
	});
});

describe('resolveLegacyRequestUrl', () => {
	it('should prefer url over uri when both are set', () => {
		expect(
			resolveLegacyRequestUrl({
				uri: 'https://uri.example.com/path',
				url: 'https://url.example.com/path',
			}),
		).toBe('https://url.example.com/path');
	});

	it('should resolve a relative target against the baseURL', () => {
		expect(resolveLegacyRequestUrl({ url: '/path', baseURL: 'https://example.com' })).toBe(
			'https://example.com/path',
		);
	});

	it('should resolve to the baseURL when no target is set', () => {
		expect(resolveLegacyRequestUrl({ baseURL: 'https://example.com/path' })).toBe(
			'https://example.com/path',
		);
	});
});

describe('setAxiosAgents', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('should set httpAgent and httpsAgent on config (env proxy by default)', () => {
		const config: AxiosRequestConfig = { url: 'https://example.com/api' };

		setAxiosAgents(config);

		expect(config.httpAgent).toEqual({ type: 'http' });
		expect(config.httpsAgent).toEqual({ type: 'https' });
		expect(buildNodeAgents).toHaveBeenCalledWith('env', 'disabled', undefined);
	});

	it('should not override existing agents', () => {
		const existingAgent = {};
		const config: AxiosRequestConfig = {
			url: 'https://example.com',
			httpAgent: existingAgent,
		};

		setAxiosAgents(config);

		expect(config.httpAgent).toBe(existingAgent);
		expect(buildNodeAgents).not.toHaveBeenCalled();
	});

	it('should not set agents when url is missing', () => {
		const config: AxiosRequestConfig = {};

		setAxiosAgents(config);

		expect(config.httpAgent).toBeUndefined();
		expect(config.httpsAgent).toBeUndefined();
	});

	it('should pass a custom proxy URL through to buildNodeAgents', () => {
		const config: AxiosRequestConfig = { url: 'https://example.com' };

		setAxiosAgents(config, undefined, 'http://proxy:8080');

		expect(buildNodeAgents).toHaveBeenCalledWith('http://proxy:8080', 'disabled', undefined);
	});

	it('should forward the ssrf option to buildNodeAgents when no proxy is configured', () => {
		const config: AxiosRequestConfig = { url: 'https://example.com' };
		const ssrf = makeSsrfBridge();

		setAxiosAgents(config, {}, undefined, ssrf);

		// SSRF lookup injection is buildNodeAgents' responsibility (env path
		// applies it to direct connections only).
		expect(buildNodeAgents).toHaveBeenCalledWith('env', ssrf, {});
	});

	it('should forward the ssrf option to buildNodeAgents when a proxy is configured', () => {
		const config: AxiosRequestConfig = { url: 'https://example.com' };
		const ssrf = makeSsrfBridge();

		setAxiosAgents(config, {}, 'http://proxy:8080', ssrf);

		// Behind a proxy, buildNodeAgents omits the lookup; the proxy validates
		// the final target.
		expect(buildNodeAgents).toHaveBeenCalledWith('http://proxy:8080', ssrf, {});
	});

	it('should fall back to env proxy and warn on an unsupported proxy URL', () => {
		const logger = mock<Logger>();
		Container.set(Logger, logger);
		const config: AxiosRequestConfig = { url: 'https://example.com' };

		setAxiosAgents(config, undefined, 'socks5://proxy:1080');

		expect(buildNodeAgents).toHaveBeenCalledWith('env', 'disabled', undefined);
		expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('socks5://proxy:1080'));
	});
});

describe('isRedirectStatus', () => {
	// Mirrors follow-redirects: any 3xx is in range (the `Location` check happens at the follow site).
	it.each([300, 301, 302, 303, 304, 305, 307, 308, 399])(
		'treats %i as in the 3xx range',
		(status) => {
			expect(isRedirectStatus(status)).toBe(true);
		},
	);

	it.each([200, 204, 299, 400, 500])('treats %i as not a redirect', (status) => {
		expect(isRedirectStatus(status)).toBe(false);
	});
});

describe('isSameHostHttpsUpgrade', () => {
	test.each([
		['http://example.com/a', 'https://example.com/b', true],
		['http://example.com:80/a', 'https://example.com:443/b', true],
		['https://example.com/a', 'https://example.com/b', false],
		['https://example.com/a', 'http://example.com/b', false],
		['http://example.com/a', 'https://sub.example.com/b', false],
		['http://example.com/a', 'https://example.com:8443/b', false],
		['http://example.com:8080/a', 'https://example.com/b', false],
		['not a url', 'https://example.com/b', false],
	])('returns the expected result for %s to %s', (fromUrl, toUrl, expected) => {
		expect(isSameHostHttpsUpgrade(fromUrl, toUrl)).toBe(expected);
	});
});

describe('getRedirectLocation', () => {
	it('returns the Location header when present', () => {
		const response = {
			headers: { location: 'https://example.com/next' },
		} as unknown as AxiosResponse;
		expect(getRedirectLocation(response)).toBe('https://example.com/next');
	});

	it('returns undefined when the Location header is absent', () => {
		const response = { headers: {} } as unknown as AxiosResponse;
		expect(getRedirectLocation(response)).toBeUndefined();
	});

	it('returns undefined when the Location header is not a string', () => {
		const response = { headers: { location: ['a', 'b'] } } as unknown as AxiosResponse;
		expect(getRedirectLocation(response)).toBeUndefined();
	});
});

describe('isProxyPotentiallyActive', () => {
	const isProxyVar = (key: string) => /proxy/i.test(key);
	const originalProxyEnv = Object.fromEntries(
		Object.entries(process.env).filter(([key]) => isProxyVar(key)),
	);

	const stripProxyEnv = () => {
		for (const key of Object.keys(process.env)) {
			if (isProxyVar(key)) delete process.env[key];
		}
	};

	beforeEach(stripProxyEnv);

	afterEach(() => {
		stripProxyEnv();
		Object.assign(process.env, originalProxyEnv);
	});

	it('is true for an explicit proxy object regardless of the environment', () => {
		expect(isProxyPotentiallyActive({ host: 'proxy', port: 8080 })).toBe(true);
	});

	it('is true for an explicit supported proxy URL', () => {
		expect(isProxyPotentiallyActive('http://proxy:8080')).toBe(true);
	});

	it('falls back to the environment for an unsupported proxy URL', () => {
		expect(isProxyPotentiallyActive('socks5://proxy:1080')).toBe(false);
		process.env.HTTPS_PROXY = 'http://env-proxy:3128';
		expect(isProxyPotentiallyActive('socks5://proxy:1080')).toBe(true);
	});

	it('is true when a proxy environment variable is set and no explicit proxy is given', () => {
		process.env.HTTP_PROXY = 'http://env-proxy:3128';
		expect(isProxyPotentiallyActive()).toBe(true);
	});

	it('ignores empty proxy environment variables', () => {
		process.env.HTTP_PROXY = '';
		expect(isProxyPotentiallyActive()).toBe(false);
	});

	it('falls through an empty variable to a later set one', () => {
		process.env.HTTP_PROXY = '';
		process.env.HTTPS_PROXY = 'http://env-proxy:3128';
		expect(isProxyPotentiallyActive()).toBe(true);
	});

	it('is false with neither an explicit proxy nor environment configuration', () => {
		expect(isProxyPotentiallyActive()).toBe(false);
	});
});

describe('buildAgentOptions', () => {
	it('sets servername from the request host', () => {
		const options = buildAgentOptions({ method: 'GET', url: 'https://api.example.com/v1' });
		expect(options.servername).toBe('api.example.com');
	});

	it('disables certificate validation when skipSslCertificateValidation is set', () => {
		const options = buildAgentOptions({
			method: 'GET',
			url: 'https://api.example.com',
			skipSslCertificateValidation: true,
		});
		expect(options.rejectUnauthorized).toBe(false);
	});

	it('passes through provided agentOptions', () => {
		const options = buildAgentOptions({
			method: 'GET',
			url: 'https://api.example.com',
			agentOptions: { keepAlive: true },
		});
		expect(options.keepAlive).toBe(true);
		expect(options.servername).toBe('api.example.com');
	});

	// SNI takes a hostname, never an IP literal (RFC 6066 §3).
	it.each([
		['IPv4', 'https://185.90.154.8/v1'],
		['IPv6', 'https://[2001:db8::1]/v1'],
	])('sets no servername when the host is an %s literal', (_label, url) => {
		const options = buildAgentOptions({ method: 'GET', url });

		expect(options.servername).toBeUndefined();
	});
});
