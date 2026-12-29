import type { Mock } from 'vitest';
import type { IExecuteFunctions } from 'n8n-workflow';
import { SapOData } from '../SapOData.node';
import { sapODataApiRequest } from '../transport/SapRequest';
import { MetadataSchemaCache } from '../helpers/MetadataSchema';

vi.mock('../transport/SapRequest', async () => ({
	...(await vi.importActual<Record<string, unknown>>('../transport/SapRequest')),
	sapODataApiRequest: vi.fn(),
}));

// A key of digits is a number only when $metadata declares a numeric key
// property. SAP numbers and codes are Edm.String.
const request = sapODataApiRequest as Mock;
const HOST = 'https://sap.example.com';

const V2_METADATA = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata">
<edmx:DataServices m:DataServiceVersion="2.0">
<Schema Namespace="ZMOCK_SRV" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">
<EntityType Name="Partner"><Key><PropertyRef Name="BusinessPartner"/></Key><Property Name="BusinessPartner" Type="Edm.String" Nullable="false"/></EntityType>
<EntityType Name="Ledger"><Key><PropertyRef Name="ID"/></Key><Property Name="ID" Type="Edm.Int64" Nullable="false"/></EntityType>
<EntityType Name="Counter"><Key><PropertyRef Name="ID"/></Key><Property Name="ID" Type="Edm.Int32" Nullable="false"/></EntityType>
<EntityType Name="OrderItem"><Key><PropertyRef Name="SalesOrder"/><PropertyRef Name="SalesOrderItem"/></Key><Property Name="SalesOrder" Type="Edm.String" Nullable="false"/><Property Name="SalesOrderItem" Type="Edm.Int32" Nullable="false"/></EntityType>
<EntityContainer Name="ZMOCK_SRV_Entities" m:IsDefaultEntityContainer="true">
<EntitySet Name="Partners" EntityType="ZMOCK_SRV.Partner"/><EntitySet Name="Counters" EntityType="ZMOCK_SRV.Counter"/><EntitySet Name="Ledgers" EntityType="ZMOCK_SRV.Ledger"/><EntitySet Name="OrderItems" EntityType="ZMOCK_SRV.OrderItem"/>
</EntityContainer>
</Schema>
</edmx:DataServices>
</edmx:Edmx>`;

function context(parameters: Record<string, unknown>): IExecuteFunctions {
	const all: Record<string, unknown> = {
		resource: 'entity',
		operation: 'get',
		servicePath: '/service',
		options: {},
		advancedOptions: { odataVersion: 'v2', convertDataTypes: false },
		...parameters,
	};
	return {
		getInputData: () => [{ json: {} }],
		getNode: () => ({
			id: 'digits',
			name: 'SAP OData',
			type: 'sapOData',
			typeVersion: 1,
			position: [0, 0],
			parameters: all,
		}),
		getNodeParameter: (name: string, _index: number, fallback: unknown) =>
			name in all ? all[name] : fallback,
		getCredentials: vi.fn().mockResolvedValue({
			host: HOST,
			authentication: 'basicAuth',
			username: 'user',
		}),
		continueOnFail: () => false,
		logger: { debug: vi.fn(), warn: vi.fn() },
	} as unknown as IExecuteFunctions;
}

function serve(metadata: unknown) {
	request.mockImplementation(async (_method: string, resource: string) => {
		if (resource !== '/$metadata') return { d: { ID: 1 } };
		if (metadata instanceof Error) throw metadata;
		return metadata;
	});
}

const sent = () =>
	request.mock.calls
		.filter(([, resource]) => resource !== '/$metadata')
		.map(([method, resource]) => `${method} ${resource}`);
const metadataCalls = () =>
	request.mock.calls.filter(([, resource]) => resource === '/$metadata').length;

beforeEach(() => {
	request.mockReset();
	MetadataSchemaCache.clear();
});

describe('key of digits through node execution', () => {
	it.each([
		['Partners', '11', "GET /Partners('11')"],
		['Partners', '0000000011', "GET /Partners('0000000011')"],
		['Partners', "'11'", "GET /Partners('11')"],
		['Counters', '11', 'GET /Counters(11)'],
		[
			'OrderItems',
			'SalesOrder=4711,SalesOrderItem=10',
			"GET /OrderItems(SalesOrder='4711',SalesOrderItem=10)",
		],
		['Unknown', '11', "GET /Unknown('11')"],
	])('%s(%s) → %s', async (entitySet, entityKey, expected) => {
		serve(V2_METADATA);
		await new SapOData().execute.call(context({ entitySet, entityKey }));
		expect(sent()).toEqual([expected]);
	});

	it('quotes the digits when $metadata is unavailable', async () => {
		serve(Object.assign(new Error('Not Found'), { httpCode: '404' }));
		await new SapOData().execute.call(context({ entitySet: 'Counters', entityKey: '11' }));
		expect(sent()).toEqual(["GET /Counters('11')"]);
	});

	it('uses the declared type for a key from an entity URL', async () => {
		serve(V2_METADATA);
		await new SapOData().execute.call(
			context({
				entitySet: 'Partners',
				entityKey: { mode: 'url', value: `${HOST}/service/Partners(11)` },
			}),
		);
		expect(sent()).toEqual(["GET /Partners('11')"]);
	});

	it('keeps the digits of an entity URL as written when $metadata is unavailable', async () => {
		serve(Object.assign(new Error('Not Found'), { httpCode: '404' }));
		await new SapOData().execute.call(
			context({
				entitySet: 'Counters',
				entityKey: { mode: 'url', value: `${HOST}/service/Counters(11)` },
			}),
		);
		expect(sent()).toEqual(['GET /Counters(11)']);
	});

	it('reads $metadata for a key of digits only', async () => {
		serve(V2_METADATA);
		await new SapOData().execute.call(context({ entitySet: 'Partners', entityKey: "'ALFKI'" }));
		await new SapOData().execute.call(context({ entitySet: 'Partners', entityKey: 'ABC' }));
		expect(metadataCalls()).toBe(0);
		await new SapOData().execute.call(context({ entitySet: 'Partners', entityKey: '11' }));
		expect(metadataCalls()).toBe(1);
	});
});

// A string key such as 100D, 1e5 or a GUID looks like another type; $metadata
// decides the literal
describe('V2 key that looks like another type through node execution', () => {
	it.each([
		['Partners', '100D', "GET /Partners('100D')"],
		['Partners', '123L', "GET /Partners('123L')"],
		['Ledgers', '123L', 'GET /Ledgers(123L)'],
		['Unknown', '123L', "GET /Unknown('123L')"],
		[
			'Partners',
			'12345678-abcd-ef01-2345-6789abcdef01',
			"GET /Partners('12345678-abcd-ef01-2345-6789abcdef01')",
		],
		[
			'OrderItems',
			'SalesOrder=1e5,SalesOrderItem=10',
			"GET /OrderItems(SalesOrder='1e5',SalesOrderItem=10)",
		],
	])('%s(%s) → %s', async (entitySet, entityKey, expected) => {
		serve(V2_METADATA);
		await new SapOData().execute.call(context({ entitySet, entityKey }));
		expect(sent()).toEqual([expected]);
	});

	it('quotes the value when $metadata is unavailable', async () => {
		serve(Object.assign(new Error('Not Found'), { httpCode: '404' }));
		await new SapOData().execute.call(context({ entitySet: 'Ledgers', entityKey: '123L' }));
		expect(sent()).toEqual(["GET /Ledgers('123L')"]);
	});

	it('keeps a suffixed number of an entity URL as written when $metadata is unavailable', async () => {
		serve(Object.assign(new Error('Not Found'), { httpCode: '404' }));
		await new SapOData().execute.call(
			context({
				entitySet: 'Ledgers',
				entityKey: { mode: 'url', value: `${HOST}/service/Ledgers(123L)` },
			}),
		);
		expect(sent()).toEqual(['GET /Ledgers(123L)']);
	});
});
