import type { Mock } from 'vitest';
import type { IExecuteFunctions } from 'n8n-workflow';
import { SapOData } from '../SapOData.node';
import { sapODataApiRequest } from '../transport/SapRequest';
import {
	MetadataSchemaCache,
	parseMetadataSchema,
	qualifyTypeName,
} from '../helpers/MetadataSchema';
import { convertTyped, convertValue, hasNumericStrings } from '../helpers/TypeConverter';

vi.mock(
	'../transport/SapRequest',
	async () => await (await import('./sapRequestMock')).mockSapRequest(),
);

const request = sapODataApiRequest as Mock;

// SAP Gateway V2 (API_BUSINESS_PARTNER shape): sap: annotations, associations
const V2_METADATA = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata" xmlns:sap="http://www.sap.com/Protocols/SAPData">
<edmx:DataServices m:DataServiceVersion="2.0">
<Schema Namespace="API_BUSINESS_PARTNER" xml:lang="en" sap:schema-version="1" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">
<EntityType Name="A_BusinessPartnerType" sap:label="Business Partner" sap:content-version="1">
<Key><PropertyRef Name="BusinessPartner"/></Key>
<Property Name="BusinessPartner" Type="Edm.String" Nullable="false" MaxLength="10" sap:display-format="UpperCase"/>
<Property Name="Customer" Type="Edm.String" MaxLength="10"/>
<Property Name="BusinessPartnerCategory" Type="Edm.String" MaxLength="1"/>
<Property Name="BusinessPartnerUUID" Type="Edm.Guid"/>
<Property Name="InternationalLocationNumber1" Type="Edm.String" MaxLength="7"/>
<Property Name="CreationDate" Type="Edm.DateTime" Precision="0" sap:display-format="Date"/>
<Property Name="CreationTime" Type="Edm.Time" Precision="0"/>
<Property Name="CreditLimit" Type="Edm.Decimal" Precision="15" Scale="2"/>
<Property Name="Counter" Type="Edm.Int64"/>
<NavigationProperty Name="to_BusinessPartnerAddress" Relationship="API_BUSINESS_PARTNER.assoc_A6B8C9D1" FromRole="FromRole_assoc_A6B8C9D1" ToRole="ToRole_assoc_A6B8C9D1"/>
</EntityType>
<EntityType Name="A_BusinessPartnerAddressType">
<Key><PropertyRef Name="BusinessPartner"/><PropertyRef Name="AddressID"/></Key>
<Property Name="BusinessPartner" Type="Edm.String" Nullable="false" MaxLength="10"/>
<Property Name="AddressID" Type="Edm.String" Nullable="false" MaxLength="10"/>
<Property Name="HouseNumber" Type="Edm.String" MaxLength="10"/>
</EntityType>
<Association Name="assoc_A6B8C9D1" sap:content-version="1">
<End Type="API_BUSINESS_PARTNER.A_BusinessPartnerType" Multiplicity="1" Role="FromRole_assoc_A6B8C9D1"/>
<End Type="API_BUSINESS_PARTNER.A_BusinessPartnerAddressType" Multiplicity="*" Role="ToRole_assoc_A6B8C9D1"/>
</Association>
<EntityContainer Name="API_BUSINESS_PARTNER_Entities" m:IsDefaultEntityContainer="true" sap:supported-formats="atom json xlsx">
<EntitySet Name="A_BusinessPartner" EntityType="API_BUSINESS_PARTNER.A_BusinessPartnerType" sap:content-version="1"/>
<EntitySet Name="A_BusinessPartnerAddress" EntityType="API_BUSINESS_PARTNER.A_BusinessPartnerAddressType"/>
<FunctionImport Name="GetPartnerCount" ReturnType="Edm.Int32" m:HttpMethod="GET"/>
<FunctionImport Name="FindPartners" ReturnType="Collection(API_BUSINESS_PARTNER.A_BusinessPartnerType)" EntitySet="A_BusinessPartner" m:HttpMethod="GET"/>
<AssociationSet Name="assoc_A6B8C9D1_set" Association="API_BUSINESS_PARTNER.assoc_A6B8C9D1">
<End EntitySet="A_BusinessPartner" Role="FromRole_assoc_A6B8C9D1"/><End EntitySet="A_BusinessPartnerAddress" Role="ToRole_assoc_A6B8C9D1"/>
</AssociationSet>
</EntityContainer>
</Schema>
</edmx:DataServices>
</edmx:Edmx>`;

// CAP V4 (mock service shape): alias, complex type, bindings, imports
const V4_METADATA = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
<edmx:Reference Uri="https://sap.github.io/odata-vocabularies/vocabularies/Common.xml"><edmx:Include Alias="Common" Namespace="com.sap.vocabularies.Common.v1"/></edmx:Reference>
<edmx:DataServices>
<Schema Namespace="MockService" Alias="Self" xmlns="http://docs.oasis-open.org/odata/ns/edm">
<EntityContainer Name="EntityContainer">
<EntitySet Name="Customers" EntityType="MockService.Customers"><NavigationPropertyBinding Path="Orders" Target="Orders"/></EntitySet>
<EntitySet Name="Orders" EntityType="MockService.Orders"/>
<FunctionImport Name="GetCustomers" Function="MockService.GetCustomers" EntitySet="Customers"/>
<FunctionImport Name="GetCount" Function="Self.GetCount"/>
<ActionImport Name="Recalculate" Action="MockService.Recalculate"/>
</EntityContainer>
<EntityType Name="Customers">
<Key><PropertyRef Name="ID"/></Key>
<Property Name="ID" Type="Edm.String" MaxLength="5" Nullable="false"/>
<Property Name="CreditLimit" Type="Edm.Decimal" Scale="2" Precision="15"/>
<Property Name="BigAmount" Type="Edm.Int64"/>
<Property Name="DocNumber" Type="Edm.String" MaxLength="10"/>
<Property Name="PostalCode" Type="Edm.String" MaxLength="10"/>
<Property Name="RegisteredAt" Type="Edm.DateTimeOffset" Precision="7"/>
<Property Name="FoundedOn" Type="Edm.Date"/>
<Property Name="OpenTime" Type="Edm.TimeOfDay"/>
<Property Name="Address" Type="MockService.Address"/>
<NavigationProperty Name="Orders" Type="Collection(MockService.Orders)" Partner="customer"/>
</EntityType>
<EntityType Name="Orders">
<Key><PropertyRef Name="OrderID"/></Key>
<Property Name="OrderID" Type="Edm.Int32" Nullable="false"/>
<Property Name="TotalNetAmount" Type="Edm.Decimal" Scale="2" Precision="15"/>
<Property Name="Status" Type="Edm.String" MaxLength="1"/>
<NavigationProperty Name="customer" Type="MockService.Customers" Partner="Orders"/>
</EntityType>
<ComplexType Name="Address"><Property Name="PostalCode" Type="Edm.String"/><Property Name="HouseNumber" Type="Edm.Int32"/></ComplexType>
<Function Name="GetCustomers" IsBound="false" IsComposable="false"><ReturnType Type="Collection(MockService.Customers)"/></Function>
<Function Name="GetCount" IsBound="false"><ReturnType Type="Edm.Int32"/></Function>
<Action Name="Recalculate" IsBound="false"><Parameter Name="ID" Type="Edm.String"/><ReturnType Type="MockService.Orders"/></Action>
<Annotations Target="MockService.Customers/ID"><Annotation Term="Common.Label" String="Customer"/></Annotations>
</Schema>
</edmx:DataServices>
</edmx:Edmx>`;

const partner = {
	__metadata: {
		uri: "A_BusinessPartner('420020')",
		type: 'API_BUSINESS_PARTNER.A_BusinessPartnerType',
	},
	BusinessPartner: '420020',
	Customer: '26',
	BusinessPartnerCategory: '1',
	BusinessPartnerUUID: '0affea7b-c6a5-1fd0-ace8-272875b8d198',
	InternationalLocationNumber1: '0',
	CreationDate: '/Date(1761523200000)/',
	CreationTime: 'PT15H29M20S',
	CreditLimit: '175.50',
	Counter: '9007199254740993',
	Undeclared: '42',
	to_BusinessPartnerAddress: {
		results: [{ BusinessPartner: '420020', AddressID: '27816', HouseNumber: '12' }],
	},
};

const customer = {
	'@odata.context': '$metadata#Customers/$entity',
	'@odata.etag': 'W/"1"',
	ID: 'ALFKI',
	CreditLimit: '175.50',
	BigAmount: '9007199254740993',
	DocNumber: '0500000001',
	PostalCode: '12209',
	RegisteredAt: '2024-01-15T10:30:00.000Z',
	FoundedOn: '1991-03-01',
	OpenTime: '08:30:00',
	'CreditLimit@odata.type': '#Decimal',
	Address: { PostalCode: '12209', HouseNumber: '12' },
	Orders: [{ OrderID: 10248, TotalNetAmount: '10.50', Status: '1' }],
};

function context(
	version: string,
	operation: string,
	parameters: Record<string, unknown> = {},
): IExecuteFunctions & { logger: { debug: Mock; warn: Mock } } {
	const all: Record<string, unknown> = {
		resource: operation === 'functionImport' ? 'functionImport' : 'entity',
		operation,
		servicePath: '/service',
		entitySet: 'Customers',
		entityKey: "'ALFKI'",
		options: {},
		returnAll: false,
		limit: 5,
		functionName: 'Function::GetCustomers',
		functionParameters: '{}',
		advancedOptions: { odataVersion: version },
		...parameters,
	};
	const logger = { debug: vi.fn(), warn: vi.fn() };
	return {
		getInputData: () => [{ json: {} }],
		getNode: () => ({ id: 'typed', name: 'SAP OData', type: 'sapOData', parameters: all }),
		getNodeParameter: (name: string, _index: number, fallback: unknown) =>
			name in all ? all[name] : fallback,
		getCredentials: vi.fn().mockResolvedValue({
			host: 'https://sap.example.com',
			authentication: 'basicAuth',
			username: 'user',
		}),
		continueOnFail: () => false,
		logger,
	} as unknown as IExecuteFunctions & { logger: { debug: Mock; warn: Mock } };
}

function serve(metadata: unknown, data: unknown) {
	request.mockImplementation(async (_method: string, resource: string) =>
		resource === '/$metadata' ? metadata : data,
	);
}

const metadataCalls = () =>
	request.mock.calls.filter(([, resource]) => resource === '/$metadata').length;

beforeEach(() => {
	request.mockReset();
	MetadataSchemaCache.clear();
});

describe('parseMetadataSchema', () => {
	it('reads SAP V2 CSDL with associations and function imports', () => {
		const schema = parseMetadataSchema(V2_METADATA)!;
		expect(schema.entitySets.A_BusinessPartner).toBe('API_BUSINESS_PARTNER.A_BusinessPartnerType');
		const type = schema.types['API_BUSINESS_PARTNER.A_BusinessPartnerType'];
		expect(type.properties.BusinessPartner).toBe('Edm.String');
		expect(type.properties.CreditLimit).toBe('Edm.Decimal');
		expect(type.navigation.to_BusinessPartnerAddress).toBe(
			'Collection(API_BUSINESS_PARTNER.A_BusinessPartnerAddressType)',
		);
		expect(schema.returnTypes).toEqual({
			GetPartnerCount: 'Edm.Int32',
			FindPartners: 'Collection(API_BUSINESS_PARTNER.A_BusinessPartnerType)',
		});
	});

	it('reads CAP V4 CSDL with aliases, complex types and imports', () => {
		const schema = parseMetadataSchema(V4_METADATA)!;
		expect(schema.aliases).toEqual({ Self: 'MockService' });
		expect(schema.types['MockService.Address'].properties.HouseNumber).toBe('Edm.Int32');
		expect(schema.types['MockService.Customers'].navigation.Orders).toBe(
			'Collection(MockService.Orders)',
		);
		expect(schema.returnTypes).toEqual({
			GetCustomers: 'Collection(MockService.Customers)',
			GetCount: 'Edm.Int32',
			Recalculate: 'MockService.Orders',
		});
		expect(qualifyTypeName(schema, 'Self.Orders')).toBe('MockService.Orders');
		expect(qualifyTypeName(schema, 'Customers')).toBe('MockService.Customers');
	});

	it.each([undefined, null, '', '<html>Sign in</html>', { d: {} }, 42])(
		'returns null for a non-schema response (%j)',
		(response) => {
			expect(parseMetadataSchema(response)).toBeNull();
		},
	);
});

describe('convertTyped', () => {
	const schema = parseMetadataSchema(V2_METADATA)!;

	it('keeps Edm.String digits and converts declared numbers, dates and times', () => {
		const result = convertTyped(
			partner,
			'API_BUSINESS_PARTNER.A_BusinessPartnerType',
			schema,
		) as Record<string, any>;
		expect(result).toMatchObject({
			BusinessPartner: '420020',
			Customer: '26',
			BusinessPartnerCategory: '1',
			InternationalLocationNumber1: '0',
			CreditLimit: 175.5,
			Counter: '9007199254740993',
			Undeclared: '42',
			CreationDate: '2025-10-27T00:00:00.000Z',
			CreationTime: '15:29:20',
		});
		expect(result.__metadata).toBe(partner.__metadata);
		expect(result.to_BusinessPartnerAddress.results[0]).toEqual({
			BusinessPartner: '420020',
			AddressID: '27816',
			HouseNumber: '12',
		});
	});

	it('keeps the fraction of a declared Edm.Time value', () => {
		const result = convertTyped(
			{ ...partner, CreationTime: 'PT15H29M20.123S' },
			'API_BUSINESS_PARTNER.A_BusinessPartnerType',
			schema,
		) as Record<string, any>;
		expect(result.CreationTime).toBe('15:29:20.123');
	});

	it('converts through collections, complex types and annotations in V4', () => {
		const v4 = parseMetadataSchema(V4_METADATA)!;
		const result = convertTyped(customer, 'MockService.Customers', v4) as Record<string, any>;
		expect(result).toMatchObject({
			ID: 'ALFKI',
			CreditLimit: 175.5,
			BigAmount: '9007199254740993',
			DocNumber: '0500000001',
			PostalCode: '12209',
			RegisteredAt: '2024-01-15T10:30:00.000Z',
			FoundedOn: '1991-03-01',
			OpenTime: '08:30:00',
			'CreditLimit@odata.type': '#Decimal',
			'@odata.etag': 'W/"1"',
			Address: { PostalCode: '12209', HouseNumber: 12 },
			Orders: [{ OrderID: 10248, TotalNetAmount: 10.5, Status: '1' }],
		});
		expect(convertTyped(['7', '9007199254740993'], 'Collection(Edm.Int64)', v4)).toEqual([
			7,
			'9007199254740993',
		]);
	});

	// A long run of digits or zeros made the numeric check quadratic and
	// blocked the process; no real number is that long
	it('reads a text longer than any number as text, without blocking', () => {
		const digits = `${'1'.repeat(80000)}a`;
		const zeros = `1.${'0'.repeat(80000)}1`;
		const start = Date.now();
		expect(hasNumericStrings(digits)).toBe(false);
		expect(convertTyped(zeros, 'Edm.Decimal', schema)).toBe(zeros);
		expect(Date.now() - start).toBeLessThan(1000);
	});

	it('keeps an Edm.Decimal that does not fit a double as a string', () => {
		expect(convertTyped('12345678901234567.89', 'Edm.Decimal', schema)).toBe(
			'12345678901234567.89',
		);
		expect(convertTyped('175.50', 'Edm.Decimal', schema)).toBe(175.5);
	});

	it('still reads a 34-digit Edm.Decimal value as a number', () => {
		expect(hasNumericStrings('-12345678901234567890123456789012.34')).toBe(true);
	});

	it('leaves numeric strings alone without a declared type and still converts SAP dates', () => {
		expect(convertValue({ Code: '0815', Amount: '175.50', When: '/Date(0)/' })).toEqual({
			Code: '0815',
			Amount: '175.50',
			When: '1970-01-01T00:00:00.000Z',
		});
		expect(convertTyped({ Amount: '175.50' }, 'Unknown.Type', schema)).toEqual({
			Amount: '175.50',
		});
		expect(hasNumericStrings({ a: ['x', { b: '12' }] })).toBe(true);
		expect(hasNumericStrings({ __metadata: { uri: '1' }, a: 'ALFKI', n: 7 })).toBe(false);
	});
});

describe('type conversion through node execution', () => {
	it('keeps SAP key and code strings on V2 Get Many on S/4HANA', async () => {
		serve(V2_METADATA, { d: { results: [partner] } });
		const ctx = context('v2', 'getAll', { entitySet: 'A_BusinessPartner' });
		const [items] = await new SapOData().execute.call(ctx);
		expect(items[0].json).toMatchObject({
			BusinessPartner: '420020',
			BusinessPartnerCategory: '1',
			Customer: '26',
			CreditLimit: 175.5,
		});
		expect(items[0].json.to_BusinessPartnerAddress).toEqual([
			{ BusinessPartner: '420020', AddressID: '27816', HouseNumber: '12' },
		]);
		expect(metadataCalls()).toBe(1);
	});

	it('keeps PostalCode and leading zeros on V4 Get while Decimal still converts', async () => {
		serve(V4_METADATA, customer);
		const [items] = await new SapOData().execute.call(context('v4', 'get'));
		expect(items[0].json).toMatchObject({
			PostalCode: '12209',
			DocNumber: '0500000001',
			CreditLimit: 175.5,
			BigAmount: '9007199254740993',
			FoundedOn: '1991-03-01',
			OpenTime: '08:30:00',
		});
		expect((items[0].json.Orders as any[])[0]).toEqual({
			OrderID: 10248,
			TotalNetAmount: 10.5,
			Status: '1',
		});
	});

	it('types function results by their declared return type', async () => {
		serve(V4_METADATA, { value: [customer, customer] });
		const [items] = await new SapOData().execute.call(context('v4', 'functionImport'));
		// A collection result gives one item per entry
		expect(items).toHaveLength(2);
		expect(items[1].json).toMatchObject({ PostalCode: '12209', CreditLimit: 175.5 });

		serve(V4_METADATA, { value: '7' });
		const [scalar] = await new SapOData().execute.call(
			context('v4', 'functionImport', { functionName: 'Function::GetCount' }),
		);
		expect(scalar[0].json).toEqual({ value: 7 });
	});

	it('requests $metadata once per service and not for data without numeric, date or time strings', async () => {
		serve(V4_METADATA, { value: [customer, customer] });
		await new SapOData().execute.call(context('v4', 'getAll'));
		await new SapOData().execute.call(context('v4', 'get'));
		expect(metadataCalls()).toBe(1);

		request.mockReset();
		MetadataSchemaCache.clear();
		serve(V4_METADATA, { ID: 'ALFKI', FoundedOn: '1991-03-01', Orders: [] });
		await new SapOData().execute.call(context('v4', 'get'));
		expect(metadataCalls()).toBe(0);
	});

	it('reuses the document fetched by version detection', async () => {
		serve(V4_METADATA, customer);
		const [items] = await new SapOData().execute.call(context('auto', 'get'));
		expect(items[0].json).toMatchObject({ PostalCode: '12209', CreditLimit: 175.5 });
		expect(metadataCalls()).toBe(1);
	});

	it('leaves numeric strings unchanged when $metadata is unavailable and does not fail the request', async () => {
		request.mockImplementation(async (_method: string, resource: string) => {
			if (resource === '/$metadata')
				throw Object.assign(new Error('Forbidden'), { httpCode: '403' });
			return customer;
		});
		const ctx = context('v4', 'get');
		const [items] = await new SapOData().execute.call(ctx);
		expect(items[0].json).toMatchObject({
			PostalCode: '12209',
			CreditLimit: '175.50',
			RegisteredAt: '2024-01-15T10:30:00.000Z',
		});
		expect(ctx.logger.debug).toHaveBeenCalledWith(
			expect.stringContaining('$metadata not available'),
		);

		await new SapOData().execute.call(context('v4', 'get'));
		expect(metadataCalls()).toBe(1); // not retried on every item
	});

	it('leaves numeric strings unchanged for an entity set the schema does not declare', async () => {
		serve(V4_METADATA, { ID: 'X1', Amount: '175.50' });
		const [items] = await new SapOData().execute.call(
			context('v4', 'get', { entitySet: 'Unknown' }),
		);
		expect(items[0].json).toEqual({ ID: 'X1', Amount: '175.50' });
	});

	it('does not request $metadata when conversion is off', async () => {
		serve(V4_METADATA, customer);
		const [items] = await new SapOData().execute.call(
			context('v4', 'get', { advancedOptions: { odataVersion: 'v4', convertDataTypes: false } }),
		);
		expect(items[0].json.CreditLimit).toBe('175.50');
		expect(metadataCalls()).toBe(0);
	});
});
