import type { IExecuteFunctions, IHttpRequestOptions, INodeExecutionData } from 'n8n-workflow';
import { SapOData } from '../SapOData.node';
import { sapODataProperties } from '../resources';
import { MetadataSchemaCache } from '../helpers/MetadataSchema';
import { hasSapDateOrTimeStrings } from '../helpers/TypeConverter';

vi.mock('@n8n/utils/sleep', () => ({
	sleep: vi.fn().mockResolvedValue(undefined),
}));

// Responses were typed only when they held a numeric-looking string.
// Without one, /Date(...)/ and PT... were converted by their shape, also in
// Edm.String fields (seen on a Create response). Date and time
// strings now ask for the declared type as well.
const HOST = 'https://sap.example.test';
const V2 = '/sap/opu/odata/sap/ZR_SRV';
const V4 = '/odata/v4/zr';
const STAMP = '/Date(1714564800000)/';
const ISO = '2024-05-01T12:00:00.000Z';

const V2_METADATA = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata">
<edmx:DataServices m:DataServiceVersion="2.0">
<Schema Namespace="ZR" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">
<EntityType Name="Customer">
<Key><PropertyRef Name="ID"/></Key>
<Property Name="ID" Type="Edm.String" Nullable="false"/>
<Property Name="Notes" Type="Edm.String"/>
<Property Name="ContactName" Type="Edm.String"/>
<Property Name="OpenTime" Type="Edm.Time"/>
<Property Name="RegisteredAt" Type="Edm.DateTime"/>
<Property Name="Special" Type="ZR.Unmodelled"/>
<NavigationProperty Name="to_Contacts" Relationship="ZR.assoc" FromRole="C" ToRole="K"/>
</EntityType>
<EntityType Name="Contact">
<Key><PropertyRef Name="Name"/></Key>
<Property Name="Name" Type="Edm.String" Nullable="false"/>
<Property Name="Since" Type="Edm.DateTime"/>
</EntityType>
<Association Name="assoc"><End Type="ZR.Customer" Multiplicity="1" Role="C"/><End Type="ZR.Contact" Multiplicity="*" Role="K"/></Association>
<EntityContainer Name="ZR_Entities" m:IsDefaultEntityContainer="true">
<EntitySet Name="Customers" EntityType="ZR.Customer"/>
<EntitySet Name="Contacts" EntityType="ZR.Contact"/>
<FunctionImport Name="FindOne" ReturnType="ZR.Customer" EntitySet="Customers" m:HttpMethod="GET"/>
<FunctionImport Name="GetCode" ReturnType="Edm.String" m:HttpMethod="GET"/>
</EntityContainer>
</Schema>
</edmx:DataServices>
</edmx:Edmx>`;

const V4_METADATA = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
<edmx:DataServices>
<Schema Namespace="ZR4" xmlns="http://docs.oasis-open.org/odata/ns/edm">
<EntityContainer Name="EntityContainer"><EntitySet Name="Tasks" EntityType="ZR4.Task"/></EntityContainer>
<EntityType Name="Task"><Key><PropertyRef Name="ID"/></Key>
<Property Name="ID" Type="Edm.String" Nullable="false"/>
<Property Name="Lead" Type="Edm.Duration"/>
<Property Name="Label" Type="Edm.String"/>
</EntityType>
</Schema>
</edmx:DataServices>
</edmx:Edmx>`;

// One stored customer whose text fields hold SAP-shaped strings; no numeric strings anywhere
const CUSTOMER = {
	ID: 'ZZ014',
	Notes: 'PT09H15M00S',
	ContactName: STAMP,
	OpenTime: 'PT09H15M00S',
	RegisteredAt: STAMP,
	Special: STAMP,
	Undeclared: 'PT09H15M00S',
};
const RAW_EXPECTED = {
	ID: 'ZZ014',
	Notes: 'PT09H15M00S',
	ContactName: STAMP,
	OpenTime: '09:15:00',
	RegisteredAt: ISO,
	// Types the parser does not model and undeclared fields keep the shape fallback
	Special: ISO,
	Undeclared: '09:15:00',
};

function gateway(options: { metadataStatus?: number } = {}) {
	const requests: string[] = [];
	const handle = async (o: IHttpRequestOptions): Promise<unknown> => {
		const url = new URL(o.url);
		requests.push(`${o.method ?? 'GET'} ${url.pathname}${url.search}`);
		const fail = (status: number) => {
			throw Object.assign(new Error(`Request failed with status code ${status}`), {
				httpCode: String(status),
				response: { status, headers: {}, data: {} },
			});
		};
		const v4 = url.pathname.startsWith(V4);
		const rest = url.pathname.slice((v4 ? V4 : V2).length);
		if (rest === '/$metadata')
			return options.metadataStatus ? fail(options.metadataStatus) : v4 ? V4_METADATA : V2_METADATA;
		if (rest === '/' && o.headers?.['X-CSRF-Token'] === 'Fetch')
			return { statusCode: 200, headers: { 'x-csrf-token': 'TOK' }, body: {} };
		const full = (body: unknown) =>
			o.returnFullResponse ? { statusCode: 200, headers: {}, body } : body;
		if (v4 && rest === '/Tasks') return { value: [{ ID: 'T1', Lead: 'PT1H', Label: 'PT2H' }] };
		if (rest === "/Customers('ZZ014')")
			return full({ d: { __metadata: { uri: STAMP }, ...CUSTOMER } });
		if (rest === '/Customers' && o.method === 'POST') return full({ d: CUSTOMER });
		if (rest === '/Customers') {
			return url.searchParams.get('$skiptoken')
				? { d: { results: [{ ...CUSTOMER, ID: 'ZZ015' }] } }
				: {
						d: {
							results: [{ ...CUSTOMER, to_Contacts: { results: [{ Name: STAMP, Since: STAMP }] } }],
							__next: `${HOST}${V2}/Customers?$skiptoken=1`,
						},
					};
		}
		if (rest === '/FindOne') return { d: CUSTOMER };
		if (rest === '/GetCode') return { d: { GetCode: 'PT1H' } };
		return fail(404);
	};
	return {
		requests,
		handle,
		metadataFetches: () => requests.filter((r) => r.endsWith('/$metadata')).length,
	};
}

type Gateway = ReturnType<typeof gateway>;

function context(
	sap: Gateway,
	items: Array<Record<string, unknown>>,
	common: Record<string, unknown> = {},
	version = 'v2',
): IExecuteFunctions {
	const data: Record<string, any> = {};
	const base: Record<string, unknown> = {
		resource: 'entity',
		operation: 'get',
		servicePath: `${V2}/`,
		entitySet: 'Customers',
		entityKey: "'ZZ014'",
		options: {},
		returnAll: false,
		limit: 5,
		data: '{"ID":"ZZ014"}',
		advancedOptions: { odataVersion: version },
		authentication: 'sapODataApi',
		functionName: 'FunctionImport::FindOne',
		functionParameters: '{}',
		...common,
	};
	return {
		getInputData: () => items.map(() => ({ json: {} })),
		getNode: () => ({
			id: 'read',
			name: 'SAP OData',
			type: 'sapOData',
			typeVersion: 1,
			position: [0, 0],
			parameters: base,
		}),
		getNodeParameter: (name: string, index: number, fallback: unknown) => {
			const item = items[index] ?? {};
			if (name in item) return item[name];
			if (name in base) return base[name];
			return sapODataProperties.find((p) => p.name === name)?.default ?? fallback;
		},
		getCredentials: vi.fn().mockResolvedValue({
			host: HOST,
			authentication: 'basicAuth',
			username: 'u',
			password: 'p',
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

const run = async (ctx: IExecuteFunctions) =>
	(await new SapOData().execute.call(ctx))[0].map((i: INodeExecutionData) => i.json);
const first = (json: unknown) => (Array.isArray(json) ? json[0] : json) as Record<string, unknown>;

beforeEach(() => {
	MetadataSchemaCache.clear();
});

describe('responses with SAP date or time strings are read by declared type', () => {
	it('keeps Edm.String text on Get and converts declared times and dates', async () => {
		const sap = gateway();
		expect(await run(context(sap, [{}]))).toEqual([RAW_EXPECTED]);
	});

	it('does the same for the Create and Update responses', async () => {
		const sap = gateway();
		expect(await run(context(sap, [{}], { operation: 'create' }))).toEqual([RAW_EXPECTED]);
		expect(await run(context(sap, [{}], { operation: 'update' }))).toEqual([RAW_EXPECTED]);
	});

	it('types Get Many with Return All across pages and expanded navigation', async () => {
		const sap = gateway();
		const items = await run(context(sap, [{}], { operation: 'getAll', returnAll: true }));
		expect(items).toEqual([
			{ ...RAW_EXPECTED, to_Contacts: [{ Name: STAMP, Since: ISO }] },
			{ ...RAW_EXPECTED, ID: 'ZZ015' },
		]);
	});

	it('types function import results by their return type, including scalars', async () => {
		const sap = gateway();
		expect(
			first(
				(
					await run(context(sap, [{}], { resource: 'functionImport', operation: 'functionImport' }))
				)[0],
			),
		).toEqual(RAW_EXPECTED);
		const scalar = await run(
			context(sap, [{}], {
				resource: 'functionImport',
				operation: 'functionImport',
				functionName: 'FunctionImport::GetCode',
			}),
		);
		expect(scalar[0]).toEqual({ GetCode: 'PT1H' });
	});

	it('leaves V4 Edm.Duration and Edm.String as delivered', async () => {
		const sap = gateway();
		const items = await run(
			context(sap, [{}], { operation: 'getAll', servicePath: `${V4}/`, entitySet: 'Tasks' }, 'v4'),
		);
		expect(items).toEqual([{ ID: 'T1', Lead: 'PT1H', Label: 'PT2H' }]);
	});

	it('fetches the schema once per connection for several items', async () => {
		const sap = gateway();
		await run(context(sap, [{}, {}, {}]));
		expect(sap.metadataFetches()).toBe(1);
	});
});

describe('date and time strings without a usable schema', () => {
	it.each([404, 500])(
		'convert by their shape as before when $metadata answers %i',
		async (status) => {
			const sap = gateway({ metadataStatus: status });
			const items = await run(context(sap, [{}, {}]));
			const byShape = {
				ID: 'ZZ014',
				Notes: '09:15:00',
				ContactName: ISO,
				OpenTime: '09:15:00',
				RegisteredAt: ISO,
				Special: ISO,
				Undeclared: '09:15:00',
			};
			expect(items).toEqual([byShape, byShape]);
			expect(sap.metadataFetches()).toBe(1);
		},
	);

	it('are not looked up with Convert SAP Data Types off', async () => {
		const sap = gateway();
		const items = await run(
			context(sap, [{}], { advancedOptions: { odataVersion: 'v2', convertDataTypes: false } }),
		);
		expect(items).toEqual([CUSTOMER]);
		expect(sap.metadataFetches()).toBe(0);
	});
});

describe('hasSapDateOrTimeStrings', () => {
	it.each([
		[STAMP, true],
		['PT09H15M00S', true],
		['PT1H', true],
		['PT', false],
		['PTX', false],
		['/Date(x', false],
		['2024-05-01T12:00:00Z', false],
		['09:15:00', false],
		[null, false],
		[[], false],
		[{}, false],
		[{ __metadata: { uri: STAMP } }, false],
		[{ __deferred: { uri: 'PT1H' } }, false],
		[[{ a: [STAMP] }], true],
		['/Date(99999999999999999999)/', true],
	])('%j → %s', (value, expected) => {
		expect(hasSapDateOrTimeStrings(value)).toBe(expected);
	});

	it('stops at the recursion limit', () => {
		let deep: unknown = STAMP;
		for (let i = 0; i < 200; i++) deep = { n: deep };
		expect(hasSapDateOrTimeStrings(deep)).toBe(false);
	});
});
