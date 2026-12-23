import type { IDataObject, IExecuteFunctions, IHttpRequestOptions } from 'n8n-workflow';
import { MetadataSchemaCache } from '../helpers/MetadataSchema';
import { sapODataApiRequest } from '../transport/SapRequest';
import { buildCsrfTokenRequest, buildRequestOptions } from '../transport/RequestBuilder';
import type { ISapOdataCredentials } from '../types';

vi.mock('@n8n/utils/sleep', () => ({
	sleep: vi.fn().mockResolvedValue(undefined),
}));

// n8n passes an object body to the HTTP client only when it has keys.
// An empty JSON payload therefore goes out as the string {} for the methods
// whose body is the payload; callables with URL parameters send no body.
const HOST = 'https://sap.example.test';
const ROOT = '/sap/opu/odata/sap/API_PURCHASEORDER_PROCESS_SRV';
const node = {
	id: 'eb',
	name: 'SAP OData',
	type: 'sapOData',
	typeVersion: 1,
	position: [0, 0] as [number, number],
	parameters: {},
};
const credentials: ISapOdataCredentials = {
	host: HOST,
	authentication: 'basicAuth',
	username: 'u',
	password: 'p',
};

function build(
	method: string,
	body: IDataObject | undefined = {},
	options: IDataObject = {},
	extra: Partial<ISapOdataCredentials> = {},
) {
	return buildRequestOptions({
		method,
		resource: 'A_PurchaseOrder',
		host: HOST,
		servicePath: ROOT,
		credentials: { ...credentials, ...extra },
		body,
		options,
		node,
	});
}

describe('empty object bodies in the request builder', () => {
	it.each(['POST', 'PUT', 'PATCH', 'MERGE'])('sends {} as the string body for %s', (method) => {
		const options = build(method);
		expect(options.body).toBe('{}');
		expect(options.json).toBe(true);
		expect(options.headers?.['Content-Type']).toBe('application/json');
	});

	it('keeps a filled body as an object', () => {
		expect(build('POST', { Name: 'x' }).body).toEqual({ Name: 'x' });
	});

	it('leaves GET, DELETE and the token fetch without a string body', () => {
		expect(build('GET').body).toEqual({});
		expect(build('DELETE').body).toEqual({});
		expect(build('DELETE').json).toBe(false);
		expect(buildCsrfTokenRequest(HOST, ROOT, credentials, node)).not.toHaveProperty('body');
	});

	it('does not touch arrays, class instances or json: false bodies', () => {
		expect(build('POST', [] as unknown as IDataObject).body).toEqual([]);
		class Payload {}
		const instance = new Payload() as unknown as IDataObject;
		expect(build('POST', instance).body).toBe(instance);
		expect(build('POST', {}, { json: false }).body).toEqual({});
	});

	it('applies the rule to the final options, after option overrides', () => {
		expect(build('POST', { Name: 'x' }, { body: {} }).body).toBe('{}');
		expect(build('POST', {}, { body: { Name: 'y' } }).body).toEqual({ Name: 'y' });
	});

	it('requires a JSON content type and ignores the casing of the header', () => {
		expect(
			build('POST', {}, {}, { customHeaders: '{"Content-Type": "application/json;charset=utf-8"}' })
				.body,
		).toBe('{}');
		expect(build('POST', {}, { headers: { 'content-type': 'text/plain' } }).body).toEqual({});
	});

	it('removes the empty body on emptyBody: omit and never forwards the switch', () => {
		const options = build('POST', {}, { emptyBody: 'omit' });
		expect(options).not.toHaveProperty('body');
		expect(options).not.toHaveProperty('emptyBody');
		expect(build('POST', { Name: 'x' }, { emptyBody: 'omit' }).body).toEqual({ Name: 'x' });
	});
});

interface Recorded {
	method: string;
	path: string;
	body: unknown;
	contentType?: string;
}

function contextFor(version: string, requests: Recorded[], parameters: Record<string, unknown>) {
	const data: Record<string, IDataObject> = {};
	const httpRequest = async (options: IHttpRequestOptions): Promise<unknown> => {
		const url = new URL(options.url);
		const headers = Object.fromEntries(
			Object.entries(options.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]),
		);
		if (options.method === 'GET' && headers['x-csrf-token'] === 'Fetch') {
			return { statusCode: 200, headers: { 'x-csrf-token': 'TOKEN' }, body: {} };
		}
		if (options.method === 'GET' && url.pathname.endsWith('/$metadata') && version === 'v2') {
			return '<Schema Namespace="S"><EntityContainer><FunctionImport Name="Count" m:HttpMethod="POST"/></EntityContainer></Schema>';
		}
		if (options.method === 'GET' && url.pathname.endsWith('/$metadata')) {
			return '<?xml version="1.0"?><edmx:Edmx xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx" Version="4.0"><edmx:DataServices><Schema xmlns="http://docs.oasis-open.org/odata/ns/edm" Namespace="S"><Action Name="Release"/><ActionImport Name="Release" Action="S.Release"/><Function Name="Count"><ReturnType Type="Edm.Int32"/></Function><FunctionImport Name="Count" Function="S.Count"/><EntityContainer Name="C"/></Schema></edmx:DataServices></edmx:Edmx>';
		}
		requests.push({
			method: options.method ?? 'GET',
			path: url.pathname,
			body: options.body,
			contentType: headers['content-type'],
		});
		const body = { PurchaseOrder: '1' };
		return options.returnFullResponse ? { statusCode: 201, headers: {}, body } : body;
	};
	return {
		getInputData: () => [{ json: {} }],
		getCredentials: vi.fn().mockResolvedValue({
			host: HOST,
			authentication: 'basicAuth',
			username: 'u',
			password: 'p',
		}),
		getNode: () => ({ ...node, parameters }),
		getNodeParameter: (name: string, _index: number, fallback: unknown) =>
			name in parameters ? parameters[name] : fallback,
		getWorkflowStaticData: (scope: string) => (data[scope] ??= {}),
		continueOnFail: () => false,
		helpers: {
			httpRequestWithAuthentication: async (_type: string, options: IHttpRequestOptions) =>
				await httpRequest(options),
		},
		logger: { warn: vi.fn(), debug: vi.fn() },
	} as unknown as IExecuteFunctions;
}

describe('empty bodies through the request chain', () => {
	it('sends {} for a create with an empty object', async () => {
		const requests: Recorded[] = [];
		const context = contextFor('v2', requests, {
			servicePath: ROOT,
			authentication: 'sapODataApi',
		});
		await sapODataApiRequest.call(context, 'POST', '/A_PurchaseOrder', {});
		expect(requests).toEqual([
			{
				method: 'POST',
				path: `${ROOT}/A_PurchaseOrder`,
				body: '{}',
				contentType: 'application/json',
			},
		]);
	});

	it('sends {} for an update with an empty object and keeps If-Match', async () => {
		const requests: Recorded[] = [];
		const context = contextFor('v2', requests, {
			servicePath: ROOT,
			authentication: 'sapODataApi',
		});
		await sapODataApiRequest.call(context, 'PATCH', "/A_PurchaseOrder('1')", {}, {}, undefined, {
			headers: { 'If-Match': '*' },
		});
		expect(requests[0]).toMatchObject({ method: 'PATCH', body: '{}' });
	});

	it('sends no body for a DELETE', async () => {
		const requests: Recorded[] = [];
		const context = contextFor('v2', requests, {
			servicePath: ROOT,
			authentication: 'sapODataApi',
		});
		await sapODataApiRequest.call(context, 'DELETE', "/A_PurchaseOrder('1')", {});
		expect(requests[0].body).toEqual({});
	});

	it('sends no body for a callable with URL parameters and {} for a V4 action without parameters', async () => {
		const { SapOData } = await import('../SapOData.node');
		const run = async (version: string, functionName: string) => {
			// Each run serves the $metadata of its own version
			MetadataSchemaCache.clear();
			const requests: Recorded[] = [];
			const context = contextFor(version, requests, {
				resource: 'functionImport',
				operation: 'functionImport',
				servicePath: ROOT,
				authentication: 'sapODataApi',
				functionName,
				functionParameters: '{}',
				advancedOptions: { odataVersion: version },
			});
			await new SapOData().execute.call(context);
			return requests[0];
		};
		const v2Post = await run('v2', 'FunctionImport::Count');
		expect(v2Post).toMatchObject({ method: 'POST', path: `${ROOT}/Count` });
		expect(v2Post.body).toBeUndefined();
		const v4Get = await run('v4', 'Function::Count');
		expect(v4Get).toMatchObject({ method: 'GET', path: `${ROOT}/Count()` });
		expect(v4Get.body).toEqual({});
		expect(await run('v4', 'Action::Release')).toMatchObject({
			method: 'POST',
			path: `${ROOT}/Release`,
			body: '{}',
		});
	});
});
