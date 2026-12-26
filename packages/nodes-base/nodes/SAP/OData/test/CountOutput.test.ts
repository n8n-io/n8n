import type { Mock } from 'vitest';
import type { IExecuteFunctions, IHttpRequestOptions, INodeExecutionData } from 'n8n-workflow';
import { SapOData } from '../SapOData.node';
import { sapODataProperties } from '../resources';
import { sapODataApiRequest } from '../transport/SapRequest';
import { MetadataSchemaCache } from '../helpers/MetadataSchema';
import { fetchAllItems } from '../transport/PaginationHandler';

vi.mock(
	'../transport/SapRequest',
	async () => await (await import('./sapRequestMock')).mockSapRequest(),
);

const request = sapODataApiRequest as Mock;

function context(
	version: string,
	operation: string,
	options: Record<string, unknown>,
	extra: Record<string, unknown> = {},
	inputs = 1,
): IExecuteFunctions {
	const all: Record<string, unknown> = {
		resource: 'entity',
		operation,
		servicePath: '/service',
		entitySet: 'Customers',
		entityKey: "'ALFKI'",
		options,
		returnAll: false,
		limit: 2,
		advancedOptions: { odataVersion: version, convertDataTypes: false },
		...extra,
	};
	return {
		getInputData: () => Array.from({ length: inputs }, () => ({ json: {} })),
		getNode: () => ({ id: 'count', name: 'SAP OData', type: 'sapOData', parameters: all }),
		getNodeParameter: (name: string, _index: number, fallback: unknown) =>
			name in all
				? all[name]
				: (sapODataProperties.find((p) => p.name === name)?.default ?? fallback),
		getCredentials: vi
			.fn()
			.mockResolvedValue({ host: 'https://sap.example.com', authentication: 'basicAuth' }),
		continueOnFail: () => false,
	} as unknown as IExecuteFunctions;
}

const jsons = (items: INodeExecutionData[]) => items.map((i) => i.json);
const pairs = (items: INodeExecutionData[]) =>
	items.map((i) => (i.pairedItem as { item: number }).item);
const sentQuery = (call = 0) => request.mock.calls[call][3] as Record<string, unknown>;

beforeEach(() => {
	request.mockReset();
});

describe('count option on Get Many', () => {
	it('puts _count on each entity for V2 and sends $inlinecount=allpages', async () => {
		request.mockResolvedValue({ d: { results: [{ ID: 'A' }, { ID: 'B' }], __count: '42' } });
		const [items] = await new SapOData().execute.call(context('v2', 'getAll', { $count: true }));
		expect(jsons(items)).toEqual([
			{ ID: 'A', _count: 42 },
			{ ID: 'B', _count: 42 },
		]);
		expect(pairs(items)).toEqual([0, 0]);
		expect(sentQuery()).toMatchObject({ $inlinecount: 'allpages', $top: 2 });
		expect(sentQuery()).not.toHaveProperty('$count');
	});

	it('reads @odata.count for V4 and sends $count=true', async () => {
		request.mockResolvedValue({ '@odata.context': 'x', '@odata.count': 12, value: [{ ID: 'A' }] });
		const [items] = await new SapOData().execute.call(context('v4', 'getAll', { count: true }));
		expect(jsons(items)).toEqual([{ ID: 'A', _count: 12 }]);
		expect(sentQuery()).toMatchObject({ $count: true });
	});

	it('reads the count by the shape of the answer when the version is wrong', async () => {
		request.mockResolvedValue({ '@odata.count': 12, value: [{ ID: 'A' }] });
		const [items] = await new SapOData().execute.call(context('v2', 'getAll', { $count: true }));
		expect(jsons(items)).toEqual([{ ID: 'A', _count: 12 }]);
	});

	it('fails Return All when a later page has an empty body', async () => {
		request
			.mockResolvedValueOnce({ d: { results: [{ ID: 'A' }], __next: 'https://sap.example.com/2' } })
			.mockResolvedValueOnce('');
		await expect(
			new SapOData().execute.call(context('v2', 'getAll', {}, { returnAll: true })),
		).rejects.toThrow('page without OData content');
	});

	it('returns no item and no count without entities', async () => {
		request.mockResolvedValue({ d: { results: [], __count: '0' } });
		const [zero] = await new SapOData().execute.call(context('v2', 'getAll', { $count: true }));
		expect(jsons(zero)).toEqual([]);

		request.mockResolvedValue({ value: [] });
		const [empty] = await new SapOData().execute.call(context('v4', 'getAll', { $count: true }));
		expect(jsons(empty)).toEqual([]);
	});

	it('sets _count to null when the server reports no count', async () => {
		request.mockResolvedValue({ value: [{ ID: 'A' }] });
		const [items] = await new SapOData().execute.call(context('v4', 'getAll', { $count: true }));
		expect(jsons(items)).toEqual([{ ID: 'A', _count: null }]);
	});

	it.each(['42xyz', '-1', '1.5', 'NaN', Number.MAX_SAFE_INTEGER + 2, -3, 2.5, true])(
		'treats an invalid server count %p as missing',
		async (raw) => {
			request.mockResolvedValue({ '@odata.count': raw, value: [{ ID: 'A' }] });
			const [items] = await new SapOData().execute.call(context('v4', 'getAll', { $count: true }));
			expect(jsons(items)).toEqual([{ ID: 'A', _count: null }]);
		},
	);

	it('adds no _count without the option and never sends $count=false', async () => {
		request.mockResolvedValue({ d: { results: [{ ID: 'A' }], __count: '42' } });
		const [off] = await new SapOData().execute.call(context('v2', 'getAll', {}));
		expect(jsons(off)).toEqual([{ ID: 'A' }]);
		const [explicitOff] = await new SapOData().execute.call(
			context('v4', 'getAll', { $count: false }),
		);
		expect(jsons(explicitOff)).toEqual([{ ID: 'A' }]);
		expect(sentQuery(1)).not.toHaveProperty('$count');
		expect(sentQuery(1)).not.toHaveProperty('$inlinecount');
	});

	it.each(['true', 'TRUE', ' true '])(
		'accepts the string %j from an expression as the count option',
		async (value) => {
			request.mockResolvedValue({ d: { results: [{ ID: 'A' }], __count: '42' } });
			const [items] = await new SapOData().execute.call(context('v2', 'getAll', { $count: value }));
			expect(jsons(items)).toEqual([{ ID: 'A', _count: 42 }]);
			expect(sentQuery()).toMatchObject({ $inlinecount: 'allpages' });
		},
	);

	it.each(['false', '', 'yes'])('treats the string %j as no count option', async (value) => {
		request.mockResolvedValue({ value: [{ ID: 'A' }] });
		const [items] = await new SapOData().execute.call(context('v4', 'getAll', { $count: value }));
		expect(jsons(items)).toEqual([{ ID: 'A' }]);
		expect(sentQuery()).not.toHaveProperty('$count');
	});

	it('does not treat $apply with $count as the count option', async () => {
		request.mockResolvedValue({ value: [{ Total: 5 }] });
		const [items] = await new SapOData().execute.call(
			context('v4', 'getAll', { $apply: 'aggregate($count as Total)' }),
		);
		expect(jsons(items)).toEqual([{ Total: 5 }]);
		expect(sentQuery()).toEqual({ $apply: 'aggregate($count as Total)', $top: 2 });
	});

	it('strips the option on Get and adds no count there', async () => {
		request.mockResolvedValue({ d: { ID: 'ALFKI', __count: '1' } });
		const [items] = await new SapOData().execute.call(context('v2', 'get', { $count: true }));
		expect(jsons(items)).toEqual([{ ID: 'ALFKI', __count: '1' }]);
		expect(sentQuery()).not.toHaveProperty('$count');
		expect(sentQuery()).not.toHaveProperty('$inlinecount');
	});

	it('puts the count of its own input item on each entity', async () => {
		request
			.mockResolvedValueOnce({ d: { results: [{ ID: 'A' }], __count: '7' } })
			.mockResolvedValueOnce({ d: { results: [{ ID: 'B' }, { ID: 'C' }], __count: '9' } });
		const [items] = await new SapOData().execute.call(
			context('v2', 'getAll', { $count: true }, {}, 2),
		);
		expect(jsons(items).map((j) => `${j.ID}:${j._count}`)).toEqual(['A:7', 'B:9', 'C:9']);
		expect(pairs(items)).toEqual([0, 1, 1]);
	});
});

describe('Include Metrics', () => {
	it('is no longer offered, and a value stored in a workflow adds no _metrics item', async () => {
		const advanced = sapODataProperties.find((p) => p.name === 'advancedOptions');
		const names = (advanced?.options ?? []).map((option) => (option as { name: string }).name);
		expect(names).not.toContain('includeMetrics');

		request.mockResolvedValue({ d: { results: [{ ID: 'A' }] } });
		const [items] = await new SapOData().execute.call(
			context(
				'v2',
				'getAll',
				{},
				{ advancedOptions: { odataVersion: 'v2', convertDataTypes: false, includeMetrics: true } },
			),
		);
		expect(jsons(items)).toEqual([{ ID: 'A' }]);
	});
});

describe('count with Return All', () => {
	// Minimal transport: two pages on one V4 service, count only on the first page
	function transport(sap: { requests: string[] }) {
		return async (options: IHttpRequestOptions) => {
			const url = new URL(options.url);
			sap.requests.push(`${url.pathname}${url.search}`);
			if (url.pathname.endsWith('/$metadata'))
				return '<edmx:Edmx xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx" Version="4.0"/>';
			if (url.search.includes('skiptoken')) return { value: [{ ID: 'C' }] };
			return {
				'@odata.count': 3,
				value: [{ ID: 'A' }, { ID: 'B' }],
				'@odata.nextLink': 'Customers?$skiptoken=2',
			};
		};
	}

	it('takes the count from the first page across all pages', async () => {
		const sap = { requests: [] as string[] };
		const data: Record<string, any> = {};
		const all: Record<string, unknown> = {
			resource: 'entity',
			operation: 'getAll',
			servicePath: '/odata/v4/zb/',
			entitySet: 'Customers',
			options: { $count: true },
			returnAll: true,
			advancedOptions: { odataVersion: 'v4', convertDataTypes: false },
			authentication: 'sapODataApi',
		};
		const ctx = {
			getInputData: () => [{ json: {} }],
			getNode: () => ({
				id: 'ra',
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
				host: 'https://sap.example.test',
				authentication: 'basicAuth',
				username: 'u',
			}),
			getWorkflowStaticData: (scope: string) => (data[scope] ??= {}),
			continueOnFail: () => false,
			helpers: {
				httpRequestWithAuthentication: async (_t: string, o: IHttpRequestOptions) =>
					await transport(sap)(o),
			},
			logger: { warn: vi.fn(), debug: vi.fn() },
		} as unknown as IExecuteFunctions;
		MetadataSchemaCache.clear();
		// This test pages through the real transport and its HTTP helper
		const actual = await vi.importActual<{ sapODataApiRequest: typeof sapODataApiRequest }>(
			'../transport/SapRequest',
		);
		request.mockImplementation(actual.sapODataApiRequest);
		const [items] = await new SapOData().execute.call(ctx);
		expect(jsons(items)).toEqual([
			{ ID: 'A', _count: 3 },
			{ ID: 'B', _count: 3 },
			{ ID: 'C', _count: 3 },
		]);
		expect(sap.requests.filter((r) => r.includes('Customers'))).toEqual([
			'/odata/v4/zb/Customers?$count=true',
			'/odata/v4/zb/Customers?$skiptoken=2',
		]);
	});
});

describe('fetchAllItems onPage', () => {
	it('reports every raw page in order and keeps the array result', async () => {
		const pages = [
			{ value: [{ ID: '1' }], '@odata.nextLink': 'Products?$skip=1', '@odata.count': 2 },
			{ value: [{ ID: '2' }] },
		];
		const requestFn = vi.fn().mockResolvedValueOnce(pages[0]).mockResolvedValueOnce(pages[1]);
		const onPage = vi.fn();
		const result = await fetchAllItems(requestFn, { onPage });
		expect(result).toEqual([{ ID: '1' }, { ID: '2' }]);
		expect(onPage.mock.calls).toEqual([
			[pages[0], 1],
			[pages[1], 2],
		]);
	});

	it('still reports the first page when maxItems cuts it', async () => {
		const page = {
			value: Array(10).fill({ ID: '1' }),
			'@odata.nextLink': 'Products?$skip=10',
			'@odata.count': 99,
		};
		const onPage = vi.fn();
		const result = await fetchAllItems(vi.fn().mockResolvedValueOnce(page), {
			maxItems: 5,
			onPage,
		});
		expect((result as any).data).toHaveLength(5);
		expect(onPage).toHaveBeenCalledWith(page, 1);
	});
});
