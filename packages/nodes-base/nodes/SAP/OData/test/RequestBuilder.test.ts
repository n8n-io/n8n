import type { INode } from 'n8n-workflow';
import { isDomainAllowed } from 'n8n-workflow';
import {
	buildCsrfTokenRequest,
	buildRequestOptions,
	resolveAndValidateNextLink,
} from '../transport/RequestBuilder';
import { getApiKeyHeader } from '../helpers/ApiKeyAuth';
import type { ISapOdataCredentials } from '../types';

const node: INode = {
	name: 'SAP OData',
	type: 'n8n-nodes-sap-odata.sapOData',
	id: 'node-1',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};

const HOST = 'https://sap.example.com';
const SERVICE_PATH = '/sap/opu/odata/SAP/TEST_SRV';

const credentials: ISapOdataCredentials = {
	host: HOST,
	authentication: 'basicAuth',
	username: 'user',
	password: 'pass',
};

describe('resolveAndValidateNextLink', () => {
	it('accepts absolute same-origin links and preserves them verbatim', () => {
		const uri = `${HOST}${SERVICE_PATH}/ProductSet?$skiptoken=ABC%27123`;
		expect(resolveAndValidateNextLink(uri, HOST, SERVICE_PATH, node)).toBe(uri);
	});

	it('rejects cross-origin absolute links', () => {
		expect(() =>
			resolveAndValidateNextLink('https://attacker.example.org/steal', HOST, SERVICE_PATH, node),
		).toThrow(/different origin/);
	});

	it('treats a different port as a different origin', () => {
		expect(() =>
			resolveAndValidateNextLink('https://sap.example.com:8443/x', HOST, SERVICE_PATH, node),
		).toThrow(/different origin/);
	});

	it('resolves relative V4 nextLinks against the service root', () => {
		const result = resolveAndValidateNextLink(
			'ProductSet?$skiptoken=123',
			HOST,
			SERVICE_PATH,
			node,
		);
		expect(result).toBe(`${HOST}${SERVICE_PATH}/ProductSet?$skiptoken=123`);
	});

	it('resolves root-relative nextLinks against the origin', () => {
		const result = resolveAndValidateNextLink(
			'/sap/opu/odata/SAP/TEST_SRV/ProductSet?$skiptoken=123',
			HOST,
			SERVICE_PATH,
			node,
		);
		expect(result).toBe(`${HOST}${SERVICE_PATH}/ProductSet?$skiptoken=123`);
	});

	it('rejects a link whose scheme is not HTTP(S)', () => {
		expect(() =>
			resolveAndValidateNextLink('ftp://sap.example.com/x', HOST, SERVICE_PATH, node),
		).toThrow(/different origin/);
	});
});

describe('next links behind a host path prefix', () => {
	const GW = 'https://proxy.example.com/gw';
	const SERVICE = '/odata/v4/zmock';
	const resolve = (uri: string, host = GW, servicePath = SERVICE) =>
		resolveAndValidateNextLink(uri, host, servicePath, node);

	it.each([
		[GW, SERVICE],
		[`${GW}/`, SERVICE],
		[GW, `${SERVICE}/`],
		[GW, 'odata/v4/zmock'],
		[`${GW}/`, `${SERVICE}/`],
	])(
		'resolves a relative link against the service root with the prefix (%s + %s)',
		(host, servicePath) => {
			expect(resolve('BigSet?$filter=ID%20le%20100&$skiptoken=20', host, servicePath)).toBe(
				'https://proxy.example.com/gw/odata/v4/zmock/BigSet?$filter=ID%20le%20100&$skiptoken=20',
			);
		},
	);

	it('keeps the prefix for the service root and for ./ links, and lets ../ leave the service', () => {
		expect(resolve('BigSet?$skiptoken=2', GW, '')).toBe(
			'https://proxy.example.com/gw/BigSet?$skiptoken=2',
		);
		expect(resolve('./BigSet?$skiptoken=2')).toBe(
			'https://proxy.example.com/gw/odata/v4/zmock/BigSet?$skiptoken=2',
		);
		expect(resolve('../other/Set?$skiptoken=2')).toBe(
			'https://proxy.example.com/gw/odata/v4/other/Set?$skiptoken=2',
		);
	});

	it('requests root-relative and absolute same-origin links as given, even outside the prefix', () => {
		expect(resolve('/odata/v4/zmock/BigSet?$skiptoken=20')).toBe(
			'https://proxy.example.com/odata/v4/zmock/BigSet?$skiptoken=20',
		);
		expect(resolve('/other-prefix/odata/v4/zmock/BigSet?$skiptoken=20')).toBe(
			'https://proxy.example.com/other-prefix/odata/v4/zmock/BigSet?$skiptoken=20',
		);
		const absolute = 'https://proxy.example.com/elsewhere/BigSet?$skiptoken=ABC%27';
		expect(resolve(absolute)).toBe(absolute);
	});

	it('still rejects links to another origin', () => {
		expect(() => resolve('https://evil.example.org/gw/odata/v4/zmock/BigSet')).toThrow(
			/different origin/,
		);
		expect(() => resolve('//evil.example.org/gw/BigSet')).toThrow(/different origin/);
		expect(() => resolve('http://proxy.example.com/gw/BigSet')).toThrow(/different origin/);
		expect(() => resolve('https://proxy.example.com:8443/gw/BigSet')).toThrow(/different origin/);
	});

	it('leaves private and local targets to the instance SSRF policy', () => {
		expect(resolve('BigSet?$skiptoken=2', 'https://10.0.0.5/gw', SERVICE)).toBe(
			'https://10.0.0.5/gw/odata/v4/zmock/BigSet?$skiptoken=2',
		);
		expect(resolve('BigSet?$skiptoken=2', 'https://127.0.0.1/gw', SERVICE)).toBe(
			'https://127.0.0.1/gw/odata/v4/zmock/BigSet?$skiptoken=2',
		);
	});
});

describe('buildRequestOptions with uri (pagination)', () => {
	it('does not append the original query string to nextLink URLs', () => {
		const uri = `${HOST}${SERVICE_PATH}/ProductSet?$skip=100&$filter=Status eq 'A'`;
		const options = buildRequestOptions({
			method: 'GET',
			resource: '',
			host: HOST,
			servicePath: SERVICE_PATH,
			qs: { $filter: "Status eq 'A'", $top: 100 },
			uri,
			credentials,
			node,
		});

		expect(options.url).toBe(uri);
		expect((options.url.match(/\$filter/g) ?? []).length).toBe(1);
	});

	it('still appends the query string for regular resource requests', () => {
		const options = buildRequestOptions({
			method: 'GET',
			resource: 'ProductSet',
			host: HOST,
			servicePath: SERVICE_PATH,
			qs: { $top: 10 },
			credentials,
			node,
		});

		expect(options.url).toContain('ProductSet?$top=10');
	});

	it('rejects cross-origin uri values', () => {
		expect(() =>
			buildRequestOptions({
				method: 'GET',
				resource: '',
				host: HOST,
				servicePath: SERVICE_PATH,
				uri: 'https://evil.example.org/ProductSet?$skip=100',
				credentials,
				node,
			}),
		).toThrow(/different origin/);
	});
});

describe('API key authentication', () => {
	const apiKeyCredentials: ISapOdataCredentials = {
		host: HOST,
		authentication: 'apiKey',
		apiKey: 'secret-key-123',
	};

	function buildWith(credentialOverrides: Partial<ISapOdataCredentials> = {}, options = {}) {
		return buildRequestOptions({
			method: 'GET',
			resource: 'ProductSet',
			host: HOST,
			servicePath: SERVICE_PATH,
			credentials: { ...apiKeyCredentials, ...credentialOverrides },
			options,
			node,
		});
	}

	// The key is injected by SapODataApi.authenticate, not by the request
	// builder — see the credential test suite for the injection itself
	it('leaves the key header to the credential', () => {
		const headers = buildWith().headers as Record<string, string>;
		expect(headers.APIKey).toBeUndefined();
	});

	it('does not set options.auth for API key credentials', () => {
		expect(buildWith().auth).toBeUndefined();
	});

	it('does not add auth to the CSRF token request', () => {
		const request = buildCsrfTokenRequest(HOST, SERVICE_PATH, apiKeyCredentials, node);
		expect((request.headers as Record<string, string>).APIKey).toBeUndefined();
		expect(request.auth).toBeUndefined();
		expect((request.headers as Record<string, string>)['X-CSRF-Token']).toBe('Fetch');
	});

	it('blocks a custom header that would claim the key header name', () => {
		const headers = buildWith({
			customHeaders: JSON.stringify({ APIKey: 'attacker-value' }),
		}).headers as Record<string, string>;
		expect(headers.APIKey).toBeUndefined();
	});

	it('blocks a per-request option header that would claim the key header name', () => {
		const headers = buildWith({}, { headers: { APIKey: 'override' } }).headers as Record<
			string,
			string
		>;
		expect(headers.APIKey).toBeUndefined();
	});

	it('protects a custom header name under its configured casing', () => {
		const headers = buildWith({ headerName: 'X-API-Key' }, { headers: { 'x-api-key': 'override' } })
			.headers as Record<string, string>;
		expect(headers['x-api-key']).toBeUndefined();
		expect(headers['X-API-Key']).toBeUndefined();
	});

	it('getApiKeyHeader returns null unless API key auth is configured and filled', () => {
		expect(getApiKeyHeader(credentials)).toBeNull();
		expect(getApiKeyHeader({ ...apiKeyCredentials, apiKey: '' })).toBeNull();
		expect(getApiKeyHeader(apiKeyCredentials)).toEqual({ name: 'APIKey', value: 'secret-key-123' });
	});

	it('getApiKeyHeader honours a configured header name and falls back on an invalid one', () => {
		expect(getApiKeyHeader({ ...apiKeyCredentials, headerName: 'X-API-Key' })).toEqual({
			name: 'X-API-Key',
			value: 'secret-key-123',
		});
		expect(getApiKeyHeader({ ...apiKeyCredentials, headerName: 'bad header!' })).toEqual({
			name: 'APIKey',
			value: 'secret-key-123',
		});
	});
});

describe('encoded entity keys in the request URL', () => {
	it('keeps percent-encoded key characters intact and appends the query correctly', () => {
		const options = buildRequestOptions({
			method: 'GET',
			resource: "/Customers('ZZ%3F%26%23%25%2FN')",
			host: HOST,
			servicePath: SERVICE_PATH,
			qs: { $select: 'ID' },
			credentials,
			node,
		});

		expect(options.url).toBe(`${HOST}${SERVICE_PATH}/Customers('ZZ%3F%26%23%25%2FN')?$select=ID`);
	});
});

describe('redirect suppression', () => {
	it('disables redirect following on data requests', () => {
		const options = buildRequestOptions({
			method: 'GET',
			resource: 'ProductSet',
			host: HOST,
			servicePath: SERVICE_PATH,
			credentials,
			node,
		});

		expect(options.disableFollowRedirect).toBe(true);
	});

	it('disables redirect following on the CSRF token fetch', () => {
		const options = buildCsrfTokenRequest(HOST, SERVICE_PATH, credentials, node);

		expect(options.disableFollowRedirect).toBe(true);
	});
});

describe('CSRF token fetch URL', () => {
	it.each([
		[HOST, SERVICE_PATH, `${HOST}${SERVICE_PATH}/`],
		[HOST, `${SERVICE_PATH}/`, `${HOST}${SERVICE_PATH}/`],
		[`${HOST}/gateway/`, SERVICE_PATH, `${HOST}/gateway${SERVICE_PATH}/`],
	])('uses the service root with trailing slash (%s + %s)', (host, servicePath, expected) => {
		const options = buildCsrfTokenRequest(host, servicePath, { ...credentials, host }, node);

		expect(options.url).toBe(expected);
	});
});

describe('custom headers on the CSRF token request', () => {
	it('carries the credential headers to the token fetch, for OAuth2 credentials as well', () => {
		const oauthCredentials = {
			host: HOST,
			customHeaders: JSON.stringify({ 'X-Tenant': 'T1', cookie: 'sid=evil' }),
		} as unknown as Parameters<typeof buildCsrfTokenRequest>[2];
		const request = buildCsrfTokenRequest(HOST, SERVICE_PATH, oauthCredentials, node);
		const headers = request.headers as Record<string, string>;
		expect(headers['x-tenant']).toBe('T1');
		expect(headers['X-CSRF-Token']).toBe('Fetch');
		expect(Object.keys(headers).some((name) => name.toLowerCase() === 'cookie')).toBe(false);
	});
});

describe('sap-client as query parameter', () => {
	const withClient: ISapOdataCredentials = { ...credentials, sapClient: '100' };
	const count = (url: string) => (url.match(/[?&]sap-client=/g) ?? []).length;

	it('adds it once when the credential sets a client', () => {
		const options = buildRequestOptions({
			method: 'GET',
			resource: 'ProductSet',
			host: HOST,
			servicePath: SERVICE_PATH,
			qs: { $top: 10 },
			credentials: withClient,
			node,
		});
		expect(count(options.url)).toBe(1);
		expect(options.url).toContain('sap-client=100');
		expect(options.headers).not.toHaveProperty('sap-client');
	});

	it('leaves it out without a client in the credential', () => {
		const options = buildRequestOptions({
			method: 'GET',
			resource: 'ProductSet',
			host: HOST,
			servicePath: SERVICE_PATH,
			credentials,
			node,
		});
		expect(count(options.url)).toBe(0);
	});

	it('does not add it again to a next link that already carries it', () => {
		const uri = `${HOST}${SERVICE_PATH}/ProductSet?$skiptoken=10&sap-client=100`;
		const options = buildRequestOptions({
			method: 'GET',
			resource: '',
			host: HOST,
			servicePath: SERVICE_PATH,
			uri,
			credentials: withClient,
			node,
		});
		expect(options.url).toBe(uri);
	});

	it('does not add it again when the query already names it', () => {
		const options = buildRequestOptions({
			method: 'GET',
			resource: 'ProductSet',
			host: HOST,
			servicePath: SERVICE_PATH,
			qs: { 'sap-client': '200' },
			credentials: withClient,
			node,
		});
		expect(count(options.url)).toBe(1);
		expect(options.url).toContain('sap-client=200');
	});
});

describe('language', () => {
	const headersOf = (customHeaders?: string) => {
		const options = buildRequestOptions({
			method: 'GET',
			resource: 'ProductSet',
			host: HOST,
			servicePath: SERVICE_PATH,
			credentials: { ...credentials, sapLanguage: 'DE', customHeaders },
			node,
		});
		return Object.fromEntries(
			Object.entries(options.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
		);
	};

	it('sends sap-language for Gateway and Accept-Language for CAP, API Management and the Hub', () => {
		const headers = headersOf();
		expect(headers['sap-language']).toBe('DE');
		expect(headers['accept-language']).toBe('de');
	});

	it('lets a custom Accept-Language header win', () => {
		expect(headersOf(JSON.stringify({ 'Accept-Language': 'fr-CH' }))['accept-language']).toBe(
			'fr-CH',
		);
	});

	it('sends neither header without a language', () => {
		const options = buildRequestOptions({
			method: 'GET',
			resource: 'ProductSet',
			host: HOST,
			servicePath: SERVICE_PATH,
			credentials: { ...credentials, sapLanguage: '' },
			node,
		});
		const names = Object.keys(options.headers ?? {}).map((k) => k.toLowerCase());
		expect(names).not.toContain('sap-language');
		expect(names).not.toContain('accept-language');
	});
});

describe('custom headers never carry ICF logon fields', () => {
	it.each(['sap-client', 'sap-language', 'sap-user', 'sap-password', 'sap-alias', 'SAP-User'])(
		'drops %s from the custom headers',
		(name) => {
			const options = buildRequestOptions({
				method: 'GET',
				resource: 'ProductSet',
				host: HOST,
				servicePath: SERVICE_PATH,
				credentials: {
					...credentials,
					customHeaders: JSON.stringify({ [name]: 'x', Prefer: 'odata.maxpagesize=5' }),
				},
				node,
			});
			const headers = Object.fromEntries(
				Object.entries(options.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
			);
			expect(headers[name.toLowerCase()]).toBeUndefined();
			expect(headers.prefer).toBe('odata.maxpagesize=5');
		},
	);
});

// The credential's Allowed HTTP Request Domains, applied as n8n's declarative
// nodes apply them to their own endpoint: n8n checks each request against
// allowedDomains before it sends the credential
describe('allowed HTTP request domains of the credential', () => {
	const restricted = (
		mode: string,
		domains?: string,
		host = HOST,
	): ISapOdataCredentials & Record<string, unknown> => ({
		...credentials,
		host,
		allowedHttpRequestDomains: mode,
		...(domains === undefined ? {} : { allowedDomains: domains }),
	});

	const build = (creds: ISapOdataCredentials) =>
		buildRequestOptions({
			method: 'GET',
			resource: 'ProductSet',
			host: creds.host,
			servicePath: SERVICE_PATH,
			credentials: creds,
			node,
		});

	it.each([
		['no setting', credentials],
		['All', restricted('all')],
		['None', restricted('none')],
	])('leaves the requests unrestricted with %s', (_, creds) => {
		expect(build(creds).allowedDomains).toBeUndefined();
		expect(buildCsrfTokenRequest(HOST, SERVICE_PATH, creds, node).allowedDomains).toBeUndefined();
	});

	it('allows the listed domains plus the credential host with Specific Domains', () => {
		const options = build(restricted('domains', 'allowed.example.com'));

		expect(options.allowedDomains).toBe('sap.example.com, allowed.example.com');
		expect(isDomainAllowed({ url: options.url, allowedDomains: options.allowedDomains! })).toBe(
			true,
		);
		expect(
			isDomainAllowed({
				url: 'https://attacker.example.org/steal',
				allowedDomains: options.allowedDomains!,
			}),
		).toBe(false);
	});

	it('keeps the list as it is when it already covers the credential host', () => {
		expect(build(restricted('domains', '*.example.com')).allowedDomains).toBe('*.example.com');
	});

	it('allows only the credential host with Specific Domains and an empty list', () => {
		expect(build(restricted('domains', '')).allowedDomains).toBe('sap.example.com');
	});

	it('applies the same list to the CSRF token fetch and to next links', () => {
		const creds = restricted('domains', 'allowed.example.com');
		const expected = 'sap.example.com, allowed.example.com';

		expect(buildCsrfTokenRequest(HOST, SERVICE_PATH, creds, node).allowedDomains).toBe(expected);
		expect(
			buildRequestOptions({
				method: 'GET',
				resource: 'ProductSet',
				host: HOST,
				servicePath: SERVICE_PATH,
				uri: `${HOST}${SERVICE_PATH}/ProductSet?$skiptoken=10`,
				credentials: creds,
				node,
			}).allowedDomains,
		).toBe(expected);
	});
});

// Behind a Web Dispatcher or API Management that routes by host, a routing or
// method override header could send the credential to another backend
describe('custom headers never carry routing or method override headers', () => {
	it.each([
		'Host',
		'Forwarded',
		'X-Forwarded-Host',
		'X-Forwarded-For',
		'X-Forwarded-Proto',
		'Proxy-Authorization',
		'X-HTTP-Method',
		'X-HTTP-Method-Override',
	])('drops %s from the custom headers', (name) => {
		const options = buildRequestOptions({
			method: 'GET',
			resource: 'ProductSet',
			host: HOST,
			servicePath: SERVICE_PATH,
			credentials: {
				...credentials,
				customHeaders: JSON.stringify({
					[name]: 'other-tenant.internal',
					Prefer: 'odata.maxpagesize=5',
				}),
			},
			node,
		});
		const headers = Object.fromEntries(
			Object.entries(options.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
		);
		expect(headers[name.toLowerCase()]).toBeUndefined();
		expect(headers.prefer).toBe('odata.maxpagesize=5');
	});
});
