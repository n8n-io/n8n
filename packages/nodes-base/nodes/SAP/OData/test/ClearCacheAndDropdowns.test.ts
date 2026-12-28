import type {
	IExecuteFunctions,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
	INodeExecutionData,
} from 'n8n-workflow';
import { SapOData } from '../SapOData.node';
import { sapODataListSearch } from '../methods/listSearch';
import { sapODataProperties } from '../resources';
import { MetadataSchemaCache } from '../helpers/MetadataSchema';
import { SapGatewaySessionManager } from '../helpers/SapGatewaySession';

vi.mock('@n8n/utils/sleep', () => ({
	sleep: vi.fn().mockResolvedValue(undefined),
}));

// One SAP host with two V2 services. The gateway keeps a current CSRF token
// per service; an SAP-side session reset rotates it, after which the token
// the node cached is rejected. Every $metadata fetch is counted so the
// dropdowns can be checked for one fetch per connection.
const HOST = 'https://sap.example.test';
const A = '/sap/opu/odata/sap/ZA_SRV';
const B = '/sap/opu/odata/sap/ZB_SRV';
const metadataFor = (ns: string) =>
	`<edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata"><edmx:DataServices><Schema Namespace="${ns}" xmlns="http://schemas.microsoft.com/ado/2008/09/edm"><EntityType Name="Customer"><Key><PropertyRef Name="ID"/></Key><Property Name="ID" Type="Edm.String"/></EntityType><EntityContainer Name="C" m:IsDefaultEntityContainer="true"><EntitySet Name="Customers" EntityType="${ns}.Customer"/><EntitySet Name="Orders" EntityType="${ns}.Customer"/><FunctionImport Name="Ping" ReturnType="Edm.String" m:HttpMethod="GET"/></EntityContainer></Schema></edmx:DataServices></edmx:Edmx>`;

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
	const state = {
		requests: [] as Recorded[],
		tokens: { [A]: 'TOK-A1', [B]: 'TOK-B1' } as Record<string, string>,
		metadataStatus: 200,
		/** When set, $metadata replies report their arrival and wait to be opened (overlap tests) */
		metadataGate: null as { arrived: () => void; wait: Promise<void> } | null,
	};
	const handle = async (
		method: string,
		path: string,
		query: string,
		headers: Record<string, string>,
	): Promise<Reply> => {
		state.requests.push({ method, path, query, headers });
		const root = [A, B].find((r) => path.startsWith(r));
		if (!root) return { status: 404 };
		const rest = path.slice(root.length);
		if (rest === '/$metadata') {
			if (state.metadataGate) {
				state.metadataGate.arrived();
				await state.metadataGate.wait;
			}
			if (state.metadataStatus !== 200)
				return {
					status: state.metadataStatus,
					body: { error: { message: { value: 'metadata down' } } },
				};
			return {
				status: 200,
				headers: { 'content-type': 'application/xml' },
				body: metadataFor(root === A ? 'ZA' : 'ZB'),
			};
		}
		if (rest === '/' && headers['x-csrf-token'] === 'Fetch') {
			return {
				status: 200,
				headers: {
					'x-csrf-token': state.tokens[root],
					'set-cookie': [
						`SAP_SESSIONID_${root === A ? 'A' : 'B'}=${state.tokens[root]}; path=/; HttpOnly`,
					],
				},
				body: {},
			};
		}
		if (method === 'GET' && /^\/Customers\('(\w+)'\)$/.test(rest)) {
			const id = rest.match(/'(\w+)'/)![1];
			return id === 'MISSING'
				? { status: 404, body: { error: { message: { value: 'not found' } } } }
				: { status: 200, body: { d: { ID: id } } };
		}
		if (method === 'POST' && rest === '/Customers') {
			return headers['x-csrf-token'] === state.tokens[root]
				? { status: 201, body: { d: { ID: `NEW-${root === A ? 'A' : 'B'}` } } }
				: {
						status: 403,
						headers: { 'x-csrf-token': 'Required' },
						body: { error: { code: 'CSRF', message: 'CSRF token validation failed' } },
					};
		}
		return { status: 404, body: { error: { message: { value: 'no such resource' } } } };
	};
	return {
		state,
		handle,
		metadataFetches: () => state.requests.filter((r) => r.path.endsWith('/$metadata')).length,
	};
}

type Gateway = ReturnType<typeof gateway>;

function httpRequestVia(sap: Gateway) {
	return async (options: IHttpRequestOptions): Promise<unknown> => {
		const target = new URL(options.url);
		const headers = Object.fromEntries(
			Object.entries(options.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]),
		);
		const reply = await sap.handle(
			options.method ?? 'GET',
			target.pathname,
			target.search,
			headers,
		);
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

const basic = {
	host: HOST,
	authentication: 'basicAuth',
	username: 'u',
	password: 'p',
	version: 'auto',
};

/** Static data of one workflow: shared across executions like in n8n */
const store = () => ({}) as Record<string, any>;

function context(
	sap: Gateway,
	items: Array<Record<string, unknown>>,
	common: Record<string, unknown> = {},
	data = store(),
	creds: Record<string, unknown> = basic,
): IExecuteFunctions {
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
		servicePath: `${A}/`,
		...common,
	};
	return {
		getInputData: () => items.map(() => ({ json: {} })),
		getCredentials: vi.fn().mockResolvedValue(creds),
		getNode: () => ({
			id: 'clear-cache',
			name: 'SAP OData',
			type: 'sapOData',
			typeVersion: 1,
			position: [0, 0],
			parameters: base,
			onError: 'continueRegularOutput',
		}),
		getNodeParameter: (name: string, index: number, fallback: unknown) => {
			if (name in items[index]) return items[index][name];
			if (name in base) return base[name];
			return sapODataProperties.find((p) => p.name === name)?.default ?? fallback;
		},
		getWorkflowStaticData: (scope: string) => (data[scope] ??= {}),
		continueOnFail: () => common.continueOnFail === true,
		helpers: {
			httpRequestWithAuthentication: async (_type: string, options: IHttpRequestOptions) =>
				await httpRequestVia(sap)(options),
		},
		logger: { warn: vi.fn(), debug: vi.fn() },
	} as unknown as IExecuteFunctions;
}

/** A fresh editor context: n8n creates one per dropdown request */
function editor(
	sap: Gateway,
	params: Record<string, unknown>,
	creds: Record<string, unknown> = basic,
): ILoadOptionsFunctions {
	const data = store();
	return {
		getCurrentNodeParameter: (name: string) => params[name],
		getNodeParameter: (_name: string, _index: number, fallback: unknown) => fallback,
		getCredentials: vi.fn().mockResolvedValue(creds),
		getNode: () => ({
			id: 'editor',
			name: 'SAP OData',
			type: 'sapOData',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		}),
		getWorkflowStaticData: (scope: string) => (data[scope] ??= {}),
		helpers: {
			httpRequestWithAuthentication: async (_type: string, options: IHttpRequestOptions) =>
				await httpRequestVia(sap)(options),
		},
		logger: { warn: vi.fn(), debug: vi.fn() },
	} as unknown as ILoadOptionsFunctions;
}

const run = async (ctx: IExecuteFunctions) => await new SapOData().execute.call(ctx);
const posts = (sap: Gateway) =>
	sap.state.requests.filter((r) => r.method === 'POST').map((r) => r.headers['x-csrf-token']);
const locator = (path: string) => ({ mode: 'path', value: `${path}/` });
/** Hold the $metadata reply until the test opens the gate */
function gate(sap: Gateway) {
	let open!: () => void;
	let arrived!: () => void;
	const reached = new Promise<void>((resolve) => {
		arrived = resolve;
	});
	sap.state.metadataGate = {
		arrived,
		wait: new Promise<void>((resolve) => {
			open = resolve;
		}),
	};
	return { open, reached };
}

beforeEach(() => {
	MetadataSchemaCache.clear();
});

describe('Clear Cache per connection', () => {
	it('fetches a new CSRF token after an SAP-side session reset instead of replaying the cached one', async () => {
		const sap = gateway();
		const data = store();
		const [first] = await run(context(sap, [{}], { operation: 'create' }, data));
		expect(first[0].json.ID).toBe('NEW-A');
		expect(posts(sap)).toEqual(['TOK-A1']);

		// SAP drops the session: the cached token is no longer valid
		sap.state.tokens[A] = 'TOK-A2';
		sap.state.requests.length = 0;
		const [second] = await run(
			context(sap, [{}], { operation: 'create', advancedOptions: { clearCache: true } }, data),
		);

		expect(second[0].json.ID).toBe('NEW-A');
		// No rejected write and no CSRF retry: the token was fetched before the first write
		expect(posts(sap)).toEqual(['TOK-A2']);
		const order = sap.state.requests.map(
			(r) => `${r.method} ${r.path}${r.headers['x-csrf-token'] === 'Fetch' ? ' (fetch)' : ''}`,
		);
		expect(order).toEqual([`GET ${A}/$metadata`, `GET ${A}/ (fetch)`, `POST ${A}/Customers`]);
	});

	it('fetches one token per connection within an execution and reuses it', async () => {
		const sap = gateway();
		await run(
			context(sap, [{ servicePath: `${A}/` }, { servicePath: `${B}/` }, { servicePath: `${A}/` }], {
				operation: 'create',
			}),
		);
		expect(posts(sap)).toEqual(['TOK-A1', 'TOK-B1', 'TOK-A1']);
		expect(
			sap.state.requests.filter((r) => r.headers['x-csrf-token'] === 'Fetch').map((r) => r.path),
		).toEqual([`${A}/`, `${B}/`]);
	});

	it('starts the next execution without a session and fetches the token again', async () => {
		const sap = gateway();
		const data = store();
		await run(context(sap, [{ servicePath: `${A}/` }], { operation: 'create' }, data));
		sap.state.requests.length = 0;
		await run(context(sap, [{ servicePath: `${A}/` }], { operation: 'create' }, data));
		expect(
			sap.state.requests.filter((r) => r.headers['x-csrf-token'] === 'Fetch').map((r) => r.path),
		).toEqual([`${A}/`]);
		expect(posts(sap)).toEqual(['TOK-A1']);
	});

	it('reports an item without a service path through Continue on Fail and still runs the others', async () => {
		const sap = gateway();
		const [items] = await run(
			context(
				sap,
				[
					{ servicePath: '', entityKey: "'A1'" },
					{ servicePath: `${A}/`, entityKey: "'A2'" },
				],
				{ continueOnFail: true, advancedOptions: { clearCache: true } },
			),
		);

		expect(items.map((i: INodeExecutionData) => [i.json.ID, typeof i.json.error])).toEqual([
			[undefined, 'string'],
			['A2', 'undefined'],
		]);
		expect(String(items[0].json.error)).toMatch(/No service selected/);
	});
});

describe('process-wide dropdown metadata', () => {
	const listNames = async (ctx: ILoadOptionsFunctions) =>
		(await sapODataListSearch.entitySetSearch.call(ctx)).results.map((r) => r.name);

	it('serves the dropdowns of one connection from a single $metadata fetch', async () => {
		const sap = gateway();
		const params = { servicePath: locator(A), authentication: 'sapODataApi' };

		expect(await listNames(editor(sap, params))).toEqual(['Customers', 'Orders']);
		expect(
			(await sapODataListSearch.functionImportSearch.call(editor(sap, params))).results.map(
				(r) => r.value,
			),
		).toEqual(['FunctionImport::Ping']);
		expect(sap.metadataFetches()).toBe(1);
	});

	it('keeps services, users and OAuth2 clients apart', async () => {
		const sap = gateway();
		await listNames(editor(sap, { servicePath: locator(A), authentication: 'sapODataApi' }));
		await listNames(editor(sap, { servicePath: locator(B), authentication: 'sapODataApi' }));
		expect(sap.metadataFetches()).toBe(2);

		await listNames(
			editor(
				sap,
				{ servicePath: locator(A), authentication: 'sapODataApi' },
				{ ...basic, username: 'other' },
			),
		);
		expect(sap.metadataFetches()).toBe(3);

		const oauth = (clientId: string) =>
			editor(
				sap,
				{ servicePath: locator(A), authentication: 'sapODataOAuth2Api' },
				{ host: HOST, clientId, accessTokenUrl: 'https://idp.example.test/token' },
			);
		await listNames(oauth('client-1'));
		await listNames(oauth('client-1'));
		await listNames(oauth('client-2'));
		expect(sap.metadataFetches()).toBe(5);
	});

	it('does not turn a failed fetch into an empty list', async () => {
		const sap = gateway();
		sap.state.metadataStatus = 503;
		await expect(
			listNames(editor(sap, { servicePath: locator(A), authentication: 'sapODataApi' })),
		).rejects.toThrow(/^The entity sets could not be read: .*metadata down/);

		sap.state.metadataStatus = 200;
		expect(
			await listNames(editor(sap, { servicePath: locator(A), authentication: 'sapODataApi' })),
		).toEqual(['Customers', 'Orders']);
	});

	it('merges overlapping dropdown requests into one fetch', async () => {
		const sap = gateway();
		const { open, reached } = gate(sap);
		const params = { servicePath: locator(A), authentication: 'sapODataApi' };
		const pending = Promise.all([listNames(editor(sap, params)), listNames(editor(sap, params))]);
		await reached;
		open();

		expect(await pending).toEqual([
			['Customers', 'Orders'],
			['Customers', 'Orders'],
		]);
		expect(sap.metadataFetches()).toBe(1);
	});

	it('does not refill an entry invalidated while its fetch was in flight', async () => {
		const sap = gateway();
		const { open, reached } = gate(sap);
		const pending = listNames(
			editor(sap, { servicePath: locator(A), authentication: 'sapODataApi' }),
		);
		await reached;
		MetadataSchemaCache.invalidate(HOST, A);
		open();

		expect(await pending).toEqual(['Customers', 'Orders']);
		expect(MetadataSchemaCache.countFor(HOST, A)).toBe(0);
	});
});

describe('404 handling of the metadata cache', () => {
	it('keeps the metadata on a missing entity and drops it on a missing entity set', async () => {
		const sap = gateway();
		const data = store();
		await run(context(sap, [{ entityKey: "'MISSING'" }], { continueOnFail: true }, data));
		expect(MetadataSchemaCache.countFor(HOST, A)).toBe(1);

		await run(
			context(sap, [{ entitySet: 'Nope', entityKey: "'X'" }], { continueOnFail: true }, data),
		);
		expect(MetadataSchemaCache.countFor(HOST, A)).toBe(1);

		await run(
			context(sap, [{ entitySet: 'Nope', operation: 'getAll' }], { continueOnFail: true }, data),
		);
		expect(MetadataSchemaCache.countFor(HOST, A)).toBe(0);
	});
});

describe('session identity', () => {
	it('separates sessions of two OAuth2 clients on one service', async () => {
		const session = (clientId: string) => {
			const data = store();
			return {
				getCredentials: vi.fn().mockResolvedValue({
					host: HOST,
					clientId,
					accessTokenUrl: 'https://idp.example.test/token',
				}),
				getNodeParameter: () => 'sapODataOAuth2Api',
				getWorkflowStaticData: (scope: string) => (data[scope] ??= {}),
			} as unknown as IExecuteFunctions;
		};
		const shared = store();
		const withStore = (ctx: IExecuteFunctions) =>
			Object.assign(ctx, { getWorkflowStaticData: (scope: string) => (shared[scope] ??= {}) });
		const one = withStore(session('client-1'));
		const two = withStore(session('client-2'));
		SapGatewaySessionManager.updateCookies(one, HOST, A, ['SAP_SESSIONID=one; path=/']);
		expect(SapGatewaySessionManager.getCookieHeader(one, HOST, A)).toContain('one');
		expect(SapGatewaySessionManager.getCookieHeader(two, HOST, A)).toBeNull();
	});
});

describe('metadata cache identity', () => {
	const doc = (set: string) =>
		`<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx"><edmx:DataServices><Schema Namespace="Demo" xmlns="http://docs.oasis-open.org/odata/ns/edm"><EntityType Name="Row"><Key><PropertyRef Name="ID"/></Key><Property Name="ID" Type="Edm.Int32"/></EntityType><EntityContainer Name="C"><EntitySet Name="${set}" EntityType="Demo.Row"/></EntityContainer></Schema></edmx:DataServices></edmx:Edmx>`;
	const connection = (id: string, options: Record<string, unknown> = {}): IExecuteFunctions =>
		({
			getNodeParameter: (name: string, _i: number, fallback: unknown) =>
				name === 'authentication'
					? 'sapODataOAuth2Api'
					: name === 'advancedOptions'
						? options
						: name === 'servicePath'
							? '/odata/test/'
							: fallback,
			getCredentials: vi.fn().mockResolvedValue({
				host: HOST,
				clientId: 'shared-client',
				accessTokenUrl: 'https://idp.example.test/token',
			}),
			getNode: () => ({ credentials: { sapODataOAuth2Api: { id, name: id } } }),
		}) as unknown as IExecuteFunctions;
	const sets = async (ctx: IExecuteFunctions, set: string) => {
		const fetch = vi.fn(async () => doc(set));
		const { lists } = await MetadataSchemaCache.document(ctx, fetch);
		return { entitySets: lists.entitySets, fetched: fetch.mock.calls.length };
	};
	beforeEach(() => MetadataSchemaCache.clear());

	it('serves one connection from the cache and separates another credential with the same OAuth2 client', async () => {
		expect(await sets(connection('cred-1'), 'First')).toEqual({
			entitySets: ['First'],
			fetched: 1,
		});
		expect(await sets(connection('cred-1'), 'Other')).toEqual({
			entitySets: ['First'],
			fetched: 0,
		});
		expect(await sets(connection('cred-2'), 'Second')).toEqual({
			entitySets: ['Second'],
			fetched: 1,
		});
	});

	it('separates connections by custom headers, whatever their form', async () => {
		const first = connection('cred-1', { customHeaders: { 'X-Tenant': 'a' } });
		const same = connection('cred-1', { customHeaders: '{"x-tenant":"a"}' });
		const other = connection('cred-1', { customHeaders: { 'X-Tenant': 'b' } });
		expect(await sets(first, 'A')).toEqual({ entitySets: ['A'], fetched: 1 });
		expect(await sets(same, 'A2')).toEqual({ entitySets: ['A'], fetched: 0 });
		expect(await sets(other, 'B')).toEqual({ entitySets: ['B'], fetched: 1 });
	});

	it('passes the item index to the fetch', async () => {
		const fetch = vi.fn(async () => doc('Rows'));
		await MetadataSchemaCache.document(connection('cred-1'), fetch, 3);
		expect(fetch).toHaveBeenCalledWith(expect.anything(), '/odata/test', 3);
	});
});
