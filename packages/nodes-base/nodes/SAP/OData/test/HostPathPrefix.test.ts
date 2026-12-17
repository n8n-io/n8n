import type { IExecuteFunctions, IHttpRequestOptions, INodeExecutionData } from 'n8n-workflow';
import { SapOData } from '../SapOData.node';
import { sapODataProperties } from '../resources';
import { MetadataSchemaCache } from '../helpers/MetadataSchema';

vi.mock('@n8n/utils/sleep', () => ({
	sleep: vi.fn().mockResolvedValue(undefined),
}));

// The credential host carries a gateway path prefix (/gw). Every request,
// including pages reached through a relative next link, must stay under it
//: page 2 used to be requested without /gw and failed with 404.
const HOST = 'https://proxy.example.test/gw';
const V4 = '/odata/v4/zmock';
const V2 = '/sap/opu/odata/sap/ZV2_SRV';
const V4_EDMX = '<edmx:Edmx xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx" Version="4.0"/>';
const V2_EDMX =
	'<edmx:Edmx xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" Version="1.0"/>';

function gateway() {
	const requests: string[] = [];
	const handle = async (options: IHttpRequestOptions) => {
		const url = new URL(options.url);
		requests.push(`${url.pathname}${url.search}`);
		const fail = (status: number) => {
			throw Object.assign(new Error(`Request failed with status code ${status}`), {
				httpCode: String(status),
				response: { status, headers: {}, data: {} },
			});
		};
		if (!url.pathname.startsWith('/gw/')) fail(404);
		const rest = url.pathname.slice(3);
		if (rest === `${V4}/$metadata`) return V4_EDMX;
		if (rest === `${V2}/$metadata`) return V2_EDMX;
		if (rest === `${V4}/BigSet`) {
			return url.searchParams.get('$skiptoken') === '2'
				? { value: [{ ID: 3 }] }
				: {
						value: [{ ID: 1 }, { ID: 2 }],
						'@odata.nextLink': 'BigSet?$filter=ID%20le%203&$skiptoken=2',
					};
		}
		if (rest === `${V2}/Customers`) {
			return url.searchParams.get('$skiptoken') === '2'
				? { d: { results: [{ ID: 'C' }] } }
				: {
						d: {
							results: [{ ID: 'A' }, { ID: 'B' }],
							__next: `${HOST}${V2}/Customers?$skiptoken=2`,
						},
					};
		}
		return fail(404);
	};
	return { requests, handle };
}

function context(
	sap: ReturnType<typeof gateway>,
	params: Record<string, unknown>,
): IExecuteFunctions {
	const data: Record<string, any> = {};
	const all: Record<string, unknown> = {
		resource: 'entity',
		operation: 'getAll',
		returnAll: true,
		options: {},
		advancedOptions: { convertDataTypes: false },
		authentication: 'sapODataApi',
		...params,
	};
	return {
		getInputData: () => [{ json: {} }],
		getNode: () => ({
			id: 'prefix',
			name: 'SAP OData',
			type: 'sapOData',
			typeVersion: 1,
			position: [0, 0],
			parameters: all,
		}),
		getNodeParameter: (name: string, _i: number, fallback: unknown) =>
			name in all
				? all[name]
				: (sapODataProperties.find((p) => p.name === name)?.default ?? fallback),
		getCredentials: vi.fn().mockResolvedValue({
			host: HOST,
			version: 'auto',
			authentication: 'basicAuth',
			username: 'u',
		}),
		getWorkflowStaticData: (scope: string) => (data[scope] ??= {}),
		continueOnFail: () => false,
		helpers: {
			httpRequestWithAuthentication: async (_t: string, o: IHttpRequestOptions) =>
				await sap.handle(o),
		},
		logger: { warn: vi.fn(), debug: vi.fn() },
	} as unknown as IExecuteFunctions;
}

const ids = (items: INodeExecutionData[]) => items.map((i) => i.json.ID);

beforeEach(() => {
	MetadataSchemaCache.clear();
});

describe('credential host with a path prefix', () => {
	it('follows a relative V4 next link under the prefix', async () => {
		const sap = gateway();
		const [items] = await new SapOData().execute.call(
			context(sap, { servicePath: `${V4}/`, entitySet: 'BigSet', options: { $filter: 'ID le 3' } }),
		);
		expect(ids(items)).toEqual([1, 2, 3]);
		expect(sap.requests).toEqual([
			`/gw${V4}/$metadata`,
			`/gw${V4}/BigSet?$filter=ID%20le%203`,
			`/gw${V4}/BigSet?$filter=ID%20le%203&$skiptoken=2`,
		]);
	});

	it('follows an absolute V2 __next link that carries the prefix', async () => {
		const sap = gateway();
		const [items] = await new SapOData().execute.call(
			context(sap, { servicePath: `${V2}/`, entitySet: 'Customers' }),
		);
		expect(ids(items)).toEqual(['A', 'B', 'C']);
		expect(sap.requests).toEqual([
			`/gw${V2}/$metadata`,
			`/gw${V2}/Customers`,
			`/gw${V2}/Customers?$skiptoken=2`,
		]);
	});
});
