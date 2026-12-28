import type { IExecuteFunctions, IHttpRequestOptions, INodeExecutionData } from 'n8n-workflow';
import { SapOData } from '../SapOData.node';
import { sapODataProperties } from '../resources';
import { MetadataSchemaCache } from '../helpers/MetadataSchema';
import { SapGatewaySessionManager } from '../helpers/SapGatewaySession';
import { resolveServicePath } from '../helpers/ServicePathResolver';

vi.mock('@n8n/utils/sleep', () => ({
	sleep: vi.fn().mockResolvedValue(undefined),
}));

// Two services on one host: A is OData V2 (SAP Gateway), B is OData V4 (CAP).
// Items may address either; version, CSRF session, metadata and paging must
// follow the item's service path.
const HOST = 'https://sap.example.test';
const A = '/sap/opu/odata/sap/ZA_SRV';
const B = '/odata/v4/zb';
const V2_METADATA =
	'<edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx"><edmx:DataServices><Schema Namespace="ZA" xmlns="http://schemas.microsoft.com/ado/2008/09/edm"><EntityType Name="Customer"><Property Name="ID" Type="Edm.String"/></EntityType><EntityContainer Name="C"><EntitySet Name="Customers" EntityType="ZA.Customer"/></EntityContainer></Schema></edmx:DataServices></edmx:Edmx>';
const V4_METADATA =
	'<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx"><edmx:DataServices><Schema Namespace="ZB" xmlns="http://docs.oasis-open.org/odata/ns/edm"><EntityType Name="Customer"><Property Name="ID" Type="Edm.String"/></EntityType><EntityContainer Name="C"><EntitySet Name="Customers" EntityType="ZB.Customer"/></EntityContainer></Schema></edmx:DataServices></edmx:Edmx>';

interface Recorded {
	method: string;
	path: string;
	query: string;
	headers: Record<string, string>;
}
interface Reply {
	status: number;
	headers?: Record<string, string | string[]>;
	body?: unknown;
}

function gateway() {
	const requests: Recorded[] = [];
	const handle = (
		method: string,
		path: string,
		query: string,
		headers: Record<string, string>,
	): Reply => {
		requests.push({ method, path, query, headers });
		const service = path.startsWith(A)
			? { root: A, token: 'TOK-A', cookie: 'SAP_SESSIONID_A=sa', v4: false }
			: path.startsWith(B)
				? { root: B, token: 'TOK-B', cookie: 'SAP_SESSIONID_B=sb', v4: true }
				: null;
		if (!service) return { status: 404 };
		const rest = path.slice(service.root.length);
		if (rest === '/$metadata')
			return {
				status: 200,
				headers: { 'content-type': 'application/xml' },
				body: service.v4 ? V4_METADATA : V2_METADATA,
			};
		if (rest === '/' && headers['x-csrf-token'] === 'Fetch') {
			return {
				status: 200,
				headers: {
					'x-csrf-token': service.token,
					'set-cookie': [`${service.cookie}; path=/; HttpOnly`],
				},
				body: {},
			};
		}
		const wrap = (entity: unknown) => (service.v4 ? entity : { d: entity });
		if (method === 'GET' && /^\/Customers\('(\w+)'\)$/.test(rest)) {
			return { status: 200, body: wrap({ ID: rest.match(/'(\w+)'/)![1] }) };
		}
		if (method === 'GET' && rest === '/Customers' && service.v4) {
			return query.includes('skiptoken=2')
				? { status: 200, body: { value: [{ ID: 'B2' }] } }
				: {
						status: 200,
						body: { value: [{ ID: 'B1' }], '@odata.nextLink': 'Customers?$skiptoken=2' },
					};
		}
		if (method === 'POST' && rest === '/Customers') {
			const ok =
				headers['x-csrf-token'] === service.token &&
				String(headers.cookie).includes(service.cookie);
			return ok
				? { status: 201, body: wrap({ ID: `NEW-${service.root === A ? 'A' : 'B'}` }) }
				: {
						status: 403,
						headers: { 'x-csrf-token': 'Required' },
						body: { error: { code: 'CSRF', message: 'CSRF token validation failed' } },
					};
		}
		return { status: 404 };
	};
	return { requests, handle };
}

type Gateway = ReturnType<typeof gateway>;

function httpRequestVia(sap: Gateway) {
	return async (options: IHttpRequestOptions): Promise<unknown> => {
		const target = new URL(options.url);
		const headers = Object.fromEntries(
			Object.entries(options.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]),
		);
		const reply = sap.handle(options.method ?? 'GET', target.pathname, target.search, headers);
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
}

function context(
	sap: Gateway,
	items: Array<Record<string, unknown>>,
	common: Record<string, unknown> = {},
): IExecuteFunctions {
	const data: Record<string, any> = {};
	const base: Record<string, unknown> = {
		resource: 'entity',
		operation: 'get',
		entitySet: 'Customers',
		options: {},
		returnAll: false,
		limit: 5,
		data: '{"ID":"X"}',
		advancedOptions: { convertDataTypes: false },
		authentication: 'sapODataApi',
		...common,
	};
	return {
		getInputData: () => items.map(() => ({ json: {} })),
		getCredentials: vi.fn().mockResolvedValue({
			host: HOST,
			authentication: 'basicAuth',
			username: 'u',
			password: 'p',
			version: 'auto',
		}),
		getNode: () => ({
			id: 'per-item',
			name: 'SAP OData',
			type: 'sapOData',
			typeVersion: 1,
			position: [0, 0],
			parameters: base,
		}),
		getNodeParameter: (name: string, index: number, fallback: unknown) => {
			if (name in items[index]) return items[index][name];
			if (name in base) return base[name];
			return sapODataProperties.find((p) => p.name === name)?.default ?? fallback;
		},
		getWorkflowStaticData: (scope: string) => (data[scope] ??= {}),
		continueOnFail: () => false,
		helpers: {
			httpRequestWithAuthentication: async (_type: string, options: IHttpRequestOptions) =>
				await httpRequestVia(sap)(options),
		},
		logger: { warn: vi.fn(), debug: vi.fn() },
	} as unknown as IExecuteFunctions;
}

const paths = (sap: Gateway, filter: (r: Recorded) => boolean = () => true) =>
	sap.requests.filter(filter).map((r) => `${r.method} ${r.path}${r.query}`);

beforeEach(() => {
	MetadataSchemaCache.clear();
});

describe('service path per item', () => {
	it('reads A, B and A again with the version and path of each item', async () => {
		const sap = gateway();
		const [items] = await new SapOData().execute.call(
			context(sap, [
				{ servicePath: `${A}/`, entityKey: "'A1'" },
				{ servicePath: `${B}/`, entityKey: "'B1'" },
				{ servicePath: `${A}/`, entityKey: "'A2'" },
			]),
		);

		expect(items.map((i: INodeExecutionData) => i.json.ID)).toEqual(['A1', 'B1', 'A2']);
		expect(paths(sap, (r) => r.path.endsWith('/$metadata'))).toEqual([
			`GET ${A}/$metadata`,
			`GET ${B}/$metadata`,
		]);
		expect(paths(sap, (r) => r.path.includes('Customers'))).toEqual([
			`GET ${A}/Customers('A1')`,
			`GET ${B}/Customers('B1')`,
			`GET ${A}/Customers('A2')`,
		]);
	});

	it('fetches and sends the CSRF token and cookies of each service', async () => {
		const sap = gateway();
		const [items] = await new SapOData().execute.call(
			context(sap, [{ servicePath: `${A}/` }, { servicePath: `${B}/` }, { servicePath: `${A}/` }], {
				operation: 'create',
			}),
		);

		expect(items.map((i: INodeExecutionData) => i.json.ID)).toEqual(['NEW-A', 'NEW-B', 'NEW-A']);
		const posts = sap.requests.filter((r) => r.method === 'POST');
		expect(posts.map((r) => [r.path, r.headers['x-csrf-token'], r.headers.cookie])).toEqual([
			[`${A}/Customers`, 'TOK-A', expect.stringContaining('SAP_SESSIONID_A=sa')],
			[`${B}/Customers`, 'TOK-B', expect.stringContaining('SAP_SESSIONID_B=sb')],
			[`${A}/Customers`, 'TOK-A', expect.stringContaining('SAP_SESSIONID_A=sa')],
		]);
		expect(paths(sap, (r) => r.headers['x-csrf-token'] === 'Fetch')).toEqual([
			`GET ${A}/`,
			`GET ${B}/`,
		]);
	});

	it('resolves relative next links against the item service, not item 0', async () => {
		const sap = gateway();
		const [items] = await new SapOData().execute.call(
			context(sap, [
				{ servicePath: `${A}/`, entityKey: "'A1'", operation: 'get' },
				{ servicePath: `${B}/`, operation: 'getAll', returnAll: true },
			]),
		);

		expect(
			items.map((i: INodeExecutionData) => [i.json.ID, (i.pairedItem as { item: number }).item]),
		).toEqual([
			['A1', 0],
			['B1', 1],
			['B2', 1],
		]);
		expect(paths(sap, (r) => r.query.includes('skiptoken'))).toEqual([
			`GET ${B}/Customers?$skiptoken=2`,
		]);
	});
});

describe('service path edge cases', () => {
	const node = {
		getNodeParameter: () => `${A}/`,
		getNode: () => ({}),
	} as unknown as IExecuteFunctions;

	it('honours an explicit path, including the service root', () => {
		expect(resolveServicePath(node, '/')).toBe('');
		expect(resolveServicePath(node, '')).toBe('');
		expect(resolveServicePath(node, `${B}/`)).toBe(B);
		expect(resolveServicePath(node)).toBe(A);
	});

	it('keeps sessions of differently cased service paths apart', async () => {
		const data: Record<string, any> = {};
		const ctx = {
			getCredentials: vi
				.fn()
				.mockResolvedValue({ host: HOST, username: 'u', authentication: 'basicAuth' }),
			getNodeParameter: () => 'sapODataApi',
			getWorkflowStaticData: (scope: string) => (data[scope] ??= {}),
		} as unknown as IExecuteFunctions;
		SapGatewaySessionManager.updateCookies(ctx, HOST, '/sap/opu/odata/sap/ZA_SRV', [
			'SAP_SESSIONID=upper; path=/',
		]);
		expect(
			SapGatewaySessionManager.getCookieHeader(ctx, HOST, '/sap/opu/odata/sap/ZA_SRV'),
		).toContain('upper');
		expect(
			SapGatewaySessionManager.getCookieHeader(ctx, HOST, '/sap/opu/odata/sap/za_srv'),
		).toBeNull();
	});
});
