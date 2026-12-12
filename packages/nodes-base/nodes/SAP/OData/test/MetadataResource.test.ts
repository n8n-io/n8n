import type { Mock } from 'vitest';
import type { IExecuteFunctions, INode } from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';
import { SapOData } from '../SapOData.node';
import { sapODataApiRequest } from '../transport/SapRequest';
import { MetadataSchemaCache } from '../helpers/MetadataSchema';

vi.mock('../transport/SapRequest', async () => ({
	...(await vi.importActual<Record<string, unknown>>('../transport/SapRequest')),
	sapODataApiRequest: vi.fn(),
}));

// The Metadata resource: service document, $metadata XML and parsed lists
const request = sapODataApiRequest as Mock;
const node: INode = {
	id: 'meta',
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
<EntitySet Name="Tickets" EntityType="Self.Tickets"/>
<EntitySet Name="Notes" EntityType="MockService.Notes"/>
<FunctionImport Name="GetCount" Function="MockService.GetCount"/>
<ActionImport Name="Recalculate" Action="Self.Recalculate"/>
</EntityContainer>
<EntityType Name="Record" Abstract="true"><Key><PropertyRef Name="ID"/></Key><Property Name="ID" Type="Edm.Int32" Nullable="false"/></EntityType>
<EntityType Name="Tickets" BaseType="Self.Record"><Property Name="Status" Type="Edm.String" MaxLength="1"/><Property Name="Amount" Type="Edm.Decimal" Precision="15" Scale="2"/><NavigationProperty Name="notes" Type="Collection(MockService.Notes)"/></EntityType>
<EntityType Name="Notes"><Key><PropertyRef Name="ID"/></Key><Property Name="ID" Type="Edm.Guid" Nullable="false"/><Property Name="Text" Type="Edm.String"/></EntityType>
<Function Name="GetCount"><ReturnType Type="Edm.Int32"/></Function>
<Action Name="Recalculate"/>
<Function Name="Age" IsBound="true"><Parameter Name="in" Type="Self.Tickets"/><ReturnType Type="Edm.Int64"/></Function>
<Action Name="Hold" IsBound="true"><Parameter Name="in" Type="Self.Tickets"/><Parameter Name="days" Type="Edm.Int32"/><ReturnType Type="Self.Tickets"/></Action>
</Schema>
</edmx:DataServices>
</edmx:Edmx>`;

const V2_METADATA = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata" xmlns:sap="http://www.sap.com/Protocols/SAPData">
<edmx:DataServices m:DataServiceVersion="2.0">
<Schema Namespace="API_BUSINESS_PARTNER" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">
<EntityType Name="A_BusinessPartnerType"><Key><PropertyRef Name="BusinessPartner"/></Key>
<Property Name="BusinessPartner" Type="Edm.String" Nullable="false" MaxLength="10"/>
<Property Name="CreditLimit" Type="Edm.Decimal" Precision="15" Scale="2"/>
<NavigationProperty Name="to_BusinessPartnerAddress" Relationship="API_BUSINESS_PARTNER.assoc_1" FromRole="From" ToRole="To"/>
</EntityType>
<EntityType Name="A_BusinessPartnerAddressType"><Key><PropertyRef Name="BusinessPartner"/><PropertyRef Name="AddressID"/></Key>
<Property Name="BusinessPartner" Type="Edm.String" Nullable="false" MaxLength="10"/><Property Name="AddressID" Type="Edm.String" Nullable="false" MaxLength="10"/>
</EntityType>
<Association Name="assoc_1"><End Type="API_BUSINESS_PARTNER.A_BusinessPartnerType" Multiplicity="1" Role="From"/><End Type="API_BUSINESS_PARTNER.A_BusinessPartnerAddressType" Multiplicity="*" Role="To"/></Association>
<EntityContainer Name="C" m:IsDefaultEntityContainer="true">
<EntitySet Name="A_BusinessPartner" EntityType="API_BUSINESS_PARTNER.A_BusinessPartnerType"/>
<EntitySet Name="A_BusinessPartnerAddress" EntityType="API_BUSINESS_PARTNER.A_BusinessPartnerAddressType"/>
<FunctionImport Name="GetPartnerCount" ReturnType="Edm.Int32" m:HttpMethod="GET"/>
</EntityContainer>
</Schema>
</edmx:DataServices>
</edmx:Edmx>`;

function context(
	resource: string,
	operation: string,
	parameters: Record<string, unknown> = {},
): IExecuteFunctions {
	const all: Record<string, unknown> = {
		resource,
		operation,
		servicePath: '/service',
		advancedOptions: { odataVersion: 'v4' },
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

function serve(
	metadata: unknown,
	root: unknown = { value: [{ name: 'Tickets', url: 'Tickets' }] },
) {
	request.mockImplementation(async (_method: string, resource: string) => {
		if (resource === '/$metadata') {
			if (metadata instanceof Error) throw metadata;
			return metadata;
		}
		if (resource === '/') return root;
		return {};
	});
}

const run = async (ctx: IExecuteFunctions) => await new SapOData().execute.call(ctx);
const requested = () => request.mock.calls.map(([method, resource]) => `${method} ${resource}`);

beforeEach(() => {
	request.mockReset();
	MetadataSchemaCache.clear();
});

describe('Metadata resource', () => {
	it('lists entity sets with type, keys and property count including base types', async () => {
		serve(V4_METADATA);
		const [items] = await run(context('metadata', 'getEntitySets'));
		expect(items.map((item) => item.json)).toEqual([
			{ name: 'Notes', entityType: 'MockService.Notes', keys: ['ID'], properties: 2 },
			{ name: 'Tickets', entityType: 'MockService.Tickets', keys: ['ID'], properties: 3 },
		]);
		expect(items.every((item) => (item.pairedItem as { item: number }).item === 0)).toBe(true);
	});

	it('describes an entity type with inherited and own properties, facets, keys and navigation', async () => {
		serve(V4_METADATA);
		const [items] = await run(context('metadata', 'getEntityType', { entitySet: 'Tickets' }));
		expect(items).toHaveLength(1);
		expect(items[0].json).toEqual({
			entitySet: 'Tickets',
			entityType: 'MockService.Tickets',
			keys: ['ID'],
			properties: [
				{
					name: 'ID',
					type: 'Edm.Int32',
					nullable: false,
					isKey: true,
					declaredBy: 'MockService.Record',
				},
				{ name: 'Status', type: 'Edm.String', nullable: true, maxLength: 1, isKey: false },
				{
					name: 'Amount',
					type: 'Edm.Decimal',
					nullable: true,
					precision: 15,
					scale: 2,
					isKey: false,
				},
			],
			navigation: [{ name: 'notes', type: 'Collection(MockService.Notes)' }],
		});
	});

	it('describes a V2 entity type with association navigation and a composite key', async () => {
		serve(V2_METADATA);
		const [partner] = await run(
			context('metadata', 'getEntityType', { entitySet: 'A_BusinessPartner' }),
		);
		expect(partner[0].json).toMatchObject({
			entityType: 'API_BUSINESS_PARTNER.A_BusinessPartnerType',
			keys: ['BusinessPartner'],
			navigation: [
				{
					name: 'to_BusinessPartnerAddress',
					type: 'Collection(API_BUSINESS_PARTNER.A_BusinessPartnerAddressType)',
				},
			],
		});
		expect((partner[0].json.properties as Array<Record<string, unknown>>)[0]).toEqual({
			name: 'BusinessPartner',
			type: 'Edm.String',
			nullable: false,
			maxLength: 10,
			isKey: true,
		});
		const [address] = await run(
			context('metadata', 'getEntityType', {
				entitySet: { mode: 'name', value: 'A_BusinessPartnerAddress' },
			}),
		);
		expect(address[0].json.keys).toEqual(['BusinessPartner', 'AddressID']);
	});

	it('lists unbound imports and bound operations as one item each', async () => {
		serve(V4_METADATA);
		const [items] = await run(context('metadata', 'getOperations'));
		expect(items.map((item) => item.json)).toEqual([
			{ name: 'GetCount', kind: 'Function', bound: false },
			{ name: 'Recalculate', kind: 'Action', bound: false },
			{
				name: 'Age',
				kind: 'Function',
				bound: true,
				namespace: 'MockService',
				qualifiedName: 'MockService.Age',
				bindingType: 'MockService.Tickets',
				parameters: [],
				returnType: 'Edm.Int64',
			},
			{
				name: 'Hold',
				kind: 'Action',
				bound: true,
				namespace: 'MockService',
				qualifiedName: 'MockService.Hold',
				bindingType: 'MockService.Tickets',
				parameters: [{ name: 'days', type: 'Edm.Int32', nullable: true, optional: false }],
				returnType: 'MockService.Tickets',
			},
		]);
		serve(V2_METADATA);
		MetadataSchemaCache.clear();
		const [v2] = await run(context('metadata', 'getOperations'));
		expect(v2.map((item) => item.json)).toEqual([
			{ name: 'GetPartnerCount', kind: 'FunctionImport', bound: false, httpMethod: 'GET' },
		]);
	});

	it('returns the service document and the raw $metadata, and warms the cache', async () => {
		serve(V4_METADATA);
		const [doc] = await run(context('metadata', 'getServiceDocument'));
		expect(doc[0].json).toEqual({
			_type: 'serviceDocument',
			_version: 'v4',
			value: [{ name: 'Tickets', url: 'Tickets' }],
		});
		const [xml] = await run(context('metadata', 'getMetadata'));
		expect(xml[0].json).toEqual({ _type: 'metadata', _format: 'xml', content: V4_METADATA });
		await run(context('metadata', 'getEntitySets'));
		expect(requested()).toEqual(['GET /', 'GET /$metadata']);
	});

	it('unwraps the V2 service document', async () => {
		serve(V2_METADATA, { d: { EntitySets: ['A_BusinessPartner', 'A_BusinessPartnerAddress'] } });
		const [doc] = await run(context('metadata', 'getServiceDocument'));
		expect(doc[0].json).toEqual({
			_type: 'serviceDocument',
			_version: 'v2',
			entitySets: ['A_BusinessPartner', 'A_BusinessPartnerAddress'],
		});
	});

	it('fails clearly for an unknown entity set and for unreadable $metadata, without other requests', async () => {
		serve(V4_METADATA);
		await expect(run(context('metadata', 'getEntityType', { entitySet: 'Nope' }))).rejects.toThrow(
			/Entity set Nope is not declared/,
		);
		request.mockReset();
		MetadataSchemaCache.clear();
		serve(Object.assign(new Error('Forbidden'), { httpCode: '403' }));
		await expect(run(context('metadata', 'getEntitySets'))).rejects.toThrow(
			/\$metadata could not be read/,
		);
		expect(requested()).toEqual(['GET /$metadata']);
	});

	it.each([401, 403])(
		'keeps status %i and the SAP error code when SAP answers the $metadata request',
		async (status) => {
			// What the transport throws for an answer of SAP
			const sapAnswer = () =>
				Object.assign(
					new NodeApiError(
						node,
						{ message: 'No authorization' },
						{ message: 'No authorization', httpCode: String(status) },
					),
					{ httpStatusCode: status, sapErrorCode: '/IWFND/CM_CONSUMER/101' },
				);

			serve(sapAnswer());
			const continuing = { ...context('metadata', 'getEntitySets'), continueOnFail: () => true };
			const [items] = await run(continuing as IExecuteFunctions);
			expect(items[0].json).toMatchObject({
				statusCode: status,
				sapErrorCode: '/IWFND/CM_CONSUMER/101',
			});

			MetadataSchemaCache.clear();
			serve(sapAnswer());
			await expect(run(context('metadata', 'getEntitySets'))).rejects.toMatchObject({
				httpCode: String(status),
			});
		},
	);
});
