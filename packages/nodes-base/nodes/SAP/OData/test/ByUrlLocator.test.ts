import type { Mock } from 'vitest';
import type { IExecuteFunctions } from 'n8n-workflow';
import { SapOData } from '../SapOData.node';
import { sapODataProperties } from '../resources';
import { sapODataApiRequest } from '../transport/SapRequest';

vi.mock(
	'../transport/SapRequest',
	async () => await (await import('./sapRequestMock')).mockSapRequest(),
);

const request = sapODataApiRequest as Mock;
const HOST = 'https://sap.example.com';
const SERVICE = '/sap/opu/odata/sap/API_BUSINESS_PARTNER';

function context(parameters: Record<string, unknown>, continueOnFail = false) {
	const all: Record<string, unknown> = {
		resource: 'entity',
		operation: 'get',
		servicePath: `${SERVICE}/`,
		entitySet: 'Customers',
		entityKey: "'ALFKI'",
		options: {},
		returnAll: false,
		limit: 1,
		advancedOptions: { odataVersion: 'v2', convertDataTypes: false },
		...parameters,
	};
	const logger = { warn: vi.fn(), debug: vi.fn() };
	const ctx = {
		getInputData: () => [{ json: {} }],
		getNode: () => ({ id: 'byurl', name: 'SAP OData', type: 'sapOData', parameters: all }),
		getNodeParameter: (name: string, _index: number, fallback: unknown) =>
			name in all
				? all[name]
				: (sapODataProperties.find((p) => p.name === name)?.default ?? fallback),
		getCredentials: vi.fn().mockResolvedValue({ host: HOST, authentication: 'basicAuth' }),
		continueOnFail: () => continueOnFail,
		logger,
	} as unknown as IExecuteFunctions;
	return { ctx, logger };
}

// A key with digits asks for $metadata first; these tests look at the entity requests
const resources = () =>
	request.mock.calls
		.filter(([, resource]) => resource !== '/$metadata')
		.map(([method, resource]) => `${method} ${resource}`);

beforeEach(() => {
	request.mockReset();
	request.mockResolvedValue({ d: { ID: 'ALFKI', CompanyName: 'Alfreds Futterkiste' } });
});

describe('Entity Set "By URL" (S-18)', () => {
	it('extracts the entity set from the URL and requests the configured service', async () => {
		const { ctx, logger } = context({
			operation: 'getAll',
			entitySet: { mode: 'url', value: `${HOST}${SERVICE}/Customers?$top=1` },
		});
		const [items] = await new SapOData().execute.call(ctx);
		expect(resources()).toEqual(['GET /Customers']);
		expect(items[0].json.ID).toBe('ALFKI');
		expect(logger.warn).not.toHaveBeenCalled();
	});

	it('accepts an already extracted value in url mode', async () => {
		const { ctx } = context({
			operation: 'getAll',
			entitySet: { mode: 'url', value: 'Customers' },
		});
		await new SapOData().execute.call(ctx);
		expect(resources()).toEqual(['GET /Customers']);
	});

	it('warns about a foreign host and still requests the credential host', async () => {
		const { ctx, logger } = context({
			operation: 'getAll',
			entitySet: { mode: 'url', value: `https://backend.internal${SERVICE}/Customers` },
		});
		await new SapOData().execute.call(ctx);
		expect(resources()).toEqual(['GET /Customers']);
		expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('https://backend.internal'));
	});
});

describe('Entity "By URL"', () => {
	it.each([
		[`${HOST}${SERVICE}/Customers('ALFKI')`, "GET /Customers('ALFKI')"],
		[`${HOST}${SERVICE}/Customers(%27ALFKI%27)?$select=ID`, "GET /Customers('ALFKI')"],
		[`${HOST}${SERVICE}/Customers('ZZ%3F%26')`, "GET /Customers('ZZ%3F%26')"],
		[`${HOST}${SERVICE}/Customers('ZZ%252F')`, "GET /Customers('ZZ%252F')"],
		[`${HOST}${SERVICE}/Customers('A(1)')`, "GET /Customers('A(1)')"],
		[
			`${HOST}${SERVICE}/Items(OrderID=10248,ProductID=11)`,
			'GET /Items(OrderID=10248,ProductID=11)',
		],
		// A date-time key with offset, percent-encoded in the URL, decoded once and sent with %2B
		[
			`${HOST}${SERVICE}/Items(OrderID=10248,ValidTo=2024-01-01T10%3A00%3A00%2B01%3A00)`,
			'GET /Items(OrderID=10248,ValidTo=2024-01-01T10:00:00%2B01:00)',
		],
		[
			`${HOST}${SERVICE}/Items(OrderID=10248,ValidTo=9999-12-31)`,
			'GET /Items(OrderID=10248,ValidTo=9999-12-31)',
		],
	])('%s → %s', async (url, expected) => {
		const { ctx } = context({
			entitySet: url.includes('/Items(') ? 'Items' : 'Customers',
			entityKey: { mode: 'url', value: url },
		});
		await new SapOData().execute.call(ctx);
		expect(resources()).toEqual([expected]);
	});

	it('keeps By ID behaviour for the id mode and legacy strings', async () => {
		await new SapOData().execute.call(context({ entityKey: { mode: 'id', value: "'ALFKI'" } }).ctx);
		await new SapOData().execute.call(context({ entityKey: "'ALFKI'" }).ctx);
		expect(resources()).toEqual(["GET /Customers('ALFKI')", "GET /Customers('ALFKI')"]);
	});

	it.each([
		[`${HOST}${SERVICE}/Customers`, 'contains no entity key'],
		[
			`${HOST}${SERVICE}/Suppliers('1000')`,
			'The entity URL names entity set Suppliers, but Entity Set is Customers',
		],
		[`${HOST}${SERVICE}/Customers('A')/Orders`, 'contains no entity key'],
		[`${HOST}${SERVICE}/Customers('ZZ%E0')`, 'invalid percent-encoding'],
		[
			`${HOST}${SERVICE}/Items(OrderID=10248,ValidTo=2024-01-01%2Fx)`,
			'Invalid composite key value',
		],
		['not a url', 'Invalid simple key format'], // not a URL: treated as a plain key value
	])('rejects %s before any request', async (url, message) => {
		const { ctx } = context(
			{
				entitySet: url.includes('/Items(') ? 'Items' : 'Customers',
				entityKey: { mode: 'url', value: url },
			},
			true,
		);
		const [items] = await new SapOData().execute.call(ctx);
		expect(request).not.toHaveBeenCalled();
		expect(String(items[0].json.error)).toContain(message);
	});

	// A write goes to the credential host only, so a URL for another host stops it
	it.each([
		['delete', {}],
		['update', { data: '{"CompanyName":"x"}' }],
	])(
		'stops a %s whose entity URL names another host before any request',
		async (operation, extra) => {
			const { ctx } = context(
				{
					operation,
					entityKey: {
						mode: 'url',
						value: `https://backend.internal${SERVICE}/Customers('ALFKI')`,
					},
					...extra,
				},
				true,
			);
			const [items] = await new SapOData().execute.call(ctx);
			expect(request).not.toHaveBeenCalled();
			expect(String(items[0].json.error)).toContain(
				`The entity URL names host https://backend.internal, but the credential host is ${HOST}`,
			);
		},
	);
});
