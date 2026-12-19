import type { IExecuteFunctions, IHttpRequestOptions, INodeExecutionData } from 'n8n-workflow';
import { SapOData } from '../SapOData.node';
import { sapODataProperties } from '../resources';
import { MetadataSchemaCache, parseMetadataSchema } from '../helpers/MetadataSchema';
import { convertToSapV2Typed } from '../helpers/TypeConverter';

vi.mock('@n8n/utils/sleep', () => ({
	sleep: vi.fn().mockResolvedValue(undefined),
}));

// V2 Create and Update converted every string by its shape: "09:15:00" in an
// Edm.String field was stored as PT09H15M00S and an ISO text as /Date()/
//. With a readable schema only declared Edm.Time and
// Edm.DateTime/DateTimeOffset properties convert now; without one the
// previous pattern conversion applies. V2 JSON carries Edm.Decimal and
// Edm.Int64 as strings, so a number in such a property is sent as text.
const HOST = 'https://sap.example.test';
const A = '/sap/opu/odata/sap/ZW_SRV';
const B = '/sap/opu/odata/sap/ZX_SRV';

const METADATA_A = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata" xmlns:sap="http://www.sap.com/Protocols/SAPData">
<edmx:DataServices m:DataServiceVersion="2.0">
<Schema Namespace="ZW" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">
<EntityType Name="Customer">
<Key><PropertyRef Name="ID"/></Key>
<Property Name="ID" Type="Edm.String" Nullable="false"/>
<Property Name="Notes" Type="Edm.String"/>
<Property Name="ContactName" Type="Edm.String"/>
<Property Name="OpenTime" Type="Edm.Time"/>
<Property Name="RegisteredAt" Type="Edm.DateTime"/>
<Property Name="FoundedOn" Type="Edm.DateTime" sap:display-format="Date"/>
<Property Name="ChangedAt" Type="Edm.DateTimeOffset"/>
<Property Name="CreditLimit" Type="Edm.Decimal" Precision="15" Scale="2"/>
<Property Name="Visits" Type="Edm.Int64"/>
<Property Name="Rating" Type="Edm.Int32"/>
<Property Name="Score" Type="Edm.Double"/>
<Property Name="Active" Type="Edm.Boolean"/>
<Property Name="Address" Type="ZW.Address"/>
<NavigationProperty Name="to_Contacts" Relationship="ZW.assoc_contacts" FromRole="C" ToRole="K"/>
<NavigationProperty Name="to_Owner" Relationship="ZW.assoc_owner" FromRole="C2" ToRole="O"/>
<NavigationProperty Name="to_Unknown" Relationship="ZW.assoc_unknown" FromRole="C3" ToRole="U"/>
</EntityType>
<EntityType Name="SpecialCustomer" BaseType="ZW.Customer">
<Property Name="Extra" Type="Edm.String"/>
</EntityType>
<EntityType Name="Contact">
<Key><PropertyRef Name="Name"/></Key>
<Property Name="Name" Type="Edm.String" Nullable="false"/>
<Property Name="Since" Type="Edm.DateTime"/>
<Property Name="CallTime" Type="Edm.Time"/>
<Property Name="Budget" Type="Edm.Decimal" Precision="15" Scale="2"/>
</EntityType>
<ComplexType Name="Address">
<Property Name="Line" Type="Edm.String"/>
<Property Name="ValidFrom" Type="Edm.DateTime"/>
<Property Name="Distance" Type="Edm.Decimal" Precision="9" Scale="3"/>
</ComplexType>
<Association Name="assoc_contacts"><End Type="ZW.Customer" Multiplicity="1" Role="C"/><End Type="ZW.Contact" Multiplicity="*" Role="K"/></Association>
<Association Name="assoc_owner"><End Type="ZW.Customer" Multiplicity="*" Role="C2"/><End Type="ZW.Contact" Multiplicity="1" Role="O"/></Association>
<Association Name="assoc_unknown"><End Type="ZW.Customer" Multiplicity="1" Role="C3"/><End Type="ZW.Missing" Multiplicity="1" Role="U"/></Association>
<EntityContainer Name="ZW_Entities" m:IsDefaultEntityContainer="true">
<EntitySet Name="Customers" EntityType="ZW.Customer"/>
<EntitySet Name="SpecialCustomers" EntityType="ZW.SpecialCustomer"/>
<EntitySet Name="Contacts" EntityType="ZW.Contact"/>
<EntitySet Name="Ghosts" EntityType="ZW.Missing"/>
</EntityContainer>
</Schema>
</edmx:DataServices>
</edmx:Edmx>`;

// Service B declares Notes as Edm.Time: the same field name converts there
const METADATA_B = METADATA_A.replace(
	'<Property Name="Notes" Type="Edm.String"/>',
	'<Property Name="Notes" Type="Edm.Time"/>',
);

interface Recorded {
	method: string;
	path: string;
	headers: Record<string, string>;
	body: unknown;
}

function gateway(options: { metadataStatus?: number; writeStatus?: number } = {}) {
	const requests: Recorded[] = [];
	const handle = async (o: IHttpRequestOptions): Promise<unknown> => {
		const url = new URL(o.url);
		const headers = Object.fromEntries(
			Object.entries(o.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]),
		);
		requests.push({ method: o.method ?? 'GET', path: url.pathname, headers, body: o.body });
		const fail = (status: number, data: unknown = {}) => {
			throw Object.assign(new Error(`Request failed with status code ${status}`), {
				httpCode: String(status),
				response: { status, headers: {}, data },
			});
		};
		const root = [A, B].find((r) => url.pathname.startsWith(r));
		if (!root) return fail(404);
		const rest = url.pathname.slice(root.length);
		if (rest === '/$metadata') {
			if (options.metadataStatus) return fail(options.metadataStatus);
			return root === A ? METADATA_A : METADATA_B;
		}
		if (rest === '/' && headers['x-csrf-token'] === 'Fetch') {
			return { statusCode: 200, headers: { 'x-csrf-token': 'TOK' }, body: {} };
		}
		if (options.writeStatus && o.method !== 'GET') {
			return fail(options.writeStatus, {
				error: { code: 'ZW/042', message: { lang: 'en', value: 'Customer is locked' } },
			});
		}
		const reply = {
			d: { ...(o.body as Record<string, unknown>), __metadata: { type: 'ZW.Customer' } },
		};
		return o.returnFullResponse ? { statusCode: 201, headers: {}, body: reply } : reply;
	};
	return {
		requests,
		handle,
		writes: () =>
			requests.filter((r) => r.method !== 'GET').map((r) => r.body as Record<string, any>),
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
		operation: 'create',
		servicePath: `${A}/`,
		entitySet: 'Customers',
		entityKey: "'C1'",
		options: {},
		advancedOptions: { odataVersion: version },
		authentication: 'sapODataApi',
		...common,
	};
	return {
		getInputData: () => items.map(() => ({ json: {} })),
		getNode: () => ({
			id: 'write',
			name: 'SAP OData',
			type: 'sapOData',
			typeVersion: 1,
			position: [0, 0],
			parameters: base,
		}),
		getNodeParameter: (name: string, index: number, fallback: unknown) => {
			const item = items[index] ?? {};
			if (name === 'data' && 'data' in item) return JSON.stringify(item.data);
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
		continueOnFail: () => common.continueOnFail === true,
		helpers: {
			httpRequestWithAuthentication: async (_t: string, o: IHttpRequestOptions) =>
				await sap.handle(o),
		},
		logger: { warn: vi.fn(), debug: vi.fn() },
	} as unknown as IExecuteFunctions;
}

const run = async (ctx: IExecuteFunctions) => await new SapOData().execute.call(ctx);
const schemaA = parseMetadataSchema(METADATA_A)!;
const metadataFetches = (sap: Gateway) =>
	sap.requests.filter((r) => r.path.endsWith('/$metadata')).length;

const MS = Date.parse('2024-05-01T12:00:00Z');

beforeEach(() => {
	MetadataSchemaCache.clear();
});

describe('V2 write conversion by declared type', () => {
	it('keeps Edm.String text and converts only declared times and dates on Create', async () => {
		const sap = gateway();
		await run(
			context(sap, [
				{
					data: {
						ID: 'ZZ013',
						Notes: '09:15:00',
						ContactName: '2024-05-01T12:00:00',
						OpenTime: '09:15:00',
						RegisteredAt: '2024-05-01T12:00:00',
						ChangedAt: '2024-05-01T14:00:00+02:00',
						FoundedOn: '2020-02-02',
						CreditLimit: '100.00',
						Undeclared: '09:15:00',
						'Notes@odata.type': '09:15:00',
					},
				},
			]),
		);

		expect(sap.writes()).toEqual([
			{
				ID: 'ZZ013',
				Notes: '09:15:00',
				ContactName: '2024-05-01T12:00:00',
				OpenTime: 'PT09H15M00S',
				RegisteredAt: `/Date(${MS})/`,
				ChangedAt: `/Date(${MS})/`,
				FoundedOn: '/Date(1580601600000)/',
				CreditLimit: '100.00',
				Undeclared: '09:15:00',
				'Notes@odata.type': '09:15:00',
			},
		]);
	});

	it('leaves values whose shape does not fit the declared type, and values already in SAP form', async () => {
		const sap = gateway();
		await run(
			context(sap, [
				{
					data: {
						ID: 'ZZ014',
						OpenTime: '2024-05-01T12:00:00',
						RegisteredAt: '09:15:00',
						FoundedOn: '/Date(1580601600000)/',
						Notes: 'PT09H15M00S',
						CreditLimit: null,
					},
				},
			]),
		);
		expect(sap.writes()[0]).toEqual({
			ID: 'ZZ014',
			OpenTime: '2024-05-01T12:00:00',
			RegisteredAt: '09:15:00',
			FoundedOn: '/Date(1580601600000)/',
			Notes: 'PT09H15M00S',
			CreditLimit: null,
		});
	});

	it('converts through deep inserts, complex types and inherited properties', async () => {
		const sap = gateway();
		await run(
			context(sap, [
				{
					data: {
						ID: 'ZZ015',
						Address: { Line: '09:15:00', ValidFrom: '2024-05-01T12:00:00' },
						to_Contacts: [
							{ Name: '2024-05-01T12:00:00', Since: '2024-05-01T12:00:00', CallTime: '09:15:00' },
						],
						to_Owner: { Name: '09:15:00', CallTime: '09:15:00' },
						to_Unknown: { Name: '09:15:00', When: '2024-05-01T12:00:00' },
					},
				},
				{
					data: {
						ID: 'ZZ016',
						to_Contacts: { results: [{ Name: '09:15:00', CallTime: '09:15:00' }] },
					},
				},
				{
					entitySet: 'SpecialCustomers',
					data: { ID: 'ZZ017', Extra: '09:15:00', OpenTime: '09:15:00' },
				},
			]),
		);

		const [deep, wrapped, special] = sap.writes();
		expect(deep).toEqual({
			ID: 'ZZ015',
			Address: { Line: '09:15:00', ValidFrom: `/Date(${MS})/` },
			to_Contacts: [
				{ Name: '2024-05-01T12:00:00', Since: `/Date(${MS})/`, CallTime: 'PT09H15M00S' },
			],
			to_Owner: { Name: '09:15:00', CallTime: 'PT09H15M00S' },
			// The target type is not in the schema: nothing is guessed
			to_Unknown: { Name: '09:15:00', When: '2024-05-01T12:00:00' },
		});
		expect(wrapped.to_Contacts).toEqual({
			results: [{ Name: '09:15:00', CallTime: 'PT09H15M00S' }],
		});
		expect(special).toEqual({ ID: 'ZZ017', Extra: '09:15:00', OpenTime: 'PT09H15M00S' });
	});

	it('applies the same rules on Update and keeps the If-Match header', async () => {
		const sap = gateway();
		await run(
			context(
				sap,
				[
					{
						data: { Notes: '09:15:00', OpenTime: '09:15:00' },
						advancedOptions: { odataVersion: 'v2', etag: 'W/"7"' },
					},
				],
				{
					operation: 'update',
				},
			),
		);
		const patch = sap.requests.find((r) => r.method === 'PATCH')!;
		expect(patch.body).toEqual({ Notes: '09:15:00', OpenTime: 'PT09H15M00S' });
		expect(patch.headers['if-match']).toBe('W/"7"');
	});

	it('converts regardless of the Convert SAP Data Types output option', async () => {
		const sap = gateway();
		await run(
			context(sap, [{ data: { ID: 'ZZ018', Notes: '09:15:00', OpenTime: '09:15:00' } }], {
				advancedOptions: { odataVersion: 'v2', convertDataTypes: false },
			}),
		);
		expect(sap.writes()[0]).toEqual({ ID: 'ZZ018', Notes: '09:15:00', OpenTime: 'PT09H15M00S' });
	});

	it('follows the schema of each item service', async () => {
		const sap = gateway();
		await run(
			context(sap, [
				{ servicePath: `${A}/`, data: { ID: 'A1', Notes: '09:15:00' } },
				{ servicePath: `${B}/`, data: { ID: 'B1', Notes: '09:15:00' } },
			]),
		);
		expect(sap.writes().map((w) => w.Notes)).toEqual(['09:15:00', 'PT09H15M00S']);
	});

	it('reads the schema once for the items of one connection, also for a payload of plain text', async () => {
		const sap = gateway();
		await run(
			context(sap, [
				{ data: { ID: 'ZZ019', Notes: 'plain' } },
				{ data: { ID: 'ZZ021', CreditLimit: 5 } },
			]),
		);
		expect(metadataFetches(sap)).toBe(1);
		expect(sap.writes()).toEqual([
			{ ID: 'ZZ019', Notes: 'plain' },
			{ ID: 'ZZ021', CreditLimit: '5' },
		]);
	});

	it('reuses the document of the version detection under auto', async () => {
		const sap = gateway();
		await run(
			context(
				sap,
				[{ data: { ID: 'ZZ020', Notes: '09:15:00', OpenTime: '09:15:00' } }],
				{},
				'auto',
			),
		);
		expect(sap.writes()[0]).toEqual({ ID: 'ZZ020', Notes: '09:15:00', OpenTime: 'PT09H15M00S' });
		expect(metadataFetches(sap)).toBe(1);
	});

	it('does not convert V4 payloads', async () => {
		const sap = gateway();
		await run(
			context(
				sap,
				[{ data: { ID: 'V4', Notes: '09:15:00', When: '2024-05-01T12:00:00' } }],
				{},
				'v4',
			),
		);
		expect(sap.writes()[0]).toEqual({ ID: 'V4', Notes: '09:15:00', When: '2024-05-01T12:00:00' });
	});
});

describe('V2 numbers by declared type', () => {
	it('sends a number as text for Edm.Decimal and Edm.Int64 on Create', async () => {
		const sap = gateway();
		await run(
			context(sap, [
				{ data: { ID: 'N1', CreditLimit: 1250.5, Visits: 42 } },
				{ data: { ID: 'N2', CreditLimit: 0, Visits: -7 } },
				{ data: { ID: 'N3', CreditLimit: -0.25, Visits: 9007199254740991 } },
			]),
		);
		expect(sap.writes()).toEqual([
			{ ID: 'N1', CreditLimit: '1250.5', Visits: '42' },
			{ ID: 'N2', CreditLimit: '0', Visits: '-7' },
			{ ID: 'N3', CreditLimit: '-0.25', Visits: '9007199254740991' },
		]);
	});

	it('leaves numbers of other types, text, booleans and null as given', async () => {
		const sap = gateway();
		const data = {
			ID: 'N4',
			Rating: 3,
			Score: 2.5,
			Active: true,
			CreditLimit: null,
			Visits: '9223372036854775807',
			Notes: 17,
			Unknown: 5,
		};
		await run(context(sap, [{ data }]));
		expect(sap.writes()[0]).toEqual(data);
	});

	it('leaves a numeric string in a decimal property as given', async () => {
		const sap = gateway();
		await run(context(sap, [{ data: { ID: 'N5', CreditLimit: '1250.50' } }]));
		expect(sap.writes()[0]).toEqual({ ID: 'N5', CreditLimit: '1250.50' });
	});

	it('writes large and small numbers without an exponent', () => {
		const convert = (value: number) => convertToSapV2Typed(value, 'Edm.Decimal', schemaA);
		expect(convert(1e21)).toBe('1000000000000000000000');
		expect(convert(-1.5e22)).toBe('-15000000000000000000000');
		expect(convert(1e-7)).toBe('0.0000001');
		expect(convert(-2.5e-9)).toBe('-0.0000000025');
		expect(convert(123456789.125)).toBe('123456789.125');
		expect(convert(Number.NaN)).toBeNaN();
		expect(convert(Number.POSITIVE_INFINITY)).toBe(Number.POSITIVE_INFINITY);
	});

	it('converts through deep inserts, complex types and inherited properties', async () => {
		const sap = gateway();
		await run(
			context(sap, [
				{
					entitySet: 'SpecialCustomers',
					data: {
						ID: 'N6',
						CreditLimit: 10,
						Address: { Line: 'Main St 1', Distance: 1.125 },
						to_Contacts: [{ Name: 'A', Budget: 99.9 }],
						to_Owner: { Name: 'B', Budget: 5 },
					},
				},
				{ data: { ID: 'N7', to_Contacts: { results: [{ Name: 'C', Budget: 1 }] } } },
			]),
		);
		expect(sap.writes()).toEqual([
			{
				ID: 'N6',
				CreditLimit: '10',
				Address: { Line: 'Main St 1', Distance: '1.125' },
				to_Contacts: [{ Name: 'A', Budget: '99.9' }],
				to_Owner: { Name: 'B', Budget: '5' },
			},
			{ ID: 'N7', to_Contacts: { results: [{ Name: 'C', Budget: '1' }] } },
		]);
	});

	it('applies the same rule on Update and keeps the If-Match header', async () => {
		const sap = gateway();
		await run(
			context(
				sap,
				[
					{
						data: { CreditLimit: 300, Rating: 4 },
						advancedOptions: { odataVersion: 'v2', etag: 'W/"7"' },
					},
				],
				{
					operation: 'update',
				},
			),
		);
		const patch = sap.requests.find((r) => r.method === 'PATCH')!;
		expect(patch.body).toEqual({ CreditLimit: '300', Rating: 4 });
		expect(patch.headers['if-match']).toBe('W/"7"');
	});

	it('does not convert V4 payloads', async () => {
		const sap = gateway();
		await run(context(sap, [{ data: { ID: 'N8', CreditLimit: 5 } }], {}, 'v4'));
		expect(sap.writes()[0]).toEqual({ ID: 'N8', CreditLimit: 5 });
		expect(metadataFetches(sap)).toBe(0);
	});

	it.each([404, 500])(
		'sends numbers as given and completes the write when $metadata answers %i',
		async (status) => {
			const sap = gateway({ metadataStatus: status });
			const [items] = await run(context(sap, [{ data: { ID: 'N9', CreditLimit: 5, Visits: 1 } }]));
			expect(items).toHaveLength(1);
			expect(sap.writes()[0]).toEqual({ ID: 'N9', CreditLimit: 5, Visits: 1 });
		},
	);

	it('sends numbers as given when the entity set has no resolvable type', async () => {
		const sap = gateway();
		await run(context(sap, [{ entitySet: 'Ghosts', data: { ID: 'N10', CreditLimit: 5 } }]));
		expect(sap.writes()[0]).toEqual({ ID: 'N10', CreditLimit: 5 });
	});
});

// Without a schema the shape of a value does not tell the version: a V4
// service must not get V2 literals, so the body goes out as given
describe('V2 write conversion without a usable schema', () => {
	it.each([404, 500])(
		'sends the body as given when $metadata answers %i, once per connection',
		async (status) => {
			const sap = gateway({ metadataStatus: status });
			const [items] = await run(
				context(sap, [
					{ data: { ID: 'P1', Notes: '09:15:00', RegisteredAt: '2024-05-01T12:00:00' } },
					{ data: { ID: 'P2', Notes: '09:15:00' } },
				]),
			);
			expect(items.map((i: INodeExecutionData) => i.json.ID)).toEqual(['P1', 'P2']);
			expect(sap.writes()).toEqual([
				{ ID: 'P1', Notes: '09:15:00', RegisteredAt: '2024-05-01T12:00:00' },
				{ ID: 'P2', Notes: '09:15:00' },
			]);
			// A failed lookup is cached for a short while, not repeated per item
			expect(metadataFetches(sap)).toBe(1);
		},
	);

	it('sends the Update body as given when $metadata cannot be read', async () => {
		const sap = gateway({ metadataStatus: 404 });
		await run(
			context(sap, [{ data: { Notes: '09:15:00', RegisteredAt: '2024-05-01T12:00:00' } }], {
				operation: 'update',
			}),
		);
		const patch = sap.requests.find((r) => r.method === 'PATCH')!;
		expect(patch.body).toEqual({ Notes: '09:15:00', RegisteredAt: '2024-05-01T12:00:00' });
	});

	it('sends the body as given when the entity set has no resolvable type', async () => {
		const sap = gateway();
		await run(context(sap, [{ entitySet: 'Ghosts', data: { ID: 'G1', Notes: '09:15:00' } }]));
		expect(sap.writes()[0]).toEqual({ ID: 'G1', Notes: '09:15:00' });
	});

	it('reports the write error, not the schema lookup, when both fail', async () => {
		const sap = gateway({ metadataStatus: 500, writeStatus: 400 });
		const [items] = await run(
			context(sap, [{ data: { ID: 'E1', Notes: '09:15:00' } }], { continueOnFail: true }),
		);
		expect(items).toHaveLength(1);
		expect(items[0].json).toMatchObject({ statusCode: 400, sapErrorCode: 'ZW/042' });
		expect(String(items[0].json.error)).toMatch(/Customer is locked/);
		expect(items[0].pairedItem).toEqual({ item: 0 });
	});
});

describe('write conversion helpers', () => {
	const schema = parseMetadataSchema(METADATA_A)!;

	it('stops at the recursion limit', () => {
		let deep: unknown = '09:15:00';
		for (let i = 0; i < 200; i++) deep = { n: deep };
		expect(convertToSapV2Typed(deep, 'ZW.Customer', schema)).toEqual(deep);
	});

	it('returns unresolvable types unchanged', () => {
		const value = { Notes: '09:15:00' };
		expect(convertToSapV2Typed(value, 'ZW.Missing', schema)).toEqual(value);
		expect(convertToSapV2Typed('09:15:00', 'Edm.String', schema)).toBe('09:15:00');
		expect(convertToSapV2Typed('09:15:00', 'Edm.Time', schema)).toBe('PT09H15M00S');
		expect(convertToSapV2Typed('25:00:00', 'Edm.Time', schema)).toBe('25:00:00');
	});
});

describe('Edm.Int64 numbers beyond Number.MAX_SAFE_INTEGER', () => {
	it('stops the item instead of sending a rounded number', async () => {
		const sap = gateway();
		await expect(
			run(context(sap, [{ data: { ID: 'ZZ020', Visits: 2 ** 53 + 2 } }])),
		).rejects.toThrow('Edm.Int64 value 9007199254740994 cannot be sent as a number');
		expect(sap.writes()).toEqual([]);
	});

	it('sends a safe integer as text and a string as given', async () => {
		const sap = gateway();
		await run(
			context(sap, [
				{ data: { ID: 'ZZ021', Visits: 42 } },
				{ data: { ID: 'ZZ022', Visits: '9007199254740993' } },
			]),
		);
		expect(sap.writes().map((w) => w.Visits)).toEqual(['42', '9007199254740993']);
	});
});
