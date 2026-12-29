import type { IHttpRequestOptions, ILoadOptionsFunctions } from 'n8n-workflow';
import { sapODataListSearch } from '../methods/listSearch';
import { CacheManager } from '../helpers/CacheManager';

vi.mock('@n8n/utils/sleep', () => ({
	sleep: vi.fn().mockResolvedValue(undefined),
}));

// The "From List" search never shows a guessed list of services: an
// unreadable catalog fails with its reason, an empty catalog fails with a
// hint instead of offering a row with an empty value.
const HOST = 'https://sap.example.test';

type Entry = Record<string, string>;

function editor(catalog: Entry[] | number | Error, store: Record<string, any> = {}, host = HOST) {
	const requests: string[] = [];
	const ctx = {
		getCurrentNodeParameter: () => undefined,
		getNodeParameter: (_n: string, _i: number, fallback: unknown) => fallback,
		getCredentials: vi.fn().mockImplementation(async () => {
			if (catalog instanceof Error) throw catalog;
			return { host, authentication: 'basicAuth', username: 'u', password: 'p' };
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
	return { ctx, requests, store };
}

const search = async (ctx: ILoadOptionsFunctions, filter?: string) =>
	(await sapODataListSearch.servicePathSearch.call(ctx, filter)).results;

describe('"From List" search of the service path', () => {
	beforeEach(() => CacheManager.clearAllCache());

	it.each([
		[403, /HTTP 403.*may not read the catalog service/],
		[404, /HTTP 404.*not active/],
	])(
		'fails with the reason when the catalog answers %i, no fallback list',
		async (status, reason) => {
			const { ctx } = editor(status);
			await expect(search(ctx)).rejects.toThrow(reason);
			await expect(search(ctx)).rejects.toThrow(/"By Path" mode/);
		},
	);

	it('fails with a hint for an empty catalog instead of offering a selectable row', async () => {
		const { ctx } = editor([]);
		const error = (await search(ctx).catch((e: Error) => e)) as Error;
		expect(error.message).toBe(
			'No services found in the SAP catalog. Enter the service path in "By Path" mode.',
		);
	});

	it('shows no warning for a catalog, also when the filter matches nothing', async () => {
		const { ctx } = editor([
			{
				ID: 'ZMOCK_SRV_0001',
				TechnicalServiceName: 'ZMOCK_SRV',
				ServiceUrl: '/sap/opu/odata/sap/ZMOCK_SRV/',
				Title: 'Mock',
			},
		]);
		const all = await search(ctx);
		expect(all).toEqual([
			{
				name: 'Mock (ZMOCK_SRV)',
				value: '/sap/opu/odata/sap/ZMOCK_SRV/',
				url: `${HOST}/sap/opu/odata/sap/ZMOCK_SRV/`,
			},
		]);
		expect(await search(ctx, 'nothing')).toEqual([]);
	});

	it('fails with the hint when no catalog entry yields a service path', async () => {
		const { ctx } = editor([
			{ ID: 'D_0001', TechnicalServiceName: 'ZD', Title: 'Sales Order Service' },
		]);
		await expect(search(ctx)).rejects.toThrow(/^No services found in the SAP catalog/);
	});

	it('lists an entry without technical name under its title, also when filtering', async () => {
		const { ctx } = editor([
			{ ID: 'C_0001', Title: 'C_SRV', ServiceUrl: '/sap/opu/odata/sap/C_SRV/' },
			{
				ID: 'API_B_0001',
				TechnicalServiceName: 'API_B',
				ServiceUrl: '/sap/opu/odata/sap/API_B/',
				Title: 'B',
			},
		]);
		expect((await search(ctx)).map((r) => r.name)).toEqual(['B (API_B)', 'C_SRV']);
		expect((await search(ctx, 'c_srv')).map((r) => r.value)).toEqual(['/sap/opu/odata/sap/C_SRV/']);
	});

	it('does not reorder the cached catalog when sorting the results', async () => {
		const store: Record<string, any> = {};
		const { ctx } = editor(
			[
				{
					ID: 'Z_A_0001',
					TechnicalServiceName: 'Z_A',
					ServiceUrl: '/sap/opu/odata/sap/Z_A/',
					Title: 'A',
				},
				{
					ID: 'API_B_0001',
					TechnicalServiceName: 'API_B',
					ServiceUrl: '/sap/opu/odata/sap/API_B/',
					Title: 'B',
				},
			],
			store,
		);
		expect((await search(ctx)).map((r) => r.value)).toEqual([
			'/sap/opu/odata/sap/API_B/',
			'/sap/opu/odata/sap/Z_A/',
		]);
		const cached = await CacheManager.getServiceCatalog(ctx);
		expect(cached?.map((s) => s.technicalName)).toEqual(['Z_A', 'API_B']);
	});

	it('serves the next dropdown request of the same connection from memory', async () => {
		const catalog = [
			{ ID: 'A_0001', TechnicalServiceName: 'A', ServiceUrl: '/sap/opu/odata/sap/A/' },
		];
		const first = editor(catalog);
		await search(first.ctx);
		// n8n creates a fresh context per dropdown request and persists no static data
		const second = editor(catalog);
		expect((await search(second.ctx)).map((r) => r.value)).toEqual(['/sap/opu/odata/sap/A/']);
		expect(first.requests).toHaveLength(1);
		expect(second.requests).toHaveLength(0);
	});

	it('fetches the catalog again after the cache expired or was cleared', async () => {
		const catalog = [
			{ ID: 'A_0001', TechnicalServiceName: 'A', ServiceUrl: '/sap/opu/odata/sap/A/' },
		];
		vi.useFakeTimers();
		try {
			const { ctx, requests } = editor(catalog);
			await search(ctx);
			vi.advanceTimersByTime(5 * 60 * 1000 + 1);
			await search(ctx);
			expect(requests).toHaveLength(2);
			CacheManager.clearAllCache();
			await search(ctx);
			expect(requests).toHaveLength(3);
		} finally {
			vi.useRealTimers();
		}
	});

	it('fails with a sanitized reason when discovery fails outright', async () => {
		const { ctx } = editor(new Error('connect ECONNREFUSED 127.0.0.1:44300 token=abc'));
		const error = (await search(ctx).catch((e: Error) => e)) as Error;
		expect(error).toBeInstanceOf(Error);
		// n8n maps ECONNREFUSED to its own wording inside NodeOperationError; the
		// point here is that nothing from the raw error leaks
		expect(error.message).toMatch(/refused the connection|could not be read/);
		expect(error.message).not.toContain('abc');
		expect(error.message).not.toContain('127.0.0.1');
	});

	describe('with a path prefix on the host', () => {
		const GATEWAY = 'https://sandbox.example.test/s4hanacloud';

		it.each([GATEWAY, `${GATEWAY}/`])(
			'drops the prefix from catalog URLs a gateway rewrote to its own address, host %s',
			async (host) => {
				const { ctx } = editor(
					[
						{
							ID: 'API_BP_0001',
							TechnicalServiceName: 'API_BP',
							ServiceUrl: `${GATEWAY}/sap/opu/odata/sap/API_BP`,
						},
						{
							ID: 'API_MD_0001',
							TechnicalServiceName: 'API_MD',
							MetadataUrl: `${GATEWAY}/sap/opu/odata/sap/API_MD/$metadata`,
						},
						{
							ID: 'Z_B_0001',
							TechnicalServiceName: 'Z_B',
							ServiceUrl: `${GATEWAY}x/Z_B/`,
						},
					],
					{},
					host,
				);
				expect((await search(ctx)).map((r) => r.value)).toEqual([
					'/sap/opu/odata/sap/API_BP/',
					'/sap/opu/odata/sap/API_MD/',
					'/s4hanacloudx/Z_B/',
				]);
				expect((await search(ctx, 's4hanacloud')).map((r) => r.value)).toEqual([
					'/s4hanacloudx/Z_B/',
				]);
			},
		);

		it('links a picked service with the prefix once', async () => {
			const { ctx } = editor(
				[
					{
						ID: 'API_BP_0001',
						TechnicalServiceName: 'API_BP',
						ServiceUrl: `${GATEWAY}/sap/opu/odata/sap/API_BP/`,
					},
				],
				{},
				GATEWAY,
			);
			expect((await search(ctx))[0].url).toBe(`${GATEWAY}/sap/opu/odata/sap/API_BP/`);
		});

		it('keeps SAP paths that start with the prefix segment behind a proxy that removes it', async () => {
			const { ctx } = editor(
				[
					{
						ID: 'Z_ABS_0001',
						TechnicalServiceName: 'Z_ABS',
						ServiceUrl: 'https://sap-backend.example.test:44300/sap/opu/odata/sap/Z_ABS/',
					},
					{
						ID: 'Z_OWN_0001',
						TechnicalServiceName: 'Z_OWN',
						ServiceUrl: 'https://proxy.example.test/sap/opu/odata/sap/Z_OWN/',
					},
					{
						ID: 'Z_REL_0001',
						TechnicalServiceName: 'Z_REL',
						ServiceUrl: '/sap/opu/odata/sap/Z_REL/',
					},
					{ ID: 'Z_TTL_0001', Title: 'Z_TTL' },
				],
				{},
				'https://proxy.example.test/sap',
			);
			expect((await search(ctx)).map((r) => r.value)).toEqual([
				'/sap/opu/odata/sap/Z_TTL/',
				'/sap/opu/odata/sap/Z_ABS/',
				'/sap/opu/odata/sap/Z_OWN/',
				'/sap/opu/odata/sap/Z_REL/',
			]);
		});

		it('keeps a catalog URL that is the prefix alone', async () => {
			const { ctx } = editor(
				[{ ID: 'ROOT_0001', TechnicalServiceName: 'ROOT', ServiceUrl: `${GATEWAY}/` }],
				{},
				GATEWAY,
			);
			expect((await search(ctx)).map((r) => r.value)).toEqual(['/s4hanacloud/']);
		});
	});
});
