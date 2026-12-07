import type { Mock } from 'vitest';
import type { IExecuteFunctions, IHttpRequestOptions, INodeExecutionData } from 'n8n-workflow';
import { SapOData } from '../SapOData.node';
import { sapODataProperties } from '../resources';
import { MetadataSchemaCache } from '../helpers/MetadataSchema';
import type { IPaginationResult } from '../transport/PaginationHandler';
import { fetchAllItems, MAX_PAGES } from '../transport/PaginationHandler';

vi.mock('@n8n/utils/sleep', () => ({
	sleep: vi.fn().mockResolvedValue(undefined),
}));

// Return All with Batch Size: the batch size becomes $top, and with an
// explicit $top servers send no next link, so only the first page arrived
//. The handler now pages by $skip until a page comes back empty.
const rows = (from: number, count: number) =>
	Array.from({ length: count }, (_, i) => ({ ID: from + i }));

describe('fetchAllItems paging by $skip', () => {
	/** Server honouring $top and $skip without next links */
	function offsetServer(total: number, pageSize: number, capAt = pageSize) {
		return vi.fn(async (query?: Record<string, unknown>) => {
			const skip = Number(query?.$skip ?? 0);
			return { value: rows(skip + 1, Math.max(0, Math.min(capAt, pageSize, total - skip))) };
		});
	}
	const skips = (fn: Mock) =>
		fn.mock.calls.map(
			(c) =>
				(c[0] as Record<string, unknown> | undefined)?.$skip ?? (c[1] ? `link:${c[1]}` : 'first'),
		);

	it('requests page after page by offset and stops at the first empty page', async () => {
		const server = offsetServer(50, 7);
		const result = await fetchAllItems(server, { pageSize: 7 });
		expect(result).toHaveLength(50);
		expect(skips(server)).toEqual(['first', 7, 14, 21, 28, 35, 42, 49, 50]);
	});

	it('needs one empty request for an exact multiple of the page size', async () => {
		const server = offsetServer(14, 7);
		expect(await fetchAllItems(server, { pageSize: 7 })).toHaveLength(14);
		expect(skips(server)).toEqual(['first', 7, 14]);
	});

	it('continues from a $skip the query already carries', async () => {
		const server = offsetServer(30, 7);
		// The caller's query holds $skip=10; the handler only passes the follow-up offsets
		const result = await fetchAllItems(async (q) => await server({ $skip: 10, ...q }), {
			pageSize: 7,
			skipOffset: 10,
		});
		expect(result).toHaveLength(20);
		expect(skips(server)).toEqual([10, 17, 24, 30]);
	});

	it('keeps following next links and continues by offset when a chain ends early', async () => {
		const server = vi
			.fn()
			.mockResolvedValueOnce({ value: rows(1, 3), '@odata.nextLink': 'BigSet?$skiptoken=3' })
			.mockResolvedValueOnce({ value: rows(4, 3), '@odata.nextLink': 'BigSet?$skiptoken=6' })
			.mockResolvedValueOnce({ value: rows(7, 1) })
			.mockResolvedValueOnce({ value: rows(8, 2) })
			.mockResolvedValueOnce({ value: [] });
		const result = await fetchAllItems(server, { pageSize: 7 });
		expect(result).toHaveLength(9);
		expect(server.mock.calls).toEqual([
			[],
			[undefined, 'BigSet?$skiptoken=3'],
			[undefined, 'BigSet?$skiptoken=6'],
			[{ $skip: 7 }],
			[{ $skip: 9 }],
		]);
	});

	it('follows a next link on an empty page', async () => {
		const server = vi
			.fn()
			.mockResolvedValueOnce({ value: [], '@odata.nextLink': 'BigSet?$skiptoken=x' })
			.mockResolvedValueOnce({ value: rows(1, 2) })
			.mockResolvedValueOnce({ value: [] });
		expect(await fetchAllItems(server, { pageSize: 7 })).toHaveLength(2);
		expect(skips(server)).toEqual(['first', 'link:BigSet?$skiptoken=x', 2]);
	});

	it('counts received entities when the server caps the page below $top', async () => {
		const server = offsetServer(12, 100, 5);
		expect(await fetchAllItems(server, { pageSize: 100 })).toHaveLength(12);
		expect(skips(server)).toEqual(['first', 5, 10, 12]);
	});

	it('does not page by offset without a page size', async () => {
		const server = offsetServer(50, 7);
		expect(await fetchAllItems(server)).toHaveLength(7);
		expect(server).toHaveBeenCalledTimes(1);
	});

	it('stops without a further request when maxItems is reached exactly', async () => {
		const server = offsetServer(50, 7);
		const result = (await fetchAllItems(server, { pageSize: 7, maxItems: 7 })) as IPaginationResult;
		expect(result.data).toHaveLength(7);
		expect(result.limitReached).toBe(true);
		expect(server).toHaveBeenCalledTimes(1);
	});

	it('reports the page limit instead of looping forever', async () => {
		const server = vi.fn(async () => ({ value: rows(1, 1) }));
		const result = (await fetchAllItems(server, { pageSize: 1 })) as IPaginationResult;
		expect(server).toHaveBeenCalledTimes(MAX_PAGES);
		expect(result.pageLimitReached).toBe(true);
		expect(result.partial).toBe(true);
		expect(result.data).toHaveLength(MAX_PAGES);
	});

	it('keeps the first page as partial result when a later page fails under continueOnFail', async () => {
		const server = vi
			.fn()
			.mockResolvedValueOnce({ value: rows(1, 7) })
			.mockRejectedValueOnce(new Error('gateway timeout'));
		const result = (await fetchAllItems(server, {
			pageSize: 7,
			continueOnFail: true,
		})) as IPaginationResult;
		expect(result.data).toHaveLength(7);
		expect(result.errors).toEqual([{ page: 2, error: 'gateway timeout', itemsFetchedSoFar: 7 }]);
		await expect(
			fetchAllItems(server.mockRejectedValueOnce(new Error('down')), { pageSize: 7 }),
		).rejects.toThrow('down');
	});

	it('numbers pages continuously for onPage across offset pages', async () => {
		const pages: number[] = [];
		await fetchAllItems(offsetServer(14, 7), { pageSize: 7, onPage: (_r, n) => pages.push(n) });
		expect(pages).toEqual([1, 2, 3]);
	});
});

describe('Get Many with Return All and Batch Size', () => {
	const HOST = 'https://sap.example.test';
	/**
	 * V4 service BigSet with 50 rows; honours $top/$skip, never sends a next
	 * link. With ignoresSkip it answers every $skip from the start, with
	 * @odata.id on its rows.
	 */
	function transport(sap: { requests: string[]; ignoresSkip?: boolean }, total = 50) {
		return async (options: IHttpRequestOptions) => {
			const url = new URL(options.url);
			sap.requests.push(`${url.pathname}${url.search}`);
			if (url.pathname.endsWith('/$metadata'))
				return '<edmx:Edmx xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx" Version="4.0"/>';
			const top = Number(url.searchParams.get('$top') ?? total);
			const skip = sap.ignoresSkip ? 0 : Number(url.searchParams.get('$skip') ?? 0);
			const page = rows(skip + 1, Math.max(0, Math.min(top, total - skip)));
			const body: Record<string, unknown> = {
				value: sap.ignoresSkip
					? page.map((row) => ({ '@odata.id': `BigSet(${row.ID})`, ...row }))
					: page,
			};
			if (url.searchParams.get('$count') === 'true') body['@odata.count'] = total;
			return body;
		};
	}

	function context(
		sap: { requests: string[]; ignoresSkip?: boolean },
		options: Record<string, unknown>,
		total?: number,
		overrides: Record<string, unknown> = {},
	): IExecuteFunctions {
		const data: Record<string, any> = {};
		const all: Record<string, unknown> = {
			resource: 'entity',
			operation: 'getAll',
			servicePath: '/odata/v4/zmock/',
			entitySet: 'BigSet',
			options,
			returnAll: true,
			advancedOptions: { odataVersion: 'v4', convertDataTypes: false },
			authentication: 'sapODataApi',
			...overrides,
		};
		return {
			getInputData: () => [{ json: {} }],
			getNode: () => ({
				id: 'batch',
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
				authentication: 'basicAuth',
				username: 'u',
			}),
			getWorkflowStaticData: (scope: string) => (data[scope] ??= {}),
			continueOnFail: () => false,
			helpers: {
				httpRequestWithAuthentication: async (_t: string, o: IHttpRequestOptions) =>
					await transport(sap, total)(o),
			},
			logger: { warn: vi.fn(), debug: vi.fn() },
		} as unknown as IExecuteFunctions;
	}

	const ids = (items: INodeExecutionData[]) => items.map((i) => i.json.ID);
	beforeEach(() => MetadataSchemaCache.clear());

	it('returns all 50 rows over pages of 7 with $top=7 on every request', async () => {
		const sap = { requests: [] as string[] };
		const [items] = await new SapOData().execute.call(
			context(sap, { $filter: 'ID le 50', batchSize: 7 }),
		);
		expect(ids(items)).toEqual(rows(1, 50).map((r) => r.ID));
		const pages = sap.requests.filter((r) => r.includes('BigSet'));
		expect(pages).toHaveLength(9);
		expect(pages.every((r) => decodeURIComponent(r).includes('$top=7'))).toBe(true);
		expect(pages.every((r) => decodeURIComponent(r).includes('$filter=ID le 50'))).toBe(true);
		expect(pages.map((r) => new URL(HOST + r).searchParams.get('$skip'))).toEqual([
			null,
			'7',
			'14',
			'21',
			'28',
			'35',
			'42',
			'49',
			'50',
		]);
	});

	it('puts the count from the first page on every row of all pages', async () => {
		const sap = { requests: [] as string[] };
		const [items] = await new SapOData().execute.call(
			context(sap, { batchSize: 20, $count: true }),
		);
		expect(items).toHaveLength(50);
		expect(items.every((item) => item.json._count === 50)).toBe(true);
	});

	it('fails with a clear error when the page limit is reached', async () => {
		const sap = { requests: [] as string[] };
		await expect(new SapOData().execute.call(context(sap, { batchSize: 1 }, 5000))).rejects.toThrow(
			/Return All stopped after 1000 pages with 1000 items/,
		);
	});

	// The first page is full and comes again for $skip=7, so rows after it
	// cannot be reached by paging
	it('fails with a clear error when the service ignores $skip', async () => {
		const sap = { requests: [] as string[], ignoresSkip: true };
		await expect(new SapOData().execute.call(context(sap, { batchSize: 7 }))).rejects.toThrow(
			'Return All stopped: the service ignores $skip',
		);
		expect(sap.requests.filter((r) => r.includes('BigSet'))).toHaveLength(2);
	});

	it('reads the same service completely without Batch Size', async () => {
		const sap = { requests: [] as string[], ignoresSkip: true };
		const [items] = await new SapOData().execute.call(context(sap, {}));
		expect(ids(items)).toEqual(rows(1, 50).map((r) => r.ID));
		expect(sap.requests.filter((r) => r.includes('BigSet'))).toHaveLength(1);
	});

	const pages = (sap: { requests: string[] }) =>
		sap.requests
			.filter((r) => r.includes('BigSet'))
			.map((r) => new URL(HOST + r).searchParams.get('$top'));

	it('sends Limit as $top without Return All, whatever Batch Size says', async () => {
		const sap = { requests: [] as string[] };
		const [items] = await new SapOData().execute.call(
			context(sap, { batchSize: 100 }, 50, { returnAll: false, limit: 5 }),
		);
		expect(ids(items)).toEqual([1, 2, 3, 4, 5]);
		expect(pages(sap)).toEqual(['5']);
	});

	it('ignores a stored $top and $skip without Return All: Limit wins', async () => {
		const sap = { requests: [] as string[] };
		const [items] = await new SapOData().execute.call(
			context(sap, { $top: 9, $skip: 2, batchSize: 100 }, 50, { returnAll: false, limit: 3 }),
		);
		expect(ids(items)).toEqual([1, 2, 3]);
		expect(pages(sap)).toEqual(['3']);
		expect(sap.requests.some((r) => r.includes('$skip'))).toBe(false);
	});

	it('ignores a stored $top with Return All: Batch Size pages the whole set', async () => {
		const sap = { requests: [] as string[] };
		const [items] = await new SapOData().execute.call(context(sap, { $top: 10, batchSize: 20 }));
		expect(ids(items)).toHaveLength(50);
		expect(pages(sap)).toEqual(['20', '20', '20', '20']);
	});
});
