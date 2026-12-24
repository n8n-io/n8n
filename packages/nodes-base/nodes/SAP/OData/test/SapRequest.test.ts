import type { IDataObject, IExecuteFunctions, IHttpRequestOptions } from 'n8n-workflow';
import { sapODataApiRequest, sapODataApiRequestAllItems } from '../transport/SapRequest';

vi.mock('@n8n/utils/sleep', () => ({
	sleep: vi.fn().mockResolvedValue(undefined),
}));

// The request entry points load the credential once and pass it down to
// the CSRF token fetch and to every request, including all pages
const HOST = 'https://sap.example.test';
const ROOT = '/sap/opu/odata/sap/API_PRODUCT_SRV';

interface Reply {
	status: number;
	headers?: Record<string, string | string[]>;
	body?: IDataObject;
}

type Handler = (method: string, path: string, headers: Record<string, string>) => Reply;

function contextFor(handle: Handler) {
	const requests: string[] = [];
	const getCredentials = vi.fn().mockResolvedValue({
		host: HOST,
		authentication: 'basicAuth',
		username: 'test-user',
		password: 'test-password',
		sapClient: '100',
	});
	const httpRequestWithAuthentication = async (_type: string, options: IHttpRequestOptions) => {
		const target = new URL(options.url);
		const headers = Object.fromEntries(
			Object.entries(options.headers ?? {}).map(([name, value]) => [
				name.toLowerCase(),
				String(value),
			]),
		);
		const method = options.method ?? 'GET';
		requests.push(`${method} ${target.pathname}`);
		const reply = handle(method, `${target.pathname}${target.search}`, headers);
		if (reply.status >= 300) {
			const cause = Object.assign(new Error(`Request failed with status code ${reply.status}`), {
				response: { status: reply.status, headers: reply.headers ?? {}, data: reply.body },
			});
			throw Object.assign(new Error(`Request failed with status code ${reply.status}`), {
				httpCode: String(reply.status),
				cause,
			});
		}
		return options.returnFullResponse
			? { statusCode: reply.status, headers: reply.headers ?? {}, body: reply.body ?? {} }
			: reply.body;
	};
	const context = {
		getCredentials,
		getNode: () => ({
			id: 'credential-once',
			name: 'SAP OData',
			type: 'sapOData',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		}),
		getNodeParameter: (name: string, _index: number, fallback: unknown) =>
			name === 'servicePath'
				? ROOT
				: name === 'authentication'
					? 'sapODataApi'
					: name === 'advancedOptions'
						? { odataVersion: 'v2' }
						: fallback,
		helpers: { httpRequestWithAuthentication },
		logger: { warn: vi.fn(), debug: vi.fn() },
	} as unknown as IExecuteFunctions;
	return { context, getCredentials, requests };
}

const isTokenFetch = (headers: Record<string, string>) => headers['x-csrf-token'] === 'Fetch';

const tokenReply = (token: string): Reply => ({
	status: 200,
	headers: { 'x-csrf-token': token, 'set-cookie': ['SAP_SESSIONID=abc; path=/'] },
});

describe('sapODataApiRequest', () => {
	it('should load the credential once for a write', async () => {
		const { context, getCredentials, requests } = contextFor((_method, _path, headers) =>
			isTokenFetch(headers)
				? tokenReply('TOKEN-1')
				: { status: 201, body: { d: { Product: 'P1' } } },
		);

		await sapODataApiRequest.call(context, 'POST', '/A_Product', { Product: 'P1' });

		expect(requests).toEqual([`GET ${ROOT}/`, `POST ${ROOT}/A_Product`]);
		expect(getCredentials).toHaveBeenCalledTimes(1);
	});

	it('should load the credential once when the CSRF token is renewed', async () => {
		let writes = 0;
		let fetches = 0;
		const { context, getCredentials, requests } = contextFor((_method, _path, headers) => {
			if (isTokenFetch(headers)) return tokenReply(`TOKEN-${++fetches}`);
			// The first token is rejected, the renewed one is accepted
			return ++writes === 1
				? { status: 403, headers: { 'x-csrf-token': 'Required' } }
				: { status: 201, body: { d: { Product: 'P1' } } };
		});

		await sapODataApiRequest.call(context, 'POST', '/A_Product', { Product: 'P1' });

		expect(requests).toEqual([
			`GET ${ROOT}/`,
			`POST ${ROOT}/A_Product`,
			`GET ${ROOT}/`,
			`POST ${ROOT}/A_Product`,
		]);
		expect(getCredentials).toHaveBeenCalledTimes(1);
	});
});

describe('sapODataApiRequestAllItems', () => {
	it('should load the credential once for all pages of a read', async () => {
		const { context, getCredentials, requests } = contextFor((_method, path) =>
			path.includes('skiptoken')
				? { status: 200, body: { d: { results: [{ Product: 'P2' }] } } }
				: {
						status: 200,
						body: {
							d: {
								results: [{ Product: 'P1' }],
								__next: `${HOST}${ROOT}/A_Product?$skiptoken=1`,
							},
						},
					},
		);

		const items = await sapODataApiRequestAllItems.call(context, 'GET', '/A_Product');

		expect(items).toEqual([{ Product: 'P1' }, { Product: 'P2' }]);
		expect(requests).toHaveLength(2);
		expect(getCredentials).toHaveBeenCalledTimes(1);
	});
});
