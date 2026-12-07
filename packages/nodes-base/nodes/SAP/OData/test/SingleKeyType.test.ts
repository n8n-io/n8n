import type { Mock } from 'vitest';
import type { IExecuteFunctions, INode } from 'n8n-workflow';
import { SapOData } from '../SapOData.node';
import { sapODataApiRequest } from '../transport/SapRequest';
import {
	MetadataSchemaCache,
	lookupKeyProperties,
	parseMetadataSchema,
	resolveStructuredType,
} from '../helpers/MetadataSchema';
import { validateAndFormatKey } from '../helpers/StrategyHelpers';
import { sapODataProperties } from '../resources';

vi.mock('../transport/SapRequest', async () => ({
	...(await vi.importActual<Record<string, unknown>>('../transport/SapRequest')),
	sapODataApiRequest: vi.fn(),
}));

// A single key with a non-string type goes unquoted only when $metadata
// declares it (composite keys first; single keys as a follow-up)
const request = sapODataApiRequest as Mock;
const node: INode = {
	id: 'key',
	name: 'SAP OData',
	type: 'sapOData',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};

const V4_METADATA = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
<edmx:DataServices>
<Schema Namespace="MockService" Alias="Self" xmlns="http://docs.oasis-open.org/odata/ns/edm">
<EntityContainer Name="EntityContainer">
<EntitySet Name="DateKeyed" EntityType="MockService.DateKeyed"/>
<EntitySet Name="CodeKeyed" EntityType="MockService.CodeKeyed"/>
<EntitySet Name="TimeKeyed" EntityType="MockService.TimeKeyed"/>
<EntitySet Name="StampKeyed" EntityType="MockService.StampKeyed"/>
<EntitySet Name="FlagKeyed" EntityType="Self.FlagKeyed"/>
<EntitySet Name="Derived" EntityType="MockService.Derived"/>
<EntitySet Name="Pathed" EntityType="MockService.Pathed"/>
<EntitySet Name="Validities" EntityType="MockService.Validities"/>
<EntitySet Name="NumberKeyed" EntityType="MockService.NumberKeyed"/>
</EntityContainer>
<EntityType Name="NumberKeyed"><Key><PropertyRef Name="ProductID"/></Key><Property Name="ProductID" Type="Edm.Int32" Nullable="false"/></EntityType>
<EntityType Name="DateKeyed"><Key><PropertyRef Name="ValidTo"/></Key><Property Name="ValidTo" Type="Edm.Date" Nullable="false"/></EntityType>
<EntityType Name="CodeKeyed"><Key><PropertyRef Name="Code"/></Key><Property Name="Code" Type="Edm.String" Nullable="false"/></EntityType>
<EntityType Name="TimeKeyed"><Key><PropertyRef Name="Start"/></Key><Property Name="Start" Type="Edm.TimeOfDay" Nullable="false"/></EntityType>
<EntityType Name="StampKeyed"><Key><PropertyRef Name="At"/></Key><Property Name="At" Type="Edm.DateTimeOffset" Nullable="false"/></EntityType>
<EntityType Name="FlagKeyed"><Key><PropertyRef Name="Flag"/></Key><Property Name="Flag" Type="Edm.Boolean" Nullable="false"/></EntityType>
<EntityType Name="Base" Abstract="true"><Key><PropertyRef Name="Day"/></Key><Property Name="Day" Type="Edm.Date" Nullable="false"/></EntityType>
<EntityType Name="Derived" BaseType="Self.Base"><Property Name="Name" Type="Edm.String"/></EntityType>
<EntityType Name="Pathed"><Key><PropertyRef Name="Info/Day" Alias="Day"/></Key><Property Name="Info" Type="MockService.Info"/></EntityType>
<EntityType Name="Validities"><Key><PropertyRef Name="Area"/><PropertyRef Name="ValidTo"/></Key><Property Name="Area" Type="Edm.String"/><Property Name="ValidTo" Type="Edm.Date"/></EntityType>
<ComplexType Name="Info"><Property Name="Day" Type="Edm.Date"/></ComplexType>
</Schema>
</edmx:DataServices>
</edmx:Edmx>`;

const V2_METADATA = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata">
<edmx:DataServices m:DataServiceVersion="2.0">
<Schema Namespace="ZMOCK_SRV" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">
<EntityType Name="Flag"><Key><PropertyRef Name="Active"/></Key><Property Name="Active" Type="Edm.Boolean" Nullable="false"/></EntityType>
<EntityType Name="Code"><Key><PropertyRef Name="Code"/></Key><Property Name="Code" Type="Edm.String" Nullable="false"/></EntityType>
<EntityType Name="Stamp"><Key><PropertyRef Name="At"/></Key><Property Name="At" Type="Edm.DateTime" Nullable="false"/></EntityType>
<EntityContainer Name="ZMOCK_SRV_Entities" m:IsDefaultEntityContainer="true">
<EntitySet Name="Flags" EntityType="ZMOCK_SRV.Flag"/><EntitySet Name="Codes" EntityType="ZMOCK_SRV.Code"/><EntitySet Name="Stamps" EntityType="ZMOCK_SRV.Stamp"/>
</EntityContainer>
</Schema>
</edmx:DataServices>
</edmx:Edmx>`;

describe('key properties in $metadata', () => {
	const schema = parseMetadataSchema(V4_METADATA)!;
	const keysOf = (set: string) =>
		lookupKeyProperties(schema, resolveStructuredType(schema, schema.entitySets[set])!);

	it('reads the key, follows BaseType to an abstract base and keeps composite keys whole', () => {
		expect(keysOf('DateKeyed')).toEqual(['ValidTo']);
		expect(keysOf('Derived')).toEqual(['Day']);
		expect(keysOf('Validities')).toEqual(['Area', 'ValidTo']);
	});

	it('treats a key with path or alias as no plain key and does not mistake PropertyRef for a property', () => {
		expect(keysOf('Pathed')).toEqual([]);
		expect(Object.keys(resolveStructuredType(schema, 'MockService.DateKeyed')!.properties)).toEqual(
			['ValidTo'],
		);
	});
});

describe('validateAndFormatKey with a declared single key type', () => {
	it.each([
		['2025-12-31', 'v4', 'Edm.Date', '2025-12-31'],
		['10:15:00', 'v4', 'Edm.TimeOfDay', '10:15:00'],
		['2025-06-30T12:00:00+02:00', 'v4', 'Edm.DateTimeOffset', '2025-06-30T12:00:00%2B02:00'],
		['2025-06-30T12:00:00%2B02:00', 'v4', 'Edm.DateTimeOffset', '2025-06-30T12:00:00%2B02:00'],
		['true', 'v4', 'Edm.Boolean', 'true'],
		['false', 'v2', 'Edm.Boolean', 'false'],
	] as const)('%s (%s, %s) → %s', (key, version, type, expected) => {
		expect(validateAndFormatKey(key, node, version, type ? { Key: type } : undefined)).toBe(
			expected,
		);
	});

	it.each([
		['2025-12-31', 'v4', undefined, "'2025-12-31'"],
		['2025-12-31', 'v4', 'Edm.String', "'2025-12-31'"],
		['true', 'v4', 'Edm.String', "'true'"],
		['10:15:00', 'v4', undefined, "'10%3A15%3A00'"],
		['2025-06-30T12:00:00+02:00', 'v4', undefined, "'2025-06-30T12%3A00%3A00%2B02%3A00'"],
		['2025-06-30T12:00:00%2B02:00', 'v4', 'Edm.String', "'2025-06-30T12%3A00%3A00%2B02%3A00'"],
		// The type must fit both the value and the version
		['2025-12-31', 'v4', 'Edm.TimeOfDay', "'2025-12-31'"],
		['2025-12-31', 'v2', 'Edm.Date', "'2025-12-31'"],
	] as const)('%s (%s, %s) → %s', (key, version, type, expected) => {
		expect(validateAndFormatKey(key, node, version, type ? { Key: type } : undefined)).toBe(
			expected,
		);
	});

	it('never lets the type bypass validation of other values', () => {
		expect(() => validateAndFormatKey('2025-12-31)?x', node, 'v4', { Key: 'Edm.Date' })).toThrow();
		expect(validateAndFormatKey('ABC', node, 'v4', { Key: 'Edm.Date' })).toBe("'ABC'");
		expect(
			validateAndFormatKey("Area='1',ValidTo=2025-12-31", node, 'v4', { Key: 'Edm.Date' }),
		).toBe("Area='1',ValidTo=2025-12-31");
	});
});

function context(
	version: string,
	operation: string,
	parameters: Record<string, unknown>,
): IExecuteFunctions {
	const all: Record<string, unknown> = {
		resource: 'entity',
		operation,
		servicePath: '/service',
		options: {},
		data: '{"Name":"x"}',
		advancedOptions: { odataVersion: version },
		...parameters,
	};
	return {
		getInputData: () => [{ json: {} }],
		getNode: () => ({ ...node, parameters: all }),
		getNodeParameter: (name: string, _index: number, fallback: unknown) =>
			name in all ? all[name] : fallback,
		getCredentials: vi.fn().mockResolvedValue({
			host: 'https://sap.example.com',
			authentication: 'basicAuth',
			username: 'user',
		}),
		continueOnFail: () => false,
		logger: { debug: vi.fn(), warn: vi.fn() },
	} as unknown as IExecuteFunctions;
}

function serve(metadata: unknown) {
	request.mockImplementation(async (_method: string, resource: string) => {
		if (resource !== '/$metadata') return { ID: 1 };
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

describe('single key through node execution', () => {
	it.each([
		['get', 'DateKeyed', '2025-12-31', 'GET /DateKeyed(2025-12-31)'],
		['delete', 'TimeKeyed', '10:15:00', 'DELETE /TimeKeyed(10:15:00)'],
		[
			'update',
			'StampKeyed',
			'2025-06-30T12:00:00+02:00',
			'PATCH /StampKeyed(2025-06-30T12:00:00%2B02:00)',
		],
		['get', 'FlagKeyed', 'true', 'GET /FlagKeyed(true)'],
		['get', 'Derived', '2025-12-31', 'GET /Derived(2025-12-31)'],
		['get', 'CodeKeyed', '2024-01-01', "GET /CodeKeyed('2024-01-01')"],
		['get', 'CodeKeyed', 'true', "GET /CodeKeyed('true')"],
		['get', 'Pathed', '2025-12-31', "GET /Pathed('2025-12-31')"],
		['get', 'Unknown', '2025-12-31', "GET /Unknown('2025-12-31')"],
	])('V4 %s %s(%s) → %s', async (operation, entitySet, entityKey, expected) => {
		serve(V4_METADATA);
		await new SapOData().execute.call(context('v4', operation, { entitySet, entityKey }));
		expect(sent()[0]).toBe(expected);
	});

	it.each([
		['Flags', 'true', 'GET /Flags(true)'],
		['Codes', 'true', "GET /Codes('true')"],
		['Stamps', '2025-06-30T12:00:00Z', "GET /Stamps('2025-06-30T12%3A00%3A00Z')"],
	])('V2 %s(%s) → %s', async (entitySet, entityKey, expected) => {
		serve(V2_METADATA);
		await new SapOData().execute.call(context('v2', 'get', { entitySet, entityKey }));
		expect(sent()[0]).toBe(expected);
	});

	it.each([
		['update', "PATCH /Codes('11')"],
		['delete', "DELETE /Codes('11')"],
	])('V2 %s quotes a key of digits for an Edm.String key', async (operation, expected) => {
		serve(V2_METADATA);
		await new SapOData().execute.call(
			context('v2', operation, { entitySet: 'Codes', entityKey: '11' }),
		);
		expect(sent()[0]).toBe(expected);
	});

	it('takes the key from a URL the same way', async () => {
		serve(V4_METADATA);
		await new SapOData().execute.call(
			context('v4', 'get', {
				entitySet: 'DateKeyed',
				entityKey: { mode: 'url', value: 'https://sap.example.com/service/DateKeyed(2025-12-31)' },
			}),
		);
		expect(sent()[0]).toBe('GET /DateKeyed(2025-12-31)');
	});

	// An expression such as {{ $json.ProductID }} after Get Many gives a number
	it.each([
		['CodeKeyed', 123, "GET /CodeKeyed('123')"],
		['CodeKeyed', 0, "GET /CodeKeyed('0')"],
		['NumberKeyed', 123, 'GET /NumberKeyed(123)'],
		['NumberKeyed', 9007199254740991, 'GET /NumberKeyed(9007199254740991)'],
		['FlagKeyed', true, 'GET /FlagKeyed(true)'],
	])(
		'takes a key of %s given as %s by an expression by its declared type → %s',
		async (entitySet, value, expected) => {
			serve(V4_METADATA);
			await new SapOData().execute.call(
				context('v4', 'get', { entitySet, entityKey: { mode: 'id', value } }),
			);
			expect(sent()[0]).toBe(expected);
		},
	);

	// A V4 service sends an Edm.Int64 key as a JSON number: above 2^53 it
	// arrives rounded and would read the neighbouring record. Such a number,
	// NaN and Infinity stop the item before any request.
	it.each([NaN, Infinity, Number('9007199254740993'), 1e21])(
		'stops a key given as the number %s by an expression',
		async (value) => {
			serve(V4_METADATA);
			await expect(
				new SapOData().execute.call(
					context('v4', 'get', { entitySet: 'NumberKeyed', entityKey: { mode: 'id', value } }),
				),
			).rejects.toThrow(`Entity key ${value} cannot be sent as a number`);
			expect(sent()).toEqual([]);
		},
	);

	it('quotes the value as before when $metadata is unavailable', async () => {
		serve(Object.assign(new Error('Not Found'), { httpCode: '404' }));
		await new SapOData().execute.call(
			context('v4', 'get', { entitySet: 'DateKeyed', entityKey: '2025-12-31' }),
		);
		expect(sent()[0]).toBe("GET /DateKeyed('2025-12-31')");
	});

	it('fetches no $metadata for ordinary keys, also with type conversion off', async () => {
		serve(V4_METADATA);
		const off = { advancedOptions: { odataVersion: 'v4', convertDataTypes: false } };
		for (const [operation, entityKey] of [
			['get', "'ALFKI'"],
			['update', "Area='1',ValidTo=2025-12-31"],
			['get', 'ABC'],
		]) {
			await new SapOData().execute.call(
				context('v4', operation, { entitySet: 'Validities', entityKey, ...off }),
			);
		}
		expect(metadataCalls()).toBe(0);
		await new SapOData().execute.call(
			context('v4', 'delete', { entitySet: 'DateKeyed', entityKey: '2025-12-31', ...off }),
		);
		expect(metadataCalls()).toBe(1);
		expect(sent().pop()).toBe('DELETE /DateKeyed(2025-12-31)');
	});
});

describe('By ID field validation in the editor', () => {
	const entityKey = sapODataProperties.find((property) => property.name === 'entityKey');
	const byId = (entityKey?.modes ?? []).find((mode) => mode.name === 'id');
	const rule = byId?.validation?.find(
		(entry) => typeof entry === 'object' && entry.type === 'regex',
	) as { properties: { regex: string } } | undefined;
	const pattern = new RegExp(rule!.properties.regex);

	// n8n refuses the whole workflow when a parameter fails this check
	it.each([
		'10:15:00',
		'10:15',
		'10:15:00.5',
		'2025-06-30T12:00:00+02:00',
		'2025-06-30T12:00:00%2B02:00',
		'2025-06-30T10:00:00Z',
		'2025-12-31',
		'true',
		"'ABC'",
		'123',
		"datetime'2025-12-31T00:00:00'",
		"Area='1',ValidTo=2025-12-31",
	])('accepts %s', (key) => {
		expect(pattern.test(key)).toBe(true);
	});

	it.each(['10:15:00?x', '2025-06-30T12:00:00 02:00', 'a b'])('still rejects %s', (key) => {
		expect(pattern.test(key)).toBe(false);
	});
});
