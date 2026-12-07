import type { IHttpRequestOptions, ILoadOptionsFunctions } from 'n8n-workflow';
import { discoverServices } from '../helpers/DiscoveryService';
import { MAX_PAGES } from '../transport/PaginationHandler';

vi.mock('@n8n/utils/sleep', () => ({
	sleep: vi.fn().mockResolvedValue(undefined),
}));

// Catalog entries without ServiceUrl got a path from the ID, which SAP
// Gateway builds from technical name plus version.
const HOST = 'https://sap.example.test';
const CATALOG = '/sap/opu/odata/IWFND/CATALOGSERVICE;v=2/ServiceCollection';

type Entry = Record<string, string>;

// Several pages: every page but the last carries a __next link to the following one
function editor(catalog: Entry[] | Entry[][] | number | Error, store: Record<string, any> = {}) {
	const requests: string[] = [];
	const queries: string[] = [];
	const pages = Array.isArray(catalog) && Array.isArray(catalog[0]) ? (catalog as Entry[][]) : null;
	const ctx = {
		getCurrentNodeParameter: () => undefined,
		getNodeParameter: (_n: string, _i: number, fallback: unknown) => fallback,
		getCredentials: vi.fn().mockImplementation(async () => {
			if (catalog instanceof Error) throw catalog;
			return { host: HOST, authentication: 'basicAuth', username: 'u', password: 'p' };
		}),
		getNode: () => ({
			id: 'discover',
			name: 'SAP OData',
			type: 'sapOData',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		}),
		getWorkflowStaticData: (scope: string) => (store[scope] ??= {}),
		helpers: {
			httpRequestWithAuthentication: async (_t: string, o: IHttpRequestOptions) => {
				const url = new URL(o.url);
				requests.push(decodeURIComponent(url.pathname));
				queries.push(decodeURIComponent(url.search));
				if (pages) {
					const index = Number(url.searchParams.get('$skiptoken') ?? 0);
					const last = index >= pages.length - 1;
					return {
						d: {
							results: pages[Math.min(index, pages.length - 1)],
							...(last ? {} : { __next: `${HOST}${CATALOG}?$skiptoken=${index + 1}` }),
						},
					};
				}
				if (typeof catalog === 'number') {
					throw Object.assign(new Error(`Request failed with status code ${catalog}`), {
						httpCode: String(catalog),
						response: { status: catalog, headers: {}, data: {} },
					});
				}
				return { d: { results: catalog } };
			},
		},
		logger: { warn: vi.fn(), debug: vi.fn() },
	} as unknown as ILoadOptionsFunctions;
	return { ctx, requests, queries, store };
}

describe('catalog pages', () => {
	it('includes services from the next catalog pages', async () => {
		const { ctx, queries } = editor([
			[{ ID: 'ONE', Title: 'One', ServiceUrl: '/one/' }],
			[{ ID: 'TWO', Title: 'Two', ServiceUrl: '/two/' }],
			[{ ID: 'THREE', Title: 'Three', ServiceUrl: '/three/' }],
		]);
		const services = await discoverServices(ctx);
		expect(services.map((s) => s.id)).toEqual(['ONE', 'TWO', 'THREE']);
		expect(queries).toEqual(['?$orderby=Title asc', '?$skiptoken=1', '?$skiptoken=2']);
		expect(ctx.logger.warn).not.toHaveBeenCalled();
	});

	it('keeps the services read and warns when the catalog pages beyond the page cap', async () => {
		const pages = Array.from({ length: MAX_PAGES + 10 }, (_, i) => [
			{ ID: `S${i}`, Title: `S${i}`, ServiceUrl: `/s${i}/` },
		]);
		const { ctx, requests } = editor(pages);
		const services = await discoverServices(ctx);
		expect(requests).toHaveLength(MAX_PAGES);
		expect(services).toHaveLength(MAX_PAGES);
		expect(ctx.logger.warn).toHaveBeenCalledTimes(1);
		expect(ctx.logger.warn).toHaveBeenCalledWith(
			`SAP OData: the service catalog stopped after ${MAX_PAGES} pages with ${MAX_PAGES} entries; services on later pages are not listed`,
		);
	});
});

describe('catalog paths without ServiceUrl', () => {
	it('builds the path from the title, never from the technical name or the ID', async () => {
		const { ctx, requests } = editor([
			// SAP pattern: technical name with Z prefix, title is the URL name
			{
				ID: 'ZUI_X_0001',
				TechnicalServiceName: 'ZUI_X',
				TechnicalServiceVersion: '0001',
				Title: 'UI_X',
			},
			{
				ID: 'ZMOCK_V2_0002',
				TechnicalServiceName: 'ZZMOCK_V2',
				TechnicalServiceVersion: '0002',
				Title: 'ZMOCK_V2',
			},
			// Namespace: title prefix, then technical name prefix, then the Namespace field, then sap
			{
				ID: 'FOO_0001',
				TechnicalServiceName: '/IWBEP/ZFOO',
				TechnicalServiceVersion: '0001',
				Namespace: 'ignored',
				Title: 'FOO',
			},
			{
				ID: 'BAR_0001',
				TechnicalServiceName: 'ZBAR',
				TechnicalServiceVersion: '1',
				Namespace: '/ZNS/',
				Title: 'BAR',
			},
			{ ID: 'CAT_0001', TechnicalServiceName: '/IWBEP/ZCAT', Title: '/IWFND/CATALOG' },
			{ ID: 'NOTECH_0001', Title: 'NOTECH' },
		]);
		const paths = Object.fromEntries(
			(await discoverServices(ctx)).map((s) => [s.id, s.servicePath]),
		);
		expect(paths).toEqual({
			ZUI_X_0001: '/sap/opu/odata/sap/UI_X/',
			ZMOCK_V2_0002: '/sap/opu/odata/sap/ZMOCK_V2;v=0002/',
			FOO_0001: '/sap/opu/odata/IWBEP/FOO/',
			BAR_0001: '/sap/opu/odata/ZNS/BAR/',
			CAT_0001: '/sap/opu/odata/IWFND/CATALOG/',
			NOTECH_0001: '/sap/opu/odata/sap/NOTECH/',
		});
		expect(requests).toEqual([CATALOG]);
	});

	it.each([
		['https://sap.example.test:44300/sap/opu/odata/sap/UI_X/$metadata', '/sap/opu/odata/sap/UI_X/'],
		['/sap/opu/odata/sap/UI_X/$metadata', '/sap/opu/odata/sap/UI_X/'],
		['/sap/opu/odata/sap/UI_X/%24metadata', '/sap/opu/odata/sap/UI_X/'],
		['/sap/opu/odata/sap/UI_X$metadata', '/sap/opu/odata/sap/UI_X/'],
		['/sap/opu/odata/sap/UI_X;v=0002/$metadata?sap-client=100', '/sap/opu/odata/sap/UI_X;v=0002/'],
		['/sap/opu/odata/sap/UI_X;o=LOCAL/$metadata#frag', '/sap/opu/odata/sap/UI_X;o=LOCAL/'],
		[
			'https://h/sap/opu/odata/sap/UI_X;v=0002;o=SYS/$metadata?x=1',
			'/sap/opu/odata/sap/UI_X;v=0002;o=SYS/',
		],
	])('takes the path of MetadataUrl %s before the title', async (metadataUrl, expected) => {
		const { ctx } = editor([
			{ ID: 'ZUI_X_0001', TechnicalServiceName: 'ZUI_X', Title: 'WRONG', MetadataUrl: metadataUrl },
		]);
		expect((await discoverServices(ctx)).map((s) => s.servicePath)).toEqual([expected]);
	});

	it('falls back to the title when MetadataUrl yields no service path', async () => {
		const { ctx } = editor([
			{ ID: 'A_0001', TechnicalServiceName: 'ZA', Title: 'A', MetadataUrl: '/$metadata' },
			{
				ID: 'B_0001',
				TechnicalServiceName: 'ZB',
				Title: 'B',
				MetadataUrl: '/sap/opu/odata/sap/B/',
			},
		]);
		expect((await discoverServices(ctx)).map((s) => s.servicePath)).toEqual([
			'/sap/opu/odata/sap/A/',
			'/sap/opu/odata/sap/B/',
		]);
	});

	it('drops an entry whose only path source is a title that is no URL name', async () => {
		const { ctx } = editor([
			{ ID: 'D_0001', TechnicalServiceName: 'ZD', Title: 'Sales Order Service' },
			{
				ID: 'E_0001',
				TechnicalServiceName: 'ZE',
				Title: 'Sales Order Service',
				ServiceUrl: '/sap/opu/odata/sap/E/',
			},
			{ ID: 'F_0001', TechnicalServiceName: 'ZF' },
		]);
		expect((await discoverServices(ctx)).map((s) => [s.id, s.servicePath])).toEqual([
			['E_0001', '/sap/opu/odata/sap/E/'],
		]);
	});

	it('keeps ServiceUrl and BaseUrl first and keeps entries without a technical name', async () => {
		const { ctx } = editor([
			{
				ID: 'A_0001',
				TechnicalServiceName: 'A',
				ServiceUrl: 'https://backend:44300/sap/opu/odata/sap/A_EXT',
				MetadataUrl: '/x/$metadata',
				Title: 'T',
			},
			{
				ID: 'B_0001',
				TechnicalServiceName: 'B',
				BaseUrl: '/sap/opu/odata/sap/B_BASE/',
				MetadataUrl: '/x/$metadata',
			},
			{ ID: 'C_0001', ServiceUrl: '/sap/opu/odata/sap/C/' },
			{ ServiceUrl: '/sap/opu/odata/sap/NOID/' },
		]);
		const services = await discoverServices(ctx);
		expect(services.map((s) => [s.id, s.servicePath, s.technicalName, s.title])).toEqual([
			['A_0001', '/sap/opu/odata/sap/A_EXT/', 'A', 'T'],
			['B_0001', '/sap/opu/odata/sap/B_BASE/', 'B', 'B'],
			['C_0001', '/sap/opu/odata/sap/C/', '', 'C_0001'],
		]);
	});
});
