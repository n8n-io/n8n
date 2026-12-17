import type { Mock } from 'vitest';
import type { IExecuteFunctions } from 'n8n-workflow';
import { OperationalError } from '@n8n/errors';
import {
	MetadataSchemaCache,
	collectionItemType,
	listProperties,
	lookupKeyProperties,
	lookupProperty,
	parseMetadataSchema,
	qualifyTypeName,
	resolveStructuredType,
} from '../helpers/MetadataSchema';
import { fetchMetadata, metadataDocument, resolveSchema } from '../transport/MetadataLoader';
import { sapODataApiRequest } from '../transport/SapRequest';

vi.mock('../transport/SapRequest', async () => ({
	...(await vi.importActual<Record<string, unknown>>('../transport/SapRequest')),
	sapODataApiRequest: vi.fn(),
}));

const request = sapODataApiRequest as Mock;

// SAP Gateway V2 (API_SALES_ORDER_SRV shape): sap: annotations, associations
// instead of typed navigation properties. The comment and the CDATA block
// hold markup that must not be read; the comment also closes the entity
// type, which would cut its body short if comments were not stripped.
const V2_GATEWAY = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata" xmlns:sap="http://www.sap.com/Protocols/SAPData">
<edmx:DataServices m:DataServiceVersion="2.0">
<Schema Namespace="API_SALES_ORDER_SRV" xml:lang="en" sap:schema-version="1" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">
<EntityType Name="A_SalesOrderType" sap:label="Sales Order" sap:content-version="1">
<Key><PropertyRef Name="SalesOrder"/></Key>
<Documentation><LongDescription><![CDATA[Replaces <Property Name="LegacyOrder" Type="Edm.String"/>]]></LongDescription></Documentation>
<Property Name="SalesOrder" Type="Edm.String" Nullable="false" MaxLength="10" sap:label="Sales Order"/>
<!-- <Property Name="NetAmount" Type="Edm.Decimal"/></EntityType> -->
<Property Name="TotalNetAmount" Type="Edm.Decimal" Precision="16" Scale="3" sap:unit="TransactionCurrency"/>
<Property Name="SalesOrderDate" Type="Edm.DateTime" Precision="0" sap:display-format="Date"/>
<NavigationProperty Name="to_Item" Relationship="API_SALES_ORDER_SRV.assoc_SalesOrder_Item" FromRole="FromRole_assoc_SalesOrder_Item" ToRole="ToRole_assoc_SalesOrder_Item"/>
</EntityType>
<EntityType Name="A_SalesOrderItemType" sap:content-version="1">
<Key><PropertyRef Name="SalesOrder"/><PropertyRef Name="SalesOrderItem"/></Key>
<Property Name="SalesOrder" Type="Edm.String" Nullable="false" MaxLength="10"/>
<Property Name="SalesOrderItem" Type="Edm.String" Nullable="false" MaxLength="6"/>
<Property Name="RequestedQuantity" Type="Edm.Decimal" Precision="15" Scale="3"/>
<NavigationProperty Name="to_SalesOrder" Relationship="API_SALES_ORDER_SRV.assoc_SalesOrder_Item" FromRole="ToRole_assoc_SalesOrder_Item" ToRole="FromRole_assoc_SalesOrder_Item"/>
</EntityType>
<Association Name="assoc_SalesOrder_Item" sap:content-version="1">
<End Type="API_SALES_ORDER_SRV.A_SalesOrderType" Multiplicity="1" Role="FromRole_assoc_SalesOrder_Item"/>
<End Type="API_SALES_ORDER_SRV.A_SalesOrderItemType" Multiplicity="*" Role="ToRole_assoc_SalesOrder_Item"/>
</Association>
<EntityContainer Name="API_SALES_ORDER_SRV_Entities" m:IsDefaultEntityContainer="true">
<EntitySet Name="A_SalesOrderItem" EntityType="API_SALES_ORDER_SRV.A_SalesOrderItemType" sap:content-version="1"/>
<EntitySet Name="A_SalesOrder" EntityType="API_SALES_ORDER_SRV.A_SalesOrderType" sap:content-version="1"/>
<AssociationSet Name="assoc_SalesOrder_Item_Set" Association="API_SALES_ORDER_SRV.assoc_SalesOrder_Item">
<End EntitySet="A_SalesOrder" Role="FromRole_assoc_SalesOrder_Item"/>
<End EntitySet="A_SalesOrderItem" Role="ToRole_assoc_SalesOrder_Item"/>
</AssociationSet>
<FunctionImport Name="ReleaseSalesOrder" ReturnType="API_SALES_ORDER_SRV.A_SalesOrderType" EntitySet="A_SalesOrder" m:HttpMethod="POST">
<Parameter Name="SalesOrder" Type="Edm.String" Mode="In" MaxLength="10"/>
</FunctionImport>
<FunctionImport Name="CountOpenItems" ReturnType="Edm.Int32" m:HttpMethod="GET"/>
</EntityContainer>
</Schema>
</edmx:DataServices>
</edmx:Edmx>`;

// CAP V4: schema alias Self, base types (once by alias, once by namespace),
// complex type collections, a key with a path, function and action imports
// and a bound action. The vocabulary include is a reference, not a schema of
// this document.
const V4_CAP = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
<edmx:Reference Uri="https://oasis-tcs.github.io/odata-vocabularies/vocabularies/Org.OData.Core.V1.xml">
<edmx:Include Alias="Core" Namespace="Org.OData.Core.V1"/>
</edmx:Reference>
<edmx:DataServices>
<Schema Namespace="CatalogService" Alias="Self" xmlns="http://docs.oasis-open.org/odata/ns/edm">
<EntityContainer Name="EntityContainer">
<EntitySet Name="Books" EntityType="CatalogService.Books">
<NavigationPropertyBinding Path="author" Target="Authors"/>
</EntitySet>
<EntitySet Name="Authors" EntityType="CatalogService.Authors"/>
<EntitySet Name="Chapters" EntityType="CatalogService.Chapters"/>
<FunctionImport Name="countBooks" Function="Self.countBooks"/>
<ActionImport Name="restock" Action="CatalogService.restock"/>
</EntityContainer>
<EntityType Name="Entity" Abstract="true">
<Key><PropertyRef Name="ID"/></Key>
<Property Name="ID" Type="Edm.Guid" Nullable="false"/>
<Property Name="modifiedAt" Type="Edm.DateTimeOffset" Precision="7"/>
</EntityType>
<EntityType Name="Books" BaseType="Self.Entity">
<Property Name="title" Type="Edm.String" MaxLength="111"/>
<!-- <Property Name="isbn" Type="Edm.String"/></EntityType> -->
<Property Name="price" Type="Edm.Decimal" Precision="9" Scale="2"/>
<Property Name="tags" Type="Collection(Edm.String)" Nullable="false"/>
<Property Name="shippedFrom" Type="Self.Address"/>
<NavigationProperty Name="author" Type="Self.Authors" Partner="books"/>
</EntityType>
<EntityType Name="Authors" BaseType="CatalogService.Entity">
<Property Name="name" Type="Edm.String"/>
<Property Name="addresses" Type="Collection(Self.Address)" Nullable="false"/>
<NavigationProperty Name="books" Type="Collection(Self.Books)" Partner="author"/>
</EntityType>
<EntityType Name="Chapters">
<Key><PropertyRef Name="book/ID" Alias="bookID"/><PropertyRef Name="number"/></Key>
<Property Name="number" Type="Edm.Int32" Nullable="false"/>
<NavigationProperty Name="book" Type="Self.Books" Nullable="false"/>
</EntityType>
<ComplexType Name="Address">
<Property Name="city" Type="Edm.String"/>
<Property Name="latitude" Type="Edm.Decimal" Scale="variable"/>
</ComplexType>
<Function Name="countBooks" IsBound="false" IsComposable="false">
<Parameter Name="author" Type="Edm.Guid"/>
<ReturnType Type="Edm.Int32"/>
</Function>
<Action Name="restock" IsBound="false">
<Parameter Name="book" Type="Edm.Guid"/>
<Parameter Name="quantity" Type="Edm.Int32"/>
<ReturnType Type="Self.Books"/>
</Action>
<Action Name="discount" IsBound="true">
<Parameter Name="in" Type="CatalogService.Books"/>
<Parameter Name="percent" Type="Edm.Decimal"/>
<ReturnType Type="CatalogService.Books"/>
</Action>
</Schema>
</edmx:DataServices>
</edmx:Edmx>`;

const SERVICE = '/sap/opu/odata/sap/API_SALES_ORDER_SRV';

function context(): IExecuteFunctions {
	return {
		getCredentials: vi.fn().mockResolvedValue({
			host: 'https://sap.example.com',
			authentication: 'basicAuth',
			username: 'user',
		}),
		getNodeParameter: vi.fn((name: string, _index: number, fallback: unknown) =>
			name === 'servicePath' ? `${SERVICE}/` : fallback,
		),
		getNode: () => ({
			name: 'SAP OData',
			credentials: { sapODataApi: { id: 'cred-1', name: 'SAP' } },
		}),
		logger: { debug: vi.fn() },
	} as unknown as IExecuteFunctions;
}

beforeEach(() => {
	request.mockReset();
	MetadataSchemaCache.clear();
});

describe('V2 SAP Gateway $metadata', () => {
	const schema = parseMetadataSchema(V2_GATEWAY)!;
	const order = schema.types['API_SALES_ORDER_SRV.A_SalesOrderType'];
	const item = schema.types['API_SALES_ORDER_SRV.A_SalesOrderItemType'];

	it('reads the namespace and the entity sets, without aliases', () => {
		expect(schema.namespaces).toEqual(['API_SALES_ORDER_SRV']);
		expect(schema.aliases).toEqual({});
		expect(schema.entitySets).toEqual({
			A_SalesOrder: 'API_SALES_ORDER_SRV.A_SalesOrderType',
			A_SalesOrderItem: 'API_SALES_ORDER_SRV.A_SalesOrderItemType',
		});
	});

	it('skips markup in comments and CDATA, and a commented end tag does not cut the type short', () => {
		expect(order.properties).toEqual({
			SalesOrder: 'Edm.String',
			TotalNetAmount: 'Edm.Decimal',
			SalesOrderDate: 'Edm.DateTime',
		});
		expect(order.facets).toEqual({
			SalesOrder: { nullable: false, maxLength: 10 },
			TotalNetAmount: { nullable: true, precision: 16, scale: 3 },
			SalesOrderDate: { nullable: true, precision: 0 },
		});
	});

	it('types navigation properties by their association: many as Collection(...), one as the type', () => {
		expect(order.navigation).toEqual({
			to_Item: 'Collection(API_SALES_ORDER_SRV.A_SalesOrderItemType)',
		});
		expect(item.navigation).toEqual({ to_SalesOrder: 'API_SALES_ORDER_SRV.A_SalesOrderType' });
		expect(resolveStructuredType(schema, order.navigation.to_Item)).toBe(item);
	});

	it('reads single and composite keys', () => {
		expect(lookupKeyProperties(schema, order)).toEqual(['SalesOrder']);
		expect(lookupKeyProperties(schema, item)).toEqual(['SalesOrder', 'SalesOrderItem']);
	});

	it('reads the return types of the function imports', () => {
		expect(schema.returnTypes).toEqual({
			ReleaseSalesOrder: 'API_SALES_ORDER_SRV.A_SalesOrderType',
			CountOpenItems: 'Edm.Int32',
		});
	});
});

describe('V4 CAP $metadata', () => {
	const schema = parseMetadataSchema(V4_CAP)!;
	const books = schema.types['CatalogService.Books'];
	const authors = schema.types['CatalogService.Authors'];

	it('reads the schema alias and not the alias of a referenced vocabulary', () => {
		expect(schema.namespaces).toEqual(['CatalogService']);
		expect(schema.aliases).toEqual({ Self: 'CatalogService' });
		expect(qualifyTypeName(schema, 'Self.Books')).toBe('CatalogService.Books');
		expect(qualifyTypeName(schema, 'Collection(Self.Address)')).toBe('CatalogService.Address');
		expect(qualifyTypeName(schema, 'Authors')).toBe('CatalogService.Authors');
	});

	it('skips a commented property, and a commented end tag does not cut the type short', () => {
		expect(books.properties).toEqual({
			title: 'Edm.String',
			price: 'Edm.Decimal',
			tags: 'Collection(Edm.String)',
			shippedFrom: 'Self.Address',
		});
		expect(books.navigation).toEqual({ author: 'Self.Authors' });
	});

	it('follows the base type, given by alias or by namespace, for properties and keys', () => {
		expect(books.baseType).toBe('Self.Entity');
		expect(authors.baseType).toBe('CatalogService.Entity');
		expect(lookupProperty(schema, books, 'ID')).toBe('Edm.Guid');
		expect(lookupProperty(schema, authors, 'modifiedAt')).toBe('Edm.DateTimeOffset');
		expect(lookupProperty(schema, books, 'missing')).toBeUndefined();
		expect(lookupKeyProperties(schema, books)).toEqual(['ID']);
		expect(lookupKeyProperties(schema, authors)).toEqual(['ID']);
		expect(listProperties(schema, books).map(({ name, declaredBy }) => [name, declaredBy])).toEqual(
			[
				['ID', 'CatalogService.Entity'],
				['modifiedAt', 'CatalogService.Entity'],
				['title', undefined],
				['price', undefined],
				['tags', undefined],
				['shippedFrom', undefined],
			],
		);
	});

	it('resolves Collection(...) of entity and complex types to their item type', () => {
		expect(collectionItemType(authors.navigation.books)).toBe('Self.Books');
		expect(resolveStructuredType(schema, authors.navigation.books)).toBe(books);
		expect(resolveStructuredType(schema, authors.properties.addresses)).toBe(
			schema.types['CatalogService.Address'],
		);
		expect(collectionItemType(books.properties.tags)).toBe('Edm.String');
		expect(collectionItemType('Edm.String')).toBeNull();
		expect(schema.types['CatalogService.Address'].facets?.latitude).toEqual({
			nullable: true,
			scale: 'variable',
		});
	});

	it('names no key when a key property is a path', () => {
		expect(lookupKeyProperties(schema, schema.types['CatalogService.Chapters'])).toEqual([]);
	});

	it('reads the return types of the function and action imports through their definitions', () => {
		expect(schema.returnTypes).toEqual({ countBooks: 'Edm.Int32', restock: 'Self.Books' });
	});
});

// A broken $metadata answer must not block the n8n process: unclosed comment
// markers make the comment strip quadratic, a long attribute text the
// attribute regex
describe('broken $metadata', () => {
	it('stops stripping unclosed comment markers at the time limit', () => {
		expect(() => parseMetadataSchema(`<Schema Namespace="A">${'<!--'.repeat(120000)}`)).toThrow(
			'Regular expression execution timed out',
		);
	});

	it('skips a tag with a very long attribute text and reads the other types', () => {
		const xml = `<Schema Namespace="A">
			<EntityType a="${'a'.repeat(100000)}/>
			<EntityType Name="Small"><Property Name="ID" Type="Edm.String"/></EntityType>
		</Schema>`;
		const start = Date.now();
		const schema = parseMetadataSchema(xml)!;
		expect(Date.now() - start).toBeLessThan(1000);
		expect(Object.keys(schema.types)).toEqual(['A.Small']);
	});
});

describe('$metadata through the loader', () => {
	it('requests $metadata of the item service path through the SAP transport', async () => {
		request.mockResolvedValue(V2_GATEWAY);
		const ctx = context();
		await expect(fetchMetadata(ctx, SERVICE, 2)).resolves.toBe(V2_GATEWAY);
		expect(request).toHaveBeenCalledWith(
			'GET',
			'/$metadata',
			{},
			{},
			undefined,
			{},
			SERVICE,
			undefined,
			2,
		);
		expect(request.mock.contexts[0]).toBe(ctx);
	});

	it.each([
		[
			'v2',
			V2_GATEWAY,
			['A_SalesOrder', 'A_SalesOrderItem'],
			['CountOpenItems', 'ReleaseSalesOrder'],
		],
		['v4', V4_CAP, ['Authors', 'Books', 'Chapters'], ['countBooks', 'restock']],
	])(
		'gives the %s schema and lists from one request',
		async (version, metadata, entitySets, callables) => {
			request.mockResolvedValue(metadata);
			const ctx = context();
			const { schema, lists } = await metadataDocument(ctx);
			expect(schema).toEqual(parseMetadataSchema(metadata));
			expect(lists.odataVersion).toBe(version);
			expect(lists.entitySets).toEqual(entitySets);
			expect(lists.callables.map((callable) => callable.name).sort()).toEqual(callables);
			await expect(resolveSchema(ctx)).resolves.toBe(schema);
			expect(request).toHaveBeenCalledTimes(1);
			expect(request.mock.calls[0][1]).toBe('/$metadata');
			expect(request.mock.calls[0][6]).toBe(SERVICE);
		},
	);

	it('lists the bound action of the CAP service', async () => {
		request.mockResolvedValue(V4_CAP);
		const { lists } = await metadataDocument(context());
		expect(lists.boundOperations).toEqual([
			expect.objectContaining({
				kind: 'Action',
				qualifiedName: 'CatalogService.discount',
				bindingType: 'CatalogService.Books',
			}),
		]);
	});

	it('fails on an answer without a schema, and does not ask again for the next item', async () => {
		request.mockResolvedValue('<html>Sign in</html>');
		const ctx = context();
		await expect(metadataDocument(ctx)).rejects.toThrow('$metadata holds no schema document');
		await expect(resolveSchema(ctx)).resolves.toBeNull();
		expect(request).toHaveBeenCalledTimes(1);
	});
});

// Names from $metadata are data: constructor or __proto__ is an ordinary name
describe('$metadata names that are Object.prototype names', () => {
	const NAMES = `<Schema Namespace="NS" xmlns="http://docs.oasis-open.org/odata/ns/edm">
<EntityType Name="constructor"><Key><PropertyRef Name="ID"/></Key><Property Name="ID" Type="Edm.String"/></EntityType>
<EntityContainer Name="C"><EntitySet Name="__proto__" EntityType="NS.constructor"/></EntityContainer>
</Schema>`;

	it('reads them as declared and finds nothing that was not declared', () => {
		const schema = parseMetadataSchema(NAMES)!;
		expect(schema.entitySets.__proto__).toBe('NS.constructor');
		expect(resolveStructuredType(schema, 'NS.constructor')?.keys).toEqual(['ID']);
		expect(schema.entitySets.constructor).toBeUndefined();
		expect(schema.types.toString).toBeUndefined();
		expect(schema.aliases.hasOwnProperty).toBeUndefined();
		expect(resolveStructuredType(schema, 'toString')).toBeUndefined();
	});
});

describe('$metadata fetch and invalidation', () => {
	it('does not hand out a fetch that started before an invalidation', async () => {
		let answerOld!: (xml: string) => void;
		request
			.mockImplementationOnce(async () => await new Promise<string>((done) => (answerOld = done)))
			.mockResolvedValueOnce(V4_CAP);
		const ctx = context();

		const before = metadataDocument(ctx);
		await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
		MetadataSchemaCache.invalidate('https://sap.example.com', SERVICE);
		const after = await metadataDocument(ctx);

		expect(request).toHaveBeenCalledTimes(2);
		expect(after.lists.odataVersion).toBe('v4');
		answerOld(V2_GATEWAY);
		await expect(before).resolves.toBeDefined();
		// The old answer does not replace the new entry
		await expect(resolveSchema(ctx)).resolves.toBe(after.schema);
	});

	it('shares a running fetch when nothing was invalidated', async () => {
		request.mockResolvedValue(V4_CAP);
		const ctx = context();
		await Promise.all([metadataDocument(ctx), metadataDocument(ctx)]);
		expect(request).toHaveBeenCalledTimes(1);
	});

	it('cleans up a fetch that fails at once, so the next lookup fetches again', async () => {
		request
			.mockImplementationOnce(() => {
				throw new Error('boom');
			})
			.mockResolvedValueOnce(V4_CAP);
		const ctx = context();
		await expect(metadataDocument(ctx)).rejects.toThrow();
		MetadataSchemaCache.invalidate('https://sap.example.com', SERVICE);
		await expect(metadataDocument(ctx)).resolves.toBeDefined();
		expect(request).toHaveBeenCalledTimes(2);
	});

	it('reports a document without a schema as an operational error', async () => {
		request.mockResolvedValue('<html>Sign in</html>');
		await expect(metadataDocument(context())).rejects.toBeInstanceOf(OperationalError);
	});
});
