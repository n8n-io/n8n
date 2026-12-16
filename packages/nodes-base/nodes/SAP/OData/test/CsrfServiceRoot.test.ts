import type { IDataObject, IExecuteFunctions, IHttpRequestOptions } from 'n8n-workflow';
import { sapODataApiRequest } from '../transport/SapRequest';
import { rejection } from './rejection';

vi.mock('@n8n/utils/sleep', () => ({
	sleep: vi.fn().mockResolvedValue(undefined),
}));

// SAP Gateway answers the service root without a trailing slash with a 307 to
// the same path with slash. The token must be fetched from the canonical root.
const V2_ROOT = '/sap/opu/odata/sap/API_BUSINESS_PARTNER';
const V4_ROOT = '/sap/opu/odata4/sap/api_product/srvd_a2x/sap/product/0001';
const GATEWAY = 'https://cal.example.test';
const FOREIGN = 'https://foreign.example.test';

interface Recorded {
	method: string;
	path: string;
	query: string;
	headers: Record<string, string>;
}
interface Reply {
	status: number;
	headers?: Record<string, string | string[]>;
	body?: IDataObject;
}

function gateway(origin: string, redirectRootTo?: string) {
	const requests: Recorded[] = [];
	let issued = 0;
	const handle = (
		method: string,
		path: string,
		headers: Record<string, string>,
		query = '',
	): Reply => {
		requests.push({ method, path, query, headers });
		const root = [V2_ROOT, V4_ROOT].find((prefix) => path.startsWith(prefix))!;
		if (path === root) return { status: 307, headers: { location: `${origin}${root}/${query}` } };
		if (path === `${root}/` && redirectRootTo)
			return { status: 307, headers: { location: `${redirectRootTo}${root}/` } };
		if (path === `${root}/` && headers['x-csrf-token'] === 'Fetch') {
			issued++;
			return {
				status: 200,
				headers: {
					'x-csrf-token': `TOKEN-${issued}`,
					'set-cookie': [`SAP_SESSIONID_CAL_100=session-${issued}; path=/; HttpOnly`],
				},
				body: {},
			};
		}
		if (method === 'POST') {
			const valid =
				issued > 0 &&
				headers['x-csrf-token'] === `TOKEN-${issued}` &&
				String(headers.cookie).includes(`SAP_SESSIONID_CAL_100=session-${issued}`);
			return valid
				? { status: 201, body: { ID: '1' } }
				: {
						status: 403,
						headers: { 'x-csrf-token': 'Required' },
						body: { error: { code: '/IWBEP/CM_V4H_RUN/043', message: 'CSRF token is missing' } },
					};
		}
		return { status: 404 };
	};
	const reset = () => {
		requests.length = 0;
		issued = 0;
	};
	return { origin, requests, handle, reset };
}

type Gateway = ReturnType<typeof gateway>;

// Mirrors n8n's request helper for the options the node uses: redirects are
// followed unless disabled, non-2xx rejects, full response on request.
function httpRequestVia(...gateways: Gateway[]) {
	const send = (options: IHttpRequestOptions, url: string): unknown => {
		const target = new URL(url);
		const headers = Object.fromEntries(
			Object.entries(options.headers ?? {}).map(([name, value]) => [
				name.toLowerCase(),
				String(value),
			]),
		);
		const reply = gateways
			.find(({ origin }) => origin === target.origin)!
			.handle(options.method ?? 'GET', target.pathname, headers, target.search);
		const location = reply.headers?.location;
		if (
			reply.status >= 300 &&
			reply.status < 400 &&
			!options.disableFollowRedirect &&
			typeof location === 'string'
		) {
			return send(options, location);
		}
		if (reply.status >= 300) {
			throw Object.assign(new Error(`Request failed with status code ${reply.status}`), {
				httpCode: String(reply.status),
				response: { status: reply.status, headers: reply.headers ?? {}, data: reply.body },
			});
		}
		return options.returnFullResponse
			? { statusCode: reply.status, headers: reply.headers ?? {}, body: reply.body }
			: reply.body;
	};
	return async (options: IHttpRequestOptions) => send(options, options.url);
}

function contextFor(servicePath: string, version: string, ...gateways: Gateway[]) {
	const data: Record<string, any> = {};
	const warn = vi.fn();
	const httpRequest = httpRequestVia(...gateways);
	const context = {
		getCredentials: vi.fn().mockResolvedValue({
			host: GATEWAY,
			authentication: 'basicAuth',
			username: 'test-user',
			password: 'test-password',
			sapClient: '100',
		}),
		getNode: () => ({
			id: 'csrf-root',
			name: 'SAP OData',
			type: 'sapOData',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		}),
		getNodeParameter: (name: string, _index: number, fallback: unknown) =>
			name === 'advancedOptions'
				? { odataVersion: version, sapLanguage: 'EN' }
				: name === 'servicePath'
					? servicePath
					: name === 'authentication'
						? 'sapODataApi'
						: fallback,
		getWorkflowStaticData: (scope: string) => (data[scope] ??= {}),
		helpers: {
			httpRequestWithAuthentication: async (_type: string, options: IHttpRequestOptions) =>
				await httpRequest(options),
		},
		logger: { warn, debug: vi.fn() },
	} as unknown as IExecuteFunctions;
	return { context, warn };
}

describe('CSRF token fetch at the canonical service root', () => {
	const sap = gateway(GATEWAY);
	beforeEach(() => sap.reset());

	it.each([
		['v2', V2_ROOT, '/A_BusinessPartner'],
		['v4', V4_ROOT, '/Product'],
	])(
		'fetches the token from the root with slash and writes with token, session and client (%s)',
		async (version, root, resource) => {
			const { context, warn } = contextFor(root, version, sap);

			await expect(
				sapODataApiRequest.call(context, 'POST', resource, { Name: 'Test' }),
			).resolves.toEqual({ ID: '1' });

			expect(warn).not.toHaveBeenCalled();
			expect(sap.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
				`GET ${root}/`,
				`POST ${root}${resource}`,
			]);
			const [fetch, write] = sap.requests;
			// The SAP client is a query parameter on the token fetch and on the write
			expect(fetch.query).toBe('?sap-client=100');
			expect(write.query).toBe('?sap-client=100');
			expect(fetch.headers).toMatchObject({
				'x-csrf-token': 'Fetch',
				'sap-language': 'EN',
			});
			expect(fetch.headers).not.toHaveProperty('sap-client');
			expect(write.headers).toMatchObject({
				'x-csrf-token': 'TOKEN-1',
				'sap-language': 'EN',
			});
			expect(write.headers.cookie).toContain('SAP_SESSIONID_CAL_100=session-1');
			for (const request of sap.requests) {
				expect(request.headers).not.toHaveProperty('dataserviceversion');
				expect(request.headers).not.toHaveProperty('maxdataserviceversion');
			}
		},
	);

	it('keeps a service path that already ends with a slash', async () => {
		const { context } = contextFor(`${V2_ROOT}/`, 'v2', sap);

		await sapODataApiRequest.call(context, 'POST', '/A_BusinessPartner', { Name: 'Test' });

		expect(sap.requests[0].path).toBe(`${V2_ROOT}/`);
	});
});

describe('failed CSRF token fetch', () => {
	it('does not follow a redirect to another origin and names the failed fetch in the 403', async () => {
		const foreign = gateway(FOREIGN);
		const sap = gateway(GATEWAY, FOREIGN);
		const { context, warn } = contextFor(V4_ROOT, 'v4', sap, foreign);

		const error = await rejection(
			sapODataApiRequest.call(context, 'POST', '/Product', { Name: 'Test' }),
		);

		expect(foreign.requests).toHaveLength(0);
		expect(error).toMatchObject({ httpStatusCode: 403 });
		expect(error.message).toContain('CSRF token');
		expect(error.message).not.toContain('Missing SAP Authorizations');
		expect(error.description).toContain('Request failed with status code 307');
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('status code 307'));
		// Initial fetch and write, then the single renewal fetch on the explicit
		// CSRF rejection; without a token the write is not replayed
		expect(sap.requests.map((r) => r.method)).toEqual(['GET', 'POST', 'GET']);
	});

	it('keeps the authorization message when the token fetch succeeded', async () => {
		const sap = gateway(GATEWAY);
		const { context } = contextFor(V2_ROOT, 'v2', sap);
		const original = sap.handle;
		sap.handle = (method, path, headers, query = '') =>
			method === 'POST'
				? (sap.requests.push({ method, path, query, headers }),
					{
						status: 403,
						body: { error: { code: '/IWFND/CM_MGW/005', message: 'No authorization' } },
					})
				: original(method, path, headers, query);

		const error = await rejection(
			sapODataApiRequest.call(context, 'POST', '/A_BusinessPartner', { Name: 'Test' }),
		);

		expect(error).toMatchObject({ httpStatusCode: 403 });
		expect(error.message).not.toContain('CSRF token fetch failed');
		expect(sap.requests.map((r) => r.method)).toEqual(['GET', 'POST']);
	});

	// Without a logon the write cannot succeed: each request would only add a
	// failed logon, and SAP locks the user after login/fails_to_user_lock
	it.each([
		['Basic Auth or API key', 'sapODataApi'],
		['OAuth2', 'sapODataOAuth2Api'],
	])('does not send the write when the token fetch answers 401 (%s)', async (_, authentication) => {
		const sap = gateway(GATEWAY);
		sap.handle = (method, path, headers, query = '') => {
			sap.requests.push({ method, path, query, headers });
			return { status: 401 };
		};
		const { context } = contextFor(V2_ROOT, 'v2', sap);
		const withAuthentication = {
			...context,
			getNodeParameter: (name: string, index: number, fallback: unknown) =>
				name === 'authentication'
					? authentication
					: context.getNodeParameter(name, index, fallback),
		} as unknown as IExecuteFunctions;

		const error = await rejection(
			sapODataApiRequest.call(withAuthentication, 'POST', '/A_BusinessPartner', { Name: 'Test' }),
		);

		expect(error).toMatchObject({ httpStatusCode: 401 });
		expect(error.message).toContain('Authentication failed');
		expect(sap.requests.map((r) => r.method)).toEqual(['GET']);
	});

	it('does not replay the write when the renewal of the token answers 401', async () => {
		const sap = gateway(GATEWAY);
		const original = sap.handle;
		let fetches = 0;
		sap.handle = (method, path, headers, query = '') => {
			if (method === 'GET' && ++fetches > 1) {
				sap.requests.push({ method, path, query, headers });
				return { status: 401 };
			}
			if (method === 'POST') {
				sap.requests.push({ method, path, query, headers });
				return { status: 403, headers: { 'x-csrf-token': 'Required' } };
			}
			return original(method, path, headers, query);
		};
		const { context } = contextFor(V2_ROOT, 'v2', sap);

		const error = await rejection(
			sapODataApiRequest.call(context, 'POST', '/A_BusinessPartner', { Name: 'Test' }),
		);

		expect(error).toMatchObject({ httpStatusCode: 401 });
		expect(error.message).toContain('Authentication failed');
		expect(sap.requests.map((r) => r.method)).toEqual(['GET', 'POST', 'GET']);
	});

	it.each([403, 500])('still sends the write when the token fetch answers %i', async (status) => {
		const sap = gateway(GATEWAY);
		sap.handle = (method, path, headers, query = '') => {
			sap.requests.push({ method, path, query, headers });
			return method === 'GET' ? { status } : { status: 201, body: { ID: '1' } };
		};
		const { context, warn } = contextFor(V2_ROOT, 'v2', sap);

		await expect(
			sapODataApiRequest.call(context, 'POST', '/A_BusinessPartner', { Name: 'Test' }),
		).resolves.toEqual({ ID: '1' });

		expect(sap.requests.map((r) => r.method)).toEqual(['GET', 'POST']);
		expect(warn).toHaveBeenCalledWith(expect.stringContaining(`status code ${status}`));
	});
});
