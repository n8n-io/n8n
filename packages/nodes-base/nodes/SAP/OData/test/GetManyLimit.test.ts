import type { IExecuteFunctions, IHttpRequestOptions, INodeExecutionData } from 'n8n-workflow';
import { SapOData } from '../SapOData.node';
import { sapODataProperties } from '../resources';
import { MetadataSchemaCache } from '../helpers/MetadataSchema';

vi.mock('@n8n/utils/sleep', () => ({
	sleep: vi.fn().mockResolvedValue(undefined),
}));

// Get Many with Limit reads its rows the way Return All does: by the shape of
// the response, whatever version was detected or forced. It follows a next
// link when the server pages below the Limit, and stops at the Limit.
const HOST = 'https://sap.example.test';

interface Server {
	/**
	 * Shape of the answers: d as the array itself (V1, no next link or count),
	 * d.results with __next (V2) or value with @odata.nextLink (V4)
	 */
	version: 'v1' | 'v2' | 'v4';
	total: number;
	/** Rows per answer at most, as CAP with @odata.maxpagesize */
	pageCap?: number;
	/** Answers every row, whatever $top says */
	ignoreTop?: boolean;
	requests: string[];
}

const rows = (from: number, count: number) =>
	Array.from({ length: count }, (_, index) => ({ ID: from + index }));

function transport(server: Server) {
	return async (options: IHttpRequestOptions) => {
		const url = new URL(options.url);
		server.requests.push(decodeURIComponent(`${url.pathname}${url.search}`));
		const offset = Number(url.searchParams.get('$skiptoken') ?? url.searchParams.get('$skip') ?? 0);
		const top = server.ignoreTop
			? server.total - offset
			: Number(url.searchParams.get('$top') ?? server.total - offset);
		const size = Math.max(0, Math.min(top, server.pageCap ?? top, server.total - offset));
		const page = rows(offset + 1, size);
		const rest = top - size;
		const next =
			rest > 0 && offset + size < server.total
				? `${HOST}/service/Items?$top=${rest}&$skiptoken=${offset + size}`
				: undefined;
		const counted = url.searchParams.has('$inlinecount') || url.searchParams.has('$count');
		if (server.version === 'v1') return { d: page };
		if (server.version === 'v2') {
			return {
				d: {
					results: page,
					...(next ? { __next: next } : {}),
					...(counted ? { __count: String(server.total) } : {}),
				},
			};
		}
		return {
			value: page,
			...(next ? { '@odata.nextLink': next } : {}),
			...(counted ? { '@odata.count': server.total } : {}),
		};
	};
}

function context(
	server: Server,
	limit: number,
	forced: 'v2' | 'v4',
	count = false,
	overrides: Record<string, unknown> = {},
) {
	const all: Record<string, unknown> = {
		resource: 'entity',
		operation: 'getAll',
		servicePath: '/service/',
		entitySet: 'Items',
		returnAll: false,
		limit,
		options: count ? { $count: true } : {},
		advancedOptions: { odataVersion: forced, convertDataTypes: false },
		authentication: 'sapODataApi',
		...overrides,
	};
	return {
		getInputData: () => [{ json: {} }],
		getNode: () => ({
			id: 'limit',
			name: 'SAP OData',
			type: 'sapOData',
			typeVersion: 1,
			position: [0, 0],
			parameters: all,
		}),
		getNodeParameter: (name: string, _index: number, fallback: unknown) =>
			name in all
				? all[name]
				: (sapODataProperties.find((property) => property.name === name)?.default ?? fallback),
		getCredentials: vi.fn().mockResolvedValue({
			host: HOST,
			authentication: 'basicAuth',
			username: 'u',
		}),
		continueOnFail: () => false,
		helpers: {
			httpRequestWithAuthentication: async (_type: string, options: IHttpRequestOptions) =>
				await transport(server)(options),
		},
		logger: { warn: vi.fn(), debug: vi.fn() },
	} as unknown as IExecuteFunctions;
}

const ids = (items: INodeExecutionData[]) => items.map((item) => item.json.ID);
const run = async (ctx: IExecuteFunctions) => (await new SapOData().execute.call(ctx))[0];

beforeEach(() => MetadataSchemaCache.clear());

describe('Get Many with Limit', () => {
	it.each([
		['v4', 'v4'],
		['v2', 'v2'],
		['v4', 'v2'],
		['v2', 'v4'],
	] as const)(
		'returns the rows of a %s answer, not the envelope, with %s forced',
		async (version, forced) => {
			const server: Server = { version, total: 20, requests: [] };
			expect(ids(await run(context(server, 5, forced)))).toEqual([1, 2, 3, 4, 5]);
			expect(server.requests).toHaveLength(1);
			expect(server.requests[0]).toContain('$top=5');
		},
	);

	it('follows the next link when the server pages below the Limit, up to the Limit', async () => {
		const server: Server = { version: 'v4', total: 20, pageCap: 2, requests: [] };
		expect(ids(await run(context(server, 5, 'v4')))).toEqual([1, 2, 3, 4, 5]);
		expect(server.requests).toHaveLength(3);
	});

	it('stops at the Limit when the server ignores $top', async () => {
		const server: Server = { version: 'v2', total: 20, ignoreTop: true, requests: [] };
		expect(ids(await run(context(server, 5, 'v2')))).toEqual([1, 2, 3, 4, 5]);
	});

	it('puts the count of the first page on each row', async () => {
		const server: Server = { version: 'v2', total: 12, requests: [] };
		const items = await run(context(server, 5, 'v2', true));
		expect(items.map((item) => [item.json.ID, item.json._count])).toEqual([
			[1, 12],
			[2, 12],
			[3, 12],
			[4, 12],
			[5, 12],
		]);
	});
});

// Some V2 services answer a collection in the OData V1 form, d as the array
// itself without results. Its rows are the rows, and an empty array is an
// empty page that ends the paging by $skip.
describe('Get Many on a service that answers d as an array', () => {
	it('returns the rows up to the Limit', async () => {
		const server: Server = { version: 'v1', total: 9, requests: [] };
		expect(ids(await run(context(server, 5, 'v2')))).toEqual([1, 2, 3, 4, 5]);
		expect(server.requests).toHaveLength(1);
	});

	it('returns every row with Return All', async () => {
		const server: Server = { version: 'v1', total: 9, requests: [] };
		const ctx = context(server, 0, 'v2', false, { returnAll: true });
		expect(ids(await run(ctx))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
		expect(server.requests).toHaveLength(1);
	});

	it('stops at the empty array with Return All and Batch Size', async () => {
		const server: Server = { version: 'v1', total: 9, requests: [] };
		const ctx = context(server, 0, 'v2', false, { returnAll: true, options: { batchSize: 4 } });
		expect(ids(await run(ctx))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
		expect(server.requests).toHaveLength(4);
		expect(server.requests[3]).toContain('$skip=9');
	});
});
