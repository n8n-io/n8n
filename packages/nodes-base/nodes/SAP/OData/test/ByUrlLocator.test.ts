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

	it('refuses a navigation URL in Get Many', async () => {
		const { ctx } = context(
			{
				operation: 'getAll',
				entitySet: { mode: 'url', value: `${HOST}${SERVICE}/Customers('A')/Orders` },
			},
			true,
		);
		const [items] = await new SapOData().execute.call(ctx);
		expect(request).not.toHaveBeenCalled();
		expect(String(items[0].json.error)).toContain('navigation path is not supported');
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
		[`${HOST}${SERVICE}/Customers('A')/Orders`, 'navigation path is not supported'],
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
		[
			'create',
			{
				entitySet: { mode: 'url', value: `https://backend.internal${SERVICE}/Customers` },
				data: '{}',
			},
		],
		[
			'update',
			{
				entitySet: { mode: 'url', value: `https://backend.internal${SERVICE}/Customers` },
				entityKey: { mode: 'id', value: "'ALFKI'" },
				data: '{"CompanyName":"x"}',
			},
		],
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

// The key or entity set alone would address a record of the selected service, not the one the URL names
describe('"By URL" in another service or client', () => {
	const OTHER = '/sap/opu/odata/sap/ZZ_OTHER_SRV';

	it.each([
		['get', { entityKey: { mode: 'url', value: `${HOST}${OTHER}/Customers('ALFKI')` } }],
		[
			'update',
			{
				entityKey: { mode: 'url', value: `${HOST}${OTHER}/Customers('ALFKI')` },
				data: '{"CompanyName":"x"}',
			},
		],
		['delete', { entityKey: { mode: 'url', value: `${HOST}${OTHER}/Customers('ALFKI')` } }],
		['getAll', { entitySet: { mode: 'url', value: `${HOST}${OTHER}/Customers` } }],
		['create', { entitySet: { mode: 'url', value: `${HOST}${OTHER}/Customers` }, data: '{}' }],
	])('stops a %s whose URL names another service before any request', async (operation, extra) => {
		const { ctx } = context({ operation, ...extra }, true);
		const [items] = await new SapOData().execute.call(ctx);
		expect(request).not.toHaveBeenCalled();
		expect(String(items[0].json.error)).toContain(
			`The entity URL names service ${OTHER}, but the request goes to ${SERVICE}`,
		);
	});

	it.each([
		// API Business Hub sandbox: a path prefix in front of the service
		`https://sandbox.api.sap.com/s4hanacloud${SERVICE}/Customers('ALFKI')`,
		`${HOST}${SERVICE.toLowerCase()}/Customers('ALFKI')`,
		`${HOST}${SERVICE}/Customers('ALFKI')?sap-client=100`,
		// An empty value names no client
		`${HOST}${SERVICE}/Customers('ALFKI')?sap-client=`,
		`${HOST}${SERVICE};v=0001/Customers('ALFKI')`,
	])('accepts the selected service in %s', async (url) => {
		const { ctx } = context({ entityKey: { mode: 'url', value: url } });
		(ctx.getCredentials as Mock).mockResolvedValue({
			host: HOST,
			authentication: 'basicAuth',
			sapClient: '100',
		});
		await new SapOData().execute.call(ctx);
		expect(resources()).toEqual(["GET /Customers('ALFKI')"]);
	});

	it.each([
		// A URL with no service at all
		`${HOST}/sap/opu/odata/sap/Customers('ALFKI')`,
		// Another host: the path must still end with the service
		"https://proxy.internal/gw/sap/opu/odata/sap/ZZ_OTHER_SRV/Customers('ALFKI')",
		"https://proxy.internal/gwsap/opu/odata/sap/API_BUSINESS_PARTNER/Customers('ALFKI')",
		"https://proxy.internal/sap/opu/odata/sap/ZZ_API_BUSINESS_PARTNER/Customers('ALFKI')",
		// Same host, but another path prefix in front of the service
		`${HOST}/prd${SERVICE}/Customers('ALFKI')`,
		// A system alias on one side only names another backend system
		`${HOST}${SERVICE};o=LOCAL/Customers('ALFKI')`,
	])('refuses %s, which does not name the selected service', async (url) => {
		const { ctx } = context({ entityKey: { mode: 'url', value: url } }, true);
		const [items] = await new SapOData().execute.call(ctx);
		expect(request).not.toHaveBeenCalled();
		expect(String(items[0].json.error)).toContain(`but the request goes to ${SERVICE}`);
	});

	it('reads from another host when the URL ends with the selected service', async () => {
		const { ctx, logger } = context({
			entityKey: { mode: 'url', value: `https://proxy.internal/gw${SERVICE}/Customers('ALFKI')` },
		});
		await new SapOData().execute.call(ctx);
		expect(resources()).toEqual(["GET /Customers('ALFKI')"]);
		expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('https://proxy.internal'));
	});

	it('checks the service of each item', async () => {
		const { ctx } = context(
			{ entityKey: { mode: 'url', value: `${HOST}${SERVICE}/Customers('ALFKI')` } },
			true,
		);
		const services = [`${SERVICE}/`, '/sap/opu/odata/sap/ZZ_OTHER_SRV/'];
		const original = ctx.getNodeParameter.bind(ctx);
		Object.assign(ctx, {
			getInputData: () => [{ json: {} }, { json: {} }],
			getNodeParameter: (name: string, index: number, fallback: unknown) =>
				name === 'servicePath' ? services[index] : original(name, index, fallback),
		});
		const [items] = await new SapOData().execute.call(ctx);
		expect(resources()).toEqual(["GET /Customers('ALFKI')"]);
		expect(items[1].json.error).toContain(
			'The entity URL names service /sap/opu/odata/sap/API_BUSINESS_PARTNER, but the request goes to /sap/opu/odata/sap/ZZ_OTHER_SRV',
		);
	});

	it('does not accept a service that only ends like the selected one', async () => {
		const { ctx } = context(
			{
				entityKey: {
					mode: 'url',
					value: `${HOST}/sap/opu/odata/sap/ZZ_API_BUSINESS_PARTNER/Customers('ALFKI')`,
				},
			},
			true,
		);
		const [items] = await new SapOData().execute.call(ctx);
		expect(request).not.toHaveBeenCalled();
		expect(String(items[0].json.error)).toContain('but the request goes to');
	});

	it.each([
		['update', { data: '{"CompanyName":"x"}' }],
		['getAll', { entitySet: { mode: 'url', value: `${HOST}${SERVICE}/Customers?sap-client=200` } }],
	])('stops a %s whose URL names another SAP client', async (operation, extra) => {
		const { ctx } = context(
			{
				operation,
				entityKey: { mode: 'url', value: `${HOST}${SERVICE}/Customers('ALFKI')?sap-client=200` },
				...extra,
			},
			true,
		);
		(ctx.getCredentials as Mock).mockResolvedValue({
			host: HOST,
			authentication: 'basicAuth',
			sapClient: '100',
		});
		const [items] = await new SapOData().execute.call(ctx);
		expect(request).not.toHaveBeenCalled();
		expect(String(items[0].json.error)).toContain(
			'The entity URL names SAP client 200, but the credential uses client 100',
		);
	});
});

describe('"By URL" with a client and no client in the credential', () => {
	const url = `${HOST}${SERVICE}/Customers('ALFKI')?SAP-CLIENT=200`;

	it('stops a write', async () => {
		const { ctx } = context({ operation: 'delete', entityKey: { mode: 'url', value: url } }, true);
		const [items] = await new SapOData().execute.call(ctx);
		expect(request).not.toHaveBeenCalled();
		expect(String(items[0].json.error)).toContain(
			'The entity URL names SAP client 200, but the credential sets no client',
		);
	});

	it('only logs a read', async () => {
		const { ctx, logger } = context({ entityKey: { mode: 'url', value: url } });
		await new SapOData().execute.call(ctx);
		expect(resources()).toEqual(["GET /Customers('ALFKI')"]);
		expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('SAP client 200'));
	});
});

describe('"By URL" with a path in the credential host', () => {
	it.each([
		[`${HOST}/prefix${SERVICE}/Customers('ALFKI')`, undefined],
		[`${HOST}${SERVICE}/Customers('ALFKI')`, `but the request goes to /prefix${SERVICE}`],
	])('%s', async (url, error) => {
		const { ctx } = context({ entityKey: { mode: 'url', value: url } }, true);
		(ctx.getCredentials as Mock).mockResolvedValue({
			host: `${HOST}/prefix`,
			authentication: 'basicAuth',
		});
		const [items] = await new SapOData().execute.call(ctx);
		if (error) expect(String(items[0].json.error)).toContain(error);
		else expect(resources()).toEqual(["GET /Customers('ALFKI')"]);
	});

	// The host path is part of the path the request goes to, also for a URL of another host
	it.each([
		["https://proxy.internal/gw/sap/opu/odata/sap/ZSRV/Customers('ALFKI')", undefined],
		[
			"https://proxy.internal/sap/opu/odata/zns/ZSRV/Customers('ALFKI')",
			'but the request goes to /sap/opu/odata/sap/ZSRV',
		],
	])('%s on another host', async (url, error) => {
		const { ctx } = context(
			{ servicePath: '/ZSRV/', entityKey: { mode: 'url', value: url } },
			true,
		);
		(ctx.getCredentials as Mock).mockResolvedValue({
			host: `${HOST}/sap/opu/odata/sap`,
			authentication: 'basicAuth',
		});
		const [items] = await new SapOData().execute.call(ctx);
		if (error) {
			expect(request).not.toHaveBeenCalled();
			expect(String(items[0].json.error)).toContain(error);
		} else expect(resources()).toEqual(["GET /Customers('ALFKI')"]);
	});
});

describe('"By URL" with a credential that cannot be used', () => {
	const entityKey = { mode: 'url', value: `${HOST}/sap/opu/odata/sap/ZZ_OTHER_SRV/Customers('1')` };

	// Get Many reads the entity set before anything else loads the credentials
	it('reports the credential error, not a service mismatch', async () => {
		const { ctx } = context(
			{
				operation: 'getAll',
				entitySet: { mode: 'url', value: `${HOST}/sap/opu/odata/sap/ZZ_OTHER_SRV/Customers` },
			},
			true,
		);
		(ctx.getCredentials as Mock).mockRejectedValue(new Error('No credentials'));
		const [items] = await new SapOData().execute.call(ctx);
		expect(request).not.toHaveBeenCalled();
		expect(String(items[0].json.error)).toContain('No credentials');
	});

	it('reports a credential host without a scheme as By ID does', async () => {
		const { ctx } = context({ entityKey }, true);
		(ctx.getCredentials as Mock).mockResolvedValue({
			host: 'sap.example.com',
			authentication: 'basicAuth',
		});
		const [items] = await new SapOData().execute.call(ctx);
		expect(request).not.toHaveBeenCalled();
		expect(String(items[0].json.error)).toContain('Invalid URL components');
	});
});
