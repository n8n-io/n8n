import type { AxiosRequestConfig, AxiosResponse } from 'axios';
import FormData from 'form-data';

import { createHttpProxyAgent, createHttpsProxyAgent } from '@/http-proxy';

import {
	buildTargetUrl,
	createFormDataObject,
	digestAuthAxiosConfig,
	generateContentLengthHeader,
	getBeforeRedirectFn,
	getHostFromRequestObject,
	getUrlFromProxyConfig,
	searchForHeader,
	setAxiosAgents,
	tryParseUrl,
} from '../axios-utils';

jest.mock('@/http-proxy', () => ({
	createHttpProxyAgent: jest.fn((_proxy, _url, opts) => ({ type: 'http', ...opts })),
	createHttpsProxyAgent: jest.fn((_proxy, _url, opts) => ({ type: 'https', ...opts })),
}));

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

describe('getBeforeRedirectFn', () => {
	const agentOptions = { rejectUnauthorized: true };
	const axiosConfig: AxiosRequestConfig = {
		url: 'https://example.com/api',
		headers: { Authorization: 'Bearer token', Cookie: 'session=abc' },
		auth: { username: 'user', password: 'pass' },
	};

	test('should copy auth headers and cookie on same-origin redirect', () => {
		const beforeRedirect = getBeforeRedirectFn(agentOptions, axiosConfig, undefined, false);
		const redirectedRequest: Record<string, unknown> = {
			href: 'https://example.com/other',
			hostname: 'example.com',
			headers: {} as Record<string, string>,
			agents: {},
		};

		beforeRedirect(redirectedRequest);

		expect((redirectedRequest.headers as Record<string, string>).Authorization).toBe(
			'Bearer token',
		);
		expect((redirectedRequest.headers as Record<string, string>).Cookie).toBe('session=abc');
		expect(redirectedRequest.auth).toBe('user:pass');
	});

	test('should not copy auth headers or cookie on cross-origin redirect when disabled', () => {
		const beforeRedirect = getBeforeRedirectFn(agentOptions, axiosConfig, undefined, false);
		const redirectedRequest: Record<string, unknown> = {
			href: 'https://other.com/api',
			hostname: 'other.com',
			headers: {} as Record<string, string>,
			agents: {},
		};

		beforeRedirect(redirectedRequest);

		expect((redirectedRequest.headers as Record<string, string>).Authorization).toBeUndefined();
		expect((redirectedRequest.headers as Record<string, string>).Cookie).toBeUndefined();
		expect(redirectedRequest.auth).toBeUndefined();
	});

	test('should copy auth headers but not cookie on cross-origin redirect when enabled', () => {
		const beforeRedirect = getBeforeRedirectFn(agentOptions, axiosConfig, undefined, true);
		const redirectedRequest: Record<string, unknown> = {
			href: 'https://other.com/api',
			hostname: 'other.com',
			headers: {} as Record<string, string>,
			agents: {},
		};

		beforeRedirect(redirectedRequest);

		expect((redirectedRequest.headers as Record<string, string>).Authorization).toBe(
			'Bearer token',
		);
		expect((redirectedRequest.headers as Record<string, string>).Cookie).toBeUndefined();
		expect(redirectedRequest.auth).toBe('user:pass');
	});

	test('should copy auth headers and cookie on same-host http to https redirect even when cross-origin credentials are disabled', () => {
		const httpConfig: AxiosRequestConfig = {
			url: 'http://api.example.com/resource',
			headers: { Authorization: 'Bearer token', Cookie: 'session=abc' },
			auth: { username: 'user', password: 'pass' },
		};
		const beforeRedirect = getBeforeRedirectFn(agentOptions, httpConfig, undefined, false);
		const redirectedRequest: Record<string, unknown> = {
			href: 'https://api.example.com/resource',
			hostname: 'api.example.com',
			headers: {} as Record<string, string>,
			agents: {},
		};

		beforeRedirect(redirectedRequest);

		expect((redirectedRequest.headers as Record<string, string>).Authorization).toBe(
			'Bearer token',
		);
		expect((redirectedRequest.headers as Record<string, string>).Cookie).toBe('session=abc');
		expect(redirectedRequest.auth).toBe('user:pass');
	});

	test('should copy lowercase authorization and cookie headers on same-host http to https upgrade with default ports', () => {
		const httpConfig: AxiosRequestConfig = {
			url: 'http://api.example.com:80/resource',
			headers: { authorization: 'Bearer lower-token', cookie: 'sid=xyz' },
		};
		const beforeRedirect = getBeforeRedirectFn(agentOptions, httpConfig, undefined, false);
		const redirectedRequest: Record<string, unknown> = {
			href: 'https://api.example.com:443/resource',
			hostname: 'api.example.com',
			headers: {} as Record<string, string>,
			agents: {},
		};

		beforeRedirect(redirectedRequest);

		expect((redirectedRequest.headers as Record<string, string>).authorization).toBe(
			'Bearer lower-token',
		);
		expect((redirectedRequest.headers as Record<string, string>).cookie).toBe('sid=xyz');
	});

	test('should not copy auth headers or cookie on https to http downgrade when cross-origin credentials are disabled', () => {
		const beforeRedirect = getBeforeRedirectFn(agentOptions, axiosConfig, undefined, false);
		const redirectedRequest: Record<string, unknown> = {
			href: 'http://example.com/api',
			hostname: 'example.com',
			headers: {} as Record<string, string>,
			agents: {},
		};

		beforeRedirect(redirectedRequest);

		expect((redirectedRequest.headers as Record<string, string>).Authorization).toBeUndefined();
		expect((redirectedRequest.headers as Record<string, string>).Cookie).toBeUndefined();
		expect(redirectedRequest.auth).toBeUndefined();
	});

	test('should not copy cookie on https to http downgrade even when cross-origin credentials are enabled', () => {
		const beforeRedirect = getBeforeRedirectFn(agentOptions, axiosConfig, undefined, true);
		const redirectedRequest: Record<string, unknown> = {
			href: 'http://example.com/api',
			hostname: 'example.com',
			headers: {} as Record<string, string>,
			agents: {},
		};

		beforeRedirect(redirectedRequest);

		expect((redirectedRequest.headers as Record<string, string>).Authorization).toBe(
			'Bearer token',
		);
		expect((redirectedRequest.headers as Record<string, string>).Cookie).toBeUndefined();
	});

	test('should not treat http to https redirect on a different port or subdomain as same-host upgrade', () => {
		const httpConfig: AxiosRequestConfig = {
			url: 'http://example.com/api',
			headers: { Authorization: 'Bearer token', Cookie: 'session=abc' },
			auth: { username: 'user', password: 'pass' },
		};
		const beforeRedirect = getBeforeRedirectFn(agentOptions, httpConfig, undefined, false);

		const differentPortRedirect: Record<string, unknown> = {
			href: 'https://example.com:8443/api',
			hostname: 'example.com',
			headers: {} as Record<string, string>,
			agents: {},
		};
		beforeRedirect(differentPortRedirect);
		expect((differentPortRedirect.headers as Record<string, string>).Authorization).toBeUndefined();
		expect((differentPortRedirect.headers as Record<string, string>).Cookie).toBeUndefined();
		expect(differentPortRedirect.auth).toBeUndefined();

		const subdomainRedirect: Record<string, unknown> = {
			href: 'https://api.example.com/api',
			hostname: 'api.example.com',
			headers: {} as Record<string, string>,
			agents: {},
		};
		beforeRedirect(subdomainRedirect);
		expect((subdomainRedirect.headers as Record<string, string>).Authorization).toBeUndefined();
		expect((subdomainRedirect.headers as Record<string, string>).Cookie).toBeUndefined();
		expect(subdomainRedirect.auth).toBeUndefined();
	});

	test('should not re-add auth or cookie on https to http downgrade after an http to https upgrade', () => {
		const httpConfig: AxiosRequestConfig = {
			url: 'http://api.example.com/start',
			headers: { Authorization: 'Bearer token', Cookie: 'session=abc' },
			auth: { username: 'user', password: 'pass' },
		};
		const beforeRedirect = getBeforeRedirectFn(agentOptions, httpConfig, undefined, false);
		const redirectedRequest: Record<string, unknown> = {
			href: 'https://api.example.com/secure',
			hostname: 'api.example.com',
			headers: {} as Record<string, string>,
			agents: {},
		};

		// Hop 1: http -> https (trusted upgrade)
		beforeRedirect(redirectedRequest, undefined, { url: 'http://api.example.com/start' });
		expect((redirectedRequest.headers as Record<string, string>).Authorization).toBe(
			'Bearer token',
		);
		expect((redirectedRequest.headers as Record<string, string>).Cookie).toBe('session=abc');
		expect(redirectedRequest.auth).toBe('user:pass');

		// Hop 2: https -> http (downgrade; axios strips headers and may restore auth for initial origin)
		redirectedRequest.href = 'http://api.example.com/downgrade';
		redirectedRequest.headers = {};
		redirectedRequest.auth = 'user:pass';
		beforeRedirect(redirectedRequest, undefined, { url: 'https://api.example.com/secure' });
		expect((redirectedRequest.headers as Record<string, string>).Authorization).toBeUndefined();
		expect((redirectedRequest.headers as Record<string, string>).Cookie).toBeUndefined();
		expect(redirectedRequest.auth).toBeUndefined();

		// Hop 3: http -> https after downgrade (chain is already untrusted)
		redirectedRequest.href = 'https://api.example.com/reupgrade';
		redirectedRequest.headers = {};
		beforeRedirect(redirectedRequest, undefined, { url: 'http://api.example.com/downgrade' });
		expect((redirectedRequest.headers as Record<string, string>).Authorization).toBeUndefined();
		expect((redirectedRequest.headers as Record<string, string>).Cookie).toBeUndefined();
		expect(redirectedRequest.auth).toBeUndefined();
	});

	test('should not re-add cookie on https to http downgrade after an http to https upgrade even when cross-origin credentials are enabled', () => {
		const httpConfig: AxiosRequestConfig = {
			url: 'http://api.example.com/start',
			headers: { Authorization: 'Bearer token', Cookie: 'session=abc' },
			auth: { username: 'user', password: 'pass' },
		};
		const beforeRedirect = getBeforeRedirectFn(agentOptions, httpConfig, undefined, true);
		const redirectedRequest: Record<string, unknown> = {
			href: 'https://api.example.com/secure',
			hostname: 'api.example.com',
			headers: {} as Record<string, string>,
			agents: {},
		};

		beforeRedirect(redirectedRequest, undefined, { url: 'http://api.example.com/start' });
		expect((redirectedRequest.headers as Record<string, string>).Cookie).toBe('session=abc');

		redirectedRequest.href = 'http://api.example.com/downgrade';
		redirectedRequest.headers = {};
		beforeRedirect(redirectedRequest, undefined, { url: 'https://api.example.com/secure' });
		expect((redirectedRequest.headers as Record<string, string>).Authorization).toBe(
			'Bearer token',
		);
		expect(redirectedRequest.auth).toBe('user:pass');
		expect((redirectedRequest.headers as Record<string, string>).Cookie).toBeUndefined();
	});

	test('should keep auth and cookie across http to https upgrade followed by same-origin https redirect', () => {
		const httpConfig: AxiosRequestConfig = {
			url: 'http://api.example.com/start',
			headers: { Authorization: 'Bearer token', Cookie: 'session=abc' },
			auth: { username: 'user', password: 'pass' },
		};
		const beforeRedirect = getBeforeRedirectFn(agentOptions, httpConfig, undefined, false);
		const redirectedRequest: Record<string, unknown> = {
			href: 'https://api.example.com/mid',
			hostname: 'api.example.com',
			headers: {} as Record<string, string>,
			agents: {},
		};

		beforeRedirect(redirectedRequest, undefined, { url: 'http://api.example.com/start' });
		expect((redirectedRequest.headers as Record<string, string>).Authorization).toBe(
			'Bearer token',
		);
		expect((redirectedRequest.headers as Record<string, string>).Cookie).toBe('session=abc');
		expect(redirectedRequest.auth).toBe('user:pass');

		redirectedRequest.href = 'https://api.example.com/final';
		redirectedRequest.headers = {};
		beforeRedirect(redirectedRequest, undefined, { url: 'https://api.example.com/mid' });
		expect((redirectedRequest.headers as Record<string, string>).Authorization).toBe(
			'Bearer token',
		);
		expect((redirectedRequest.headers as Record<string, string>).Cookie).toBe('session=abc');
		expect(redirectedRequest.auth).toBe('user:pass');
	});

	test('should not re-add auth or cookie on same-origin hop on a third-party host or bounce back to original origin', () => {
		const beforeRedirect = getBeforeRedirectFn(agentOptions, axiosConfig, undefined, false);

		// Cross-origin then same-origin on third-party host
		const thirdPartyChain: Record<string, unknown> = {
			href: 'https://other.com/step1',
			hostname: 'other.com',
			headers: {} as Record<string, string>,
			agents: {},
		};
		beforeRedirect(thirdPartyChain, undefined, { url: 'https://example.com/api' });
		thirdPartyChain.href = 'https://other.com/step2';
		thirdPartyChain.headers = {};
		beforeRedirect(thirdPartyChain, undefined, { url: 'https://other.com/step1' });
		expect((thirdPartyChain.headers as Record<string, string>).Authorization).toBeUndefined();
		expect((thirdPartyChain.headers as Record<string, string>).Cookie).toBeUndefined();
		expect(thirdPartyChain.auth).toBeUndefined();

		// Cross-origin then bounce back to original origin
		const bounceBackChain: Record<string, unknown> = {
			href: 'https://other.com/bounce',
			hostname: 'other.com',
			headers: {} as Record<string, string>,
			agents: {},
		};
		beforeRedirect(bounceBackChain, undefined, { url: 'https://example.com/api' });
		bounceBackChain.href = 'https://example.com/returned';
		bounceBackChain.hostname = 'example.com';
		bounceBackChain.headers = {};
		bounceBackChain.auth = 'user:pass';
		beforeRedirect(bounceBackChain, undefined, { url: 'https://other.com/bounce' });
		expect((bounceBackChain.headers as Record<string, string>).Authorization).toBeUndefined();
		expect((bounceBackChain.headers as Record<string, string>).Cookie).toBeUndefined();
		expect(bounceBackChain.auth).toBeUndefined();
	});

	test('should treat malformed requestDetails.url as untrusted', () => {
		const beforeRedirect = getBeforeRedirectFn(agentOptions, axiosConfig, undefined, false);
		const redirectedRequest: Record<string, unknown> = {
			href: 'https://example.com/other',
			hostname: 'example.com',
			headers: {
				Authorization: 'Bearer token',
				Cookie: 'session=abc',
				'X-Custom': 'keep',
			} as Record<string, string>,
			agents: {},
			auth: 'user:pass',
		};

		beforeRedirect(redirectedRequest, undefined, { url: 'not-a-valid-url' });

		expect((redirectedRequest.headers as Record<string, string>).Authorization).toBeUndefined();
		expect((redirectedRequest.headers as Record<string, string>).Cookie).toBeUndefined();
		expect((redirectedRequest.headers as Record<string, string>)['X-Custom']).toBe('keep');
		expect(redirectedRequest.auth).toBeUndefined();
	});

	test('should strip surviving authorization and cookie headers case-insensitively on subdomain redirect when cross-origin credentials are disabled', () => {
		const beforeRedirect = getBeforeRedirectFn(agentOptions, axiosConfig, undefined, false);
		const redirectedRequest: Record<string, unknown> = {
			href: 'https://sub.example.com/api',
			hostname: 'sub.example.com',
			headers: {
				AUTHORIZATION: 'Bearer token',
				authorization: 'Bearer lower-token',
				CoOkIe: 'session=abc',
				cookie: 'sid=xyz',
				'X-Trace-Id': '123',
			} as Record<string, string>,
			agents: {},
			auth: 'user:pass',
		};

		beforeRedirect(redirectedRequest, undefined, { url: 'https://example.com/api' });

		expect(redirectedRequest.headers).toEqual({ 'X-Trace-Id': '123' });
		expect(redirectedRequest.auth).toBeUndefined();
	});

	test('should strip surviving cookie headers case-insensitively on subdomain redirect even when cross-origin credentials are enabled', () => {
		const beforeRedirect = getBeforeRedirectFn(agentOptions, axiosConfig, undefined, true);
		const redirectedRequest: Record<string, unknown> = {
			href: 'https://sub.example.com/api',
			hostname: 'sub.example.com',
			headers: {
				Cookie: 'session=abc',
				cookie: 'sid=xyz',
				'X-Trace-Id': '123',
			} as Record<string, string>,
			agents: {},
		};

		beforeRedirect(redirectedRequest, undefined, { url: 'https://example.com/api' });

		expect(redirectedRequest.headers).toEqual({
			Authorization: 'Bearer token',
			'X-Trace-Id': '123',
		});
		expect(redirectedRequest.auth).toBe('user:pass');
	});

	test('should handle undefined headers on untrusted redirect without throwing', () => {
		const beforeRedirect = getBeforeRedirectFn(agentOptions, axiosConfig, undefined, false);
		const redirectedRequest: Record<string, unknown> = {
			href: 'https://other.com/api',
			hostname: 'other.com',
			agents: {},
			auth: 'user:pass',
		};

		expect(() =>
			beforeRedirect(redirectedRequest, undefined, { url: 'https://example.com/api' }),
		).not.toThrow();
		expect(redirectedRequest.auth).toBeUndefined();
	});

	test('should resolve proxy URL from proxyConfig and pass it to agent factories', () => {
		const { createHttpProxyAgent, createHttpsProxyAgent } = jest.requireMock('@/http-proxy');
		createHttpProxyAgent.mockClear();
		createHttpsProxyAgent.mockClear();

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

		expect(createHttpProxyAgent).toHaveBeenCalledWith(
			'http://proxy:8080',
			'https://example.com/other',
			expect.objectContaining({ servername: 'example.com' }),
		);
		expect(createHttpsProxyAgent).toHaveBeenCalledWith(
			'http://proxy:8080',
			'https://example.com/other',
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

describe('buildTargetUrl', () => {
	it('should return url as-is when no baseURL', () => {
		expect(buildTargetUrl('https://example.com/path')).toBe('https://example.com/path');
	});

	it('should resolve relative url against baseURL', () => {
		expect(buildTargetUrl('/path', 'https://example.com')).toBe('https://example.com/path');
	});

	it('should return undefined for falsy url', () => {
		expect(buildTargetUrl(undefined)).toBeUndefined();
		expect(buildTargetUrl('')).toBeUndefined();
	});

	it('should return undefined for invalid URL combination', () => {
		expect(buildTargetUrl('not valid', 'also not valid')).toBeUndefined();
	});

	it('should prefer absolute url over baseURL', () => {
		expect(buildTargetUrl('https://other.com/path', 'https://example.com')).toBe(
			'https://other.com/path',
		);
	});
});

describe('setAxiosAgents', () => {
	beforeEach(() => {
		jest.clearAllMocks();
	});

	it('should set httpAgent and httpsAgent on config', () => {
		const config: AxiosRequestConfig = { url: 'https://example.com/api' };

		setAxiosAgents(config);

		expect(config.httpAgent).toEqual({ type: 'http' });
		expect(config.httpsAgent).toEqual({ type: 'https' });
		expect(createHttpProxyAgent).toHaveBeenCalledWith(null, 'https://example.com/api', undefined);
		expect(createHttpsProxyAgent).toHaveBeenCalledWith(null, 'https://example.com/api', undefined);
	});

	it('should not override existing agents', () => {
		const existingAgent = {};
		const config: AxiosRequestConfig = {
			url: 'https://example.com',
			httpAgent: existingAgent,
		};

		setAxiosAgents(config);

		expect(config.httpAgent).toBe(existingAgent);
		expect(createHttpProxyAgent).not.toHaveBeenCalled();
	});

	it('should not set agents when url is missing', () => {
		const config: AxiosRequestConfig = {};

		setAxiosAgents(config);

		expect(config.httpAgent).toBeUndefined();
		expect(config.httpsAgent).toBeUndefined();
	});

	it('should pass proxy URL to agent factories', () => {
		const config: AxiosRequestConfig = { url: 'https://example.com' };

		setAxiosAgents(config, undefined, 'http://proxy:8080');

		expect(createHttpProxyAgent).toHaveBeenCalledWith(
			'http://proxy:8080',
			'https://example.com',
			undefined,
		);
	});

	it.each(['socketPath', 'path'])('should throw when agentOptions names a %s', (key) => {
		const config: AxiosRequestConfig = { url: 'https://example.com' };

		expect(() => setAxiosAgents(config, { [key]: '/var/run/docker.sock' } as never)).toThrow(
			`\`agentOptions.${key}\` is not supported`,
		);
		expect(createHttpProxyAgent).not.toHaveBeenCalled();
		expect(config.httpAgent).toBeUndefined();
	});

	it.each(['socketPath', 'path'])(
		'should throw on a %s even when agents are already set',
		(key) => {
			const config: AxiosRequestConfig = { url: 'https://example.com', httpAgent: {} };

			expect(() => setAxiosAgents(config, { [key]: '/var/run/docker.sock' } as never)).toThrow(
				`\`agentOptions.${key}\` is not supported`,
			);
		},
	);

	it.each(['socketPath', 'path'])('should accept an empty %s', (key) => {
		const config: AxiosRequestConfig = { url: 'https://example.com' };

		expect(() => setAxiosAgents(config, { [key]: '' } as never)).not.toThrow();
	});
});
