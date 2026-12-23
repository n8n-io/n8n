import type { Mock } from 'vitest';
import type { IExecuteFunctions, ILoadOptionsFunctions, INode } from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';
import { SapOData } from '../SapOData.node';
import { sapODataApiRequest } from '../transport/SapRequest';
import { sapODataListSearch } from '../methods/listSearch';
import { MetadataSchemaCache, parseMetadataSchema } from '../helpers/MetadataSchema';
import {
	metadataVersion,
	parseMetadataForBoundOperations,
	parseMetadataForCallables,
} from '../helpers/QueryBuilder';
import {
	boundOperationsFor,
	formatFunctionLiteral,
	resolveBoundOperation,
} from '../helpers/BoundOperations';
import { ODataErrorHandler } from '../helpers/ErrorHandler';

vi.mock('../transport/SapRequest', async () => ({
	...(await vi.importActual<Record<string, unknown>>('../transport/SapRequest')),
	sapODataApiRequest: vi.fn(),
}));

// Bound V4 actions and functions: on S/4HANA every V4 operation is bound
const request = sapODataApiRequest as Mock;
const node: INode = {
	id: 'bound',
	name: 'SAP OData',
	type: 'sapOData',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};

// CAP-like service with alias, a base type, overloads and both binding kinds
const V4_METADATA = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
<edmx:DataServices>
<Schema Namespace="MockService" Alias="Self" xmlns="http://docs.oasis-open.org/odata/ns/edm">
<EntityContainer Name="EntityContainer">
<EntitySet Name="Tickets" EntityType="MockService.Tickets"/>
<EntitySet Name="Notes" EntityType="MockService.Notes"/>
<FunctionImport Name="GetCount" Function="MockService.GetCount"/>
</EntityContainer>
<EntityType Name="Record" Abstract="true"><Key><PropertyRef Name="ID"/></Key><Property Name="ID" Type="Edm.Int32" Nullable="false"/></EntityType>
<EntityType Name="Tickets" BaseType="Self.Record"><Property Name="Status" Type="Edm.String"/><Property Name="Amount" Type="Edm.Decimal" Scale="2"/></EntityType>
<EntityType Name="Notes"><Key><PropertyRef Name="ID"/></Key><Property Name="ID" Type="Edm.String" Nullable="false"/></EntityType>
<ComplexType Name="Range"><Property Name="From" Type="Edm.Int32"/></ComplexType>
<Function Name="GetCount"><ReturnType Type="Edm.Int32"/></Function>
<Function Name="Summary" IsBound="true"><Parameter Name="in" Type="Self.Tickets"/><Parameter Name="prefix" Type="Edm.String" Nullable="false"/><Parameter Name="width" Type="Edm.Int32" Nullable="false"/><ReturnType Type="Edm.String"/></Function>
<Function Name="Summary" IsBound="true"><Parameter Name="in" Type="Self.Tickets"/><Parameter Name="prefix" Type="Edm.String" Nullable="false"/><ReturnType Type="Edm.String"/></Function>
<Function Name="Age" IsBound="true"><Parameter Name="in" Type="MockService.Tickets"/><ReturnType Type="Edm.Int64"/></Function>
<Function Name="IsOpen" IsBound="true"><Parameter Name="in" Type="Self.Record"/><ReturnType Type="Edm.Boolean"/></Function>
<Function Name="InRange" IsBound="true"><Parameter Name="in" Type="Self.Tickets"/><Parameter Name="range" Type="Self.Range"/><ReturnType Type="Edm.Boolean"/></Function>
<Function Name="Filtered" IsBound="true"><Parameter Name="in" Type="Self.Tickets"/><Parameter Name="since" Type="Edm.DateTimeOffset"><Annotation Term="Core.OptionalParameter"/></Parameter><Parameter Name="note" Type="Edm.String" Nullable="false"/><ReturnType Type="Edm.String"/></Function>
<Action Name="Hold" IsBound="true"><Parameter Name="in" Type="Self.Tickets"/><Parameter Name="reason" Type="Edm.String"/><Parameter Name="days" Type="Edm.Int32"/><ReturnType Type="Self.Tickets"/></Action>
<Action Name="Close" IsBound="true"><Parameter Name="in" Type="Self.Tickets"/></Action>
<Function Name="CountByStatus" IsBound="true"><Parameter Name="in" Type="Collection(Self.Tickets)"/><Parameter Name="status" Type="Edm.String" Nullable="false"/><ReturnType Type="Edm.Int32"/></Function>
<Function Name="ListByStatus" IsBound="true"><Parameter Name="in" Type="Collection(Self.Tickets)"/><Parameter Name="status" Type="Edm.String" Nullable="false"/><ReturnType Type="Collection(Self.Tickets)"/></Function>
<Action Name="Archive" IsBound="true"><Parameter Name="in" Type="Self.Notes"/></Action>
</Schema>
<Schema Namespace="Other.Service" Alias="O" xmlns="http://docs.oasis-open.org/odata/ns/edm">
<Action Name="Close" IsBound="true"><Parameter Name="in" Type="MockService.Tickets"/></Action>
</Schema>
</edmx:DataServices>
</edmx:Edmx>`;

const V2_METADATA = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata">
<edmx:DataServices m:DataServiceVersion="2.0"><Schema Namespace="ZMOCK_SRV" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">
<EntityType Name="Ticket"><Key><PropertyRef Name="ID"/></Key><Property Name="ID" Type="Edm.Int32" Nullable="false"/></EntityType>
<EntityContainer Name="C" m:IsDefaultEntityContainer="true"><EntitySet Name="Tickets" EntityType="ZMOCK_SRV.Ticket"/></EntityContainer>
</Schema></edmx:DataServices></edmx:Edmx>`;

const operations = parseMetadataForBoundOperations(V4_METADATA);
const schema = parseMetadataSchema(V4_METADATA)!;

describe('bound operations in $metadata', () => {
	it('reads bound actions and functions with namespace, binding type, parameters and return type', () => {
		const hold = operations.find((operation) => operation.name === 'Hold');
		expect(hold).toEqual({
			kind: 'Action',
			name: 'Hold',
			namespace: 'MockService',
			qualifiedName: 'MockService.Hold',
			bindingType: 'MockService.Tickets',
			parameters: [
				{ name: 'reason', type: 'Edm.String', nullable: true, optional: false },
				{ name: 'days', type: 'Edm.Int32', nullable: true, optional: false },
			],
			returnType: 'MockService.Tickets',
		});
		expect(operations.find((operation) => operation.name === 'ListByStatus')).toMatchObject({
			bindingType: 'Collection(MockService.Tickets)',
			returnType: 'Collection(MockService.Tickets)',
		});
		expect(
			operations.find((operation) => operation.name === 'Filtered')?.parameters[0],
		).toMatchObject({ name: 'since', optional: true });
		expect(operations.filter((operation) => operation.name === 'Summary')).toHaveLength(2);
		expect(
			operations.find((operation) => operation.qualifiedName === 'Other.Service.Close'),
		).toBeDefined();
	});

	it('keeps unbound operations out and leaves the Function Import list unchanged', () => {
		expect(operations.some((operation) => operation.name === 'GetCount')).toBe(false);
		expect(parseMetadataForCallables(V4_METADATA).map((callable) => callable.name)).toEqual([
			'GetCount',
		]);
	});

	it('reads the OData version from the Edmx element', () => {
		expect(metadataVersion(V4_METADATA)).toBe('v4');
		expect(metadataVersion(V2_METADATA)).toBe('v2');
		expect(metadataVersion('<root/>')).toBeUndefined();
	});
});

describe('operations of an entity set', () => {
	const names = (entitySet: string, binding: 'entity' | 'collection') =>
		boundOperationsFor(schema, operations, entitySet, binding).map(
			(operation) => operation.qualifiedName,
		);

	it('offers operations bound to the entity type or a base type, most specific first', () => {
		const entity = names('Tickets', 'entity');
		expect(entity).toEqual(
			expect.arrayContaining([
				'MockService.Summary',
				'MockService.Age',
				'MockService.Hold',
				'MockService.IsOpen',
				'Other.Service.Close',
			]),
		);
		expect(entity.indexOf('MockService.IsOpen')).toBeGreaterThan(entity.indexOf('MockService.Age'));
		expect(entity).not.toContain('MockService.CountByStatus');
		expect(entity).not.toContain('MockService.Archive');
	});

	it('offers collection-bound operations for the entity set', () => {
		expect(names('Tickets', 'collection')).toEqual([
			'MockService.CountByStatus',
			'MockService.ListByStatus',
		]);
		expect(names('Unknown', 'entity')).toEqual([]);
	});
});

describe('choosing the operation', () => {
	const entity = boundOperationsFor(schema, operations, 'Tickets', 'entity');

	it('takes a list value, a qualified name or an unambiguous name', () => {
		expect(
			resolveBoundOperation(entity, 'Action::MockService.Hold', {}, 'Tickets', 'entity', node).name,
		).toBe('Hold');
		expect(
			resolveBoundOperation(entity, 'MockService.Age', {}, 'Tickets', 'entity', node).name,
		).toBe('Age');
		expect(
			resolveBoundOperation(entity, 'Hold', { reason: 'x' }, 'Tickets', 'entity', node)
				.qualifiedName,
		).toBe('MockService.Hold');
	});

	it('refuses a name defined in two namespaces', () => {
		expect(() => resolveBoundOperation(entity, 'Close', {}, 'Tickets', 'entity', node)).toThrow(
			/ambiguous/,
		);
		expect(
			resolveBoundOperation(entity, 'Other.Service.Close', {}, 'Tickets', 'entity', node).namespace,
		).toBe('Other.Service');
	});

	it('picks the function overload by its parameter names', () => {
		expect(
			resolveBoundOperation(
				entity,
				'Function::MockService.Summary',
				{ prefix: 'A', width: 3 },
				'Tickets',
				'entity',
				node,
			).parameters,
		).toHaveLength(2);
		expect(
			resolveBoundOperation(
				entity,
				'Function::MockService.Summary',
				{ prefix: 'A' },
				'Tickets',
				'entity',
				node,
			).parameters,
		).toHaveLength(1);
	});

	it('refuses unknown, missing or misbound operations and parameters', () => {
		expect(() =>
			resolveBoundOperation(
				entity,
				'Function::MockService.Age',
				{ extra: 1 },
				'Tickets',
				'entity',
				node,
			),
		).toThrow('Parameters do not match "MockService.Age" (unknown: extra)');
		expect(() =>
			resolveBoundOperation(
				entity,
				'Function::MockService.Summary',
				{ width: 3, bogus: 1 },
				'Tickets',
				'entity',
				node,
			),
		).toThrow('Parameters do not match "MockService.Summary" (unknown: bogus; missing: prefix)');
		let missing: { message?: string; description?: string } = {};
		try {
			resolveBoundOperation(
				entity,
				'Function::MockService.Filtered',
				{},
				'Tickets',
				'entity',
				node,
			);
		} catch (error) {
			missing = error as typeof missing;
		}
		expect(missing.message).toBe('Parameters do not match "MockService.Filtered" (missing: note)');
		expect(missing.description).toContain('since?, note');
		expect(
			resolveBoundOperation(
				entity,
				'Function::MockService.Filtered',
				{ note: 'n' },
				'Tickets',
				'entity',
				node,
			).name,
		).toBe('Filtered');
		expect(() =>
			resolveBoundOperation(
				entity,
				'Function::MockService.CountByStatus',
				{ status: 'x' },
				'Tickets',
				'entity',
				node,
			),
		).toThrow(/No bound action or function/);
	});
});

describe('function parameter literals', () => {
	const param = (type: string, nullable = true) => ({ name: 'p', type, nullable, optional: false });

	it.each([
		['Edm.String', 'A&B/C?', "'A%26B%2FC%3F'"],
		['Edm.String', "O'Brien", "'O''Brien'"],
		['Edm.String', '0500000001', "'0500000001'"],
		['Edm.Int32', 3, '3'],
		['Edm.Int64', '9007199254740993', '9007199254740993'],
		['Edm.Decimal', '175.50', '175.50'],
		['Edm.Double', '1e+3', '1e%2B3'],
		['Edm.Boolean', false, 'false'],
		['Edm.Guid', '0affea7b-c6a5-1fd0-ace8-272875b8d198', '0affea7b-c6a5-1fd0-ace8-272875b8d198'],
		['Edm.Date', '2025-12-31', '2025-12-31'],
		['Edm.DateTimeOffset', '2025-06-30T12:00:00+02:00', '2025-06-30T12:00:00%2B02:00'],
		['Edm.TimeOfDay', '10:15:00', '10:15:00'],
		['Edm.Duration', 'P1DT2H', "duration'P1DT2H'"],
		['Edm.Binary', 'AQID', "binary'AQID'"],
		['Edm.String', null, 'null'],
	])('%s %j → %s', (type, value, expected) => {
		expect(formatFunctionLiteral(param(type), value, node)).toBe(expected);
	});

	it.each([
		['Edm.Int32', '3.5'],
		['Edm.Boolean', 'yes'],
		['Edm.Guid', 'nope'],
		['Edm.Date', '2025-13-01'],
		['Edm.Decimal', '1)'],
		['Edm.String', { a: 1 }],
		['MockService.Range', 1],
		['Collection(Edm.String)', 'a'],
	])('refuses %s %j', (type, value) => {
		expect(() => formatFunctionLiteral(param(type), value, node)).toThrow();
	});

	it('refuses null for a non-nullable parameter', () => {
		expect(() => formatFunctionLiteral(param('Edm.String', false), null, node)).toThrow();
	});
});

/** As n8n does: extractValue unwraps a resource locator { mode, value } */
const asExtracted = (value: unknown, options?: { extractValue?: boolean }) =>
	options?.extractValue && typeof value === 'object' && value !== null && 'value' in value
		? (value as { value: unknown }).value
		: value;

function context(
	operation: string,
	parameters: Record<string, unknown>,
	continueOnFail = false,
): IExecuteFunctions {
	const all: Record<string, unknown> = {
		resource: 'entity',
		operation,
		servicePath: '/service',
		entitySet: 'Tickets',
		entityKey: '1',
		boundOperation: { mode: 'list', value: '' },
		operationParameters: '{}',
		advancedOptions: {},
		...parameters,
	};
	return {
		getInputData: () => [{ json: {} }],
		getNode: () => ({ ...node, parameters: all }),
		getNodeParameter: (
			name: string,
			_index: number,
			fallback: unknown,
			options?: { extractValue?: boolean },
		) => asExtracted(name in all ? all[name] : fallback, options),
		getCredentials: vi.fn().mockResolvedValue({
			host: 'https://sap.example.com',
			version: 'auto',
			authentication: 'basicAuth',
			username: 'user',
		}),
		continueOnFail: () => continueOnFail,
		logger: { debug: vi.fn(), warn: vi.fn() },
	} as unknown as IExecuteFunctions;
}

function serve(
	metadata: unknown,
	answer: (method: string, resource: string) => unknown = () => ({}),
) {
	request.mockImplementation(async (method: string, resource: string) => {
		if (resource === '/$metadata') {
			if (metadata instanceof Error) throw metadata;
			return metadata;
		}
		return answer(method, resource);
	});
}

const calls = () => request.mock.calls.filter(([, resource]) => resource !== '/$metadata');
const run = async (ctx: IExecuteFunctions) => await new SapOData().execute.call(ctx);
const list = (value: string) => ({ mode: 'list', value });

beforeEach(() => {
	request.mockReset();
	MetadataSchemaCache.clear();
});

describe('bound calls through node execution', () => {
	it('calls a function on an entity with typed literals and returns the value', async () => {
		serve(V4_METADATA, () => ({ value: 'A-001' }));
		const [items] = await run(
			context('callEntityOperation', {
				boundOperation: list('Function::MockService.Summary'),
				operationParameters: '{"prefix":"A&B","width":3}',
			}),
		);
		expect(calls().map(([method, resource]) => `${method} ${resource}`)).toEqual([
			"GET /Tickets(1)/MockService.Summary(prefix='A%26B',width=3)",
		]);
		expect(items[0].json).toEqual({ value: 'A-001' });
	});

	it('writes () for a function without parameters and keeps false and 0', async () => {
		serve(V4_METADATA, (_method, resource) =>
			resource.includes('IsOpen') ? { value: false } : { value: '0' },
		);
		const [open] = await run(
			context('callEntityOperation', { boundOperation: list('Function::MockService.IsOpen') }),
		);
		const [age] = await run(
			context('callEntityOperation', { boundOperation: { mode: 'name', value: 'Age' } }),
		);
		expect(calls().map(([, resource]) => resource)).toEqual([
			'/Tickets(1)/MockService.IsOpen()',
			'/Tickets(1)/MockService.Age()',
		]);
		expect(open[0].json).toEqual({ value: false });
		expect(age[0].json).toEqual({ value: 0 });
	});

	it('reads the bound operation picker with extractValue', async () => {
		serve(V4_METADATA, () => ({ value: 0 }));
		const ctx = context('callEntityOperation', { boundOperation: { mode: 'name', value: 'Age' } });
		const read = vi.spyOn(ctx, 'getNodeParameter');
		await run(ctx);
		expect(read).toHaveBeenCalledWith('boundOperation', 0, '', { extractValue: true });
	});

	it('posts an action with its parameters as body and no If-Match without ETag', async () => {
		serve(V4_METADATA, () => ({ ID: 1, Status: 'held', Amount: '12.50' }));
		const [items] = await run(
			context('callEntityOperation', {
				boundOperation: list('Action::MockService.Hold'),
				operationParameters: '{"reason":"wait","days":2}',
			}),
		);
		const [method, resource, body, , , options] = calls()[0];
		expect([method, resource, body]).toEqual([
			'POST',
			'/Tickets(1)/MockService.Hold',
			{ reason: 'wait', days: 2 },
		]);
		expect(options).toEqual({});
		expect(items[0].json).toEqual({ ID: 1, Status: 'held', Amount: 12.5 });
	});

	it('sends the given ETag exactly, also *', async () => {
		serve(V4_METADATA);
		await run(
			context('callEntityOperation', {
				boundOperation: list('Action::MockService.Hold'),
				advancedOptions: { etag: 'W/"20240115"' },
			}),
		);
		await run(
			context('callEntityOperation', {
				boundOperation: list('Action::MockService.Hold'),
				advancedOptions: { etag: '*' },
			}),
		);
		expect(calls().map((call) => call[5])).toEqual([
			{ headers: { 'If-Match': 'W/"20240115"' } },
			{ headers: { 'If-Match': '*' } },
		]);
	});

	describe('ETag of the input item', () => {
		const withItem = (ctx: IExecuteFunctions, json: Record<string, unknown>): IExecuteFunctions =>
			({ ...ctx, getInputData: () => [{ json }] }) as unknown as IExecuteFunctions;
		const hold = (parameters: Record<string, unknown> = {}) =>
			context('callEntityOperation', {
				boundOperation: list('Action::MockService.Hold'),
				...parameters,
			});

		it.each([
			[{ '@odata.etag': 'W/"7"' }, 'W/"7"'],
			[{ __metadata: { etag: 'W/"8"' } }, 'W/"8"'],
		])('sends the ETag of the item %j with an action on an entity', async (json, etag) => {
			serve(V4_METADATA);
			await run(withItem(hold(), json));
			expect(calls()[0][5]).toEqual({ headers: { 'If-Match': etag } });
		});

		it('prefers the ETag field to the ETag of the item', async () => {
			serve(V4_METADATA);
			await run(
				withItem(hold({ advancedOptions: { etag: 'W/"field"' } }), { '@odata.etag': 'W/"item"' }),
			);
			expect(calls()[0][5]).toEqual({ headers: { 'If-Match': 'W/"field"' } });
		});

		it('rejects * from the item before the request', async () => {
			serve(V4_METADATA);
			await expect(run(withItem(hold(), { '@odata.etag': '*' }))).rejects.toThrow(
				/does not have the form of an ETag/,
			);
			expect(calls()).toEqual([]);
		});

		it('sends no If-Match with a function on an entity', async () => {
			serve(V4_METADATA, () => ({ value: true }));
			await run(
				withItem(
					context('callEntityOperation', { boundOperation: list('Function::MockService.IsOpen') }),
					{ '@odata.etag': 'W/"7"' },
				),
			);
			expect(calls()[0][5]).toEqual({});
		});
	});

	it('answers an action without return type and empty body with success', async () => {
		serve(V4_METADATA, () => ({}));
		const [items] = await run(
			context('callEntityOperation', { boundOperation: list('Action::MockService.Close') }),
		);
		expect(items).toEqual([{ json: { success: true }, pairedItem: { item: 0 } }]);
	});

	it('calls collection-bound operations on the entity set; a collection result gives one item per entry', async () => {
		serve(V4_METADATA, (_method, resource) =>
			resource.includes('CountByStatus')
				? { value: 2 }
				: {
						value: [
							{ ID: 1, Amount: '1.50' },
							{ ID: 2, Amount: '2.00' },
						],
					},
		);
		const [count] = await run(
			context('callCollectionOperation', {
				boundOperation: list('Function::MockService.CountByStatus'),
				operationParameters: '{"status":"open"}',
			}),
		);
		const [rows] = await run(
			context('callCollectionOperation', {
				boundOperation: list('Function::MockService.ListByStatus'),
				operationParameters: '{"status":"open"}',
			}),
		);
		expect(calls().map(([, resource]) => resource)).toEqual([
			"/Tickets/MockService.CountByStatus(status='open')",
			"/Tickets/MockService.ListByStatus(status='open')",
		]);
		expect(count[0].json).toEqual({ value: 2 });
		expect(rows).toEqual([
			{ json: { ID: 1, Amount: 1.5 }, pairedItem: { item: 0 } },
			{ json: { ID: 2, Amount: 2 }, pairedItem: { item: 0 } },
		]);
	});

	it('takes the key from a URL like Get', async () => {
		serve(V4_METADATA, () => ({ value: 3 }));
		await run(
			context('callEntityOperation', {
				entityKey: { mode: 'url', value: 'https://sap.example.com/service/Tickets(7)' },
				boundOperation: list('Function::MockService.Age'),
			}),
		);
		expect(calls()[0][1]).toBe('/Tickets(7)/MockService.Age()');
	});

	it('calls a function whose entity set URL names another host, with a warning', async () => {
		serve(V4_METADATA, () => ({ value: 2 }));
		const ctx = context('callCollectionOperation', {
			entitySet: { mode: 'url', value: 'https://proxy.internal/service/Tickets' },
			boundOperation: list('Function::MockService.CountByStatus'),
			operationParameters: '{"status":"open"}',
		});
		const [items] = await run(ctx);
		expect(calls().map(([, resource]) => resource)).toEqual([
			"/Tickets/MockService.CountByStatus(status='open')",
		]);
		expect(items[0].json).toEqual({ value: 2 });
		expect(ctx.logger.warn).toHaveBeenCalledWith(expect.stringContaining('https://proxy.internal'));
	});

	it('stops an action whose entity set URL names another host', async () => {
		serve(V4_METADATA);
		const [items] = await run(
			context(
				'callEntityOperation',
				{
					entitySet: { mode: 'url', value: 'https://backend.internal/service/Tickets' },
					entityKey: '7',
					boundOperation: list('Action::MockService.Close'),
				},
				true,
			),
		);
		expect(calls().filter(([method]) => method !== 'GET')).toHaveLength(0);
		expect(String(items[0].json.error)).toContain(
			'The entity URL names host https://backend.internal, but the credential host is https://sap.example.com',
		);
	});

	it('stops an action whose entity URL names another host', async () => {
		serve(V4_METADATA);
		const [items] = await run(
			context(
				'callEntityOperation',
				{
					entityKey: { mode: 'url', value: 'https://backend.internal/service/Tickets(7)' },
					boundOperation: list('Action::MockService.Close'),
				},
				true,
			),
		);
		expect(calls()).toHaveLength(0);
		expect(String(items[0].json.error)).toContain(
			'The entity URL names host https://backend.internal, but the credential host is https://sap.example.com',
		);
	});

	it.each([
		[
			'an unknown parameter',
			V4_METADATA,
			{ boundOperation: list('Function::MockService.Age'), operationParameters: '{"x":1}' },
			/Parameters do not match/,
		],
		[
			'a missing required parameter',
			V4_METADATA,
			{ boundOperation: list('Function::MockService.CountByStatus') },
			/No bound action or function/,
		],
		[
			'a complex function parameter',
			V4_METADATA,
			{
				boundOperation: list('Function::MockService.InRange'),
				operationParameters: '{"range":{"From":1}}',
			},
			/not supported|Invalid value/,
		],
		[
			'a V2 service',
			V2_METADATA,
			{ boundOperation: list('Function::ZMOCK_SRV.Age') },
			/OData V4 only/,
		],
		[
			'unreadable $metadata',
			Object.assign(new Error('Forbidden'), { httpCode: '403' }),
			{ boundOperation: list('Function::MockService.Age') },
			/The service \$metadata could not be read/,
		],
	])('refuses %s before any request', async (_case, metadata, parameters, message) => {
		serve(metadata);
		const [items] = await run(context('callEntityOperation', parameters, true));
		expect(String(items[0].json.error)).toMatch(message);
		expect(calls()).toHaveLength(0);
	});

	it.each([401, 403])(
		'keeps status %i and the SAP error code when SAP answers the $metadata request',
		async (status) => {
			// What the transport throws for an answer of SAP
			serve(
				Object.assign(
					new NodeApiError(
						node,
						{ message: 'No authorization' },
						{ message: 'No authorization', httpCode: String(status) },
					),
					{ httpStatusCode: status, sapErrorCode: '/IWFND/CM_CONSUMER/101' },
				),
			);
			const [items] = await run(
				context('callEntityOperation', { boundOperation: list('Function::MockService.Age') }, true),
			);
			expect(items[0].json).toMatchObject({
				statusCode: status,
				sapErrorCode: '/IWFND/CM_CONSUMER/101',
			});
			expect(calls()).toHaveLength(0);
		},
	);

	it('gives function hints when the bound call itself fails', async () => {
		// The request helper hands over errors from the ErrorHandler
		serve(V4_METADATA, async (method, resource) => {
			ODataErrorHandler.handleApiError(
				Object.assign(new Error('Request failed'), {
					httpCode: '400',
					context: {
						data: {
							error: { code: '/IWBEP/CM_V4S_RUN/000', message: 'Unspecified provider error' },
						},
					},
				}),
				node,
				{ operation: method, resource },
			);
		});
		const error = (await run(
			context('callEntityOperation', { boundOperation: list('Function::MockService.Age') }),
		).catch((e: unknown) => e)) as NodeApiError;
		expect(error.message).toContain('SAP Error (/IWBEP/CM_V4S_RUN/000)');
		expect(error.description).toMatch(/bound action or function/);
	});
});

describe('bound operation list in the editor', () => {
	function editor(parameters: Record<string, unknown>): ILoadOptionsFunctions {
		const all: Record<string, unknown> = {
			servicePath: '/service',
			entitySet: { mode: 'list', value: 'Tickets' },
			operation: 'callEntityOperation',
			...parameters,
		};
		return {
			getCurrentNodeParameter: (name: string) => all[name],
			getNodeParameter: (_name: string, _i: number, fallback: unknown) => fallback,
			getCredentials: vi.fn().mockResolvedValue({
				host: 'https://sap.example.com',
				authentication: 'basicAuth',
				username: 'user',
			}),
			getNode: () => node,
			logger: { debug: vi.fn(), warn: vi.fn() },
		} as unknown as ILoadOptionsFunctions;
	}
	const search = async (ctx: ILoadOptionsFunctions, filter?: string) =>
		(await sapODataListSearch.boundOperationSearch.call(ctx, filter)).results;

	it('lists the operations of the binding kind once each, filterable', async () => {
		serve(V4_METADATA);
		const entity = await search(editor({}));
		expect(entity.map((r) => r.value)).toEqual(
			expect.arrayContaining([
				'Function::MockService.Summary',
				'Action::MockService.Hold',
				'Action::Other.Service.Close',
			]),
		);
		expect(entity.filter((r) => r.value === 'Function::MockService.Summary')).toHaveLength(1);
		expect(
			(await search(editor({ operation: 'callCollectionOperation' }))).map((r) => r.name),
		).toEqual(['[Function] CountByStatus', '[Function] ListByStatus']);
		expect((await search(editor({}), 'hold')).map((r) => r.value)).toEqual([
			'Action::MockService.Hold',
		]);
	});

	it('fails without entity set and for V2 services instead of offering a selectable row', async () => {
		serve(V4_METADATA);
		await expect(search(editor({ entitySet: { mode: 'list', value: '' } }))).rejects.toThrow(
			'Select a service and an entity set first, or enter the action or function by name',
		);
		MetadataSchemaCache.clear();
		serve(V2_METADATA);
		await expect(search(editor({}))).rejects.toThrow(
			'Bound actions and functions exist in OData V4 only',
		);
	});
});

// Shape of an S/4HANA RAP service: long namespace, alias SAP__self, binding parameter _it
const RAP_METADATA = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
<edmx:DataServices>
<Schema Namespace="com.sap.gateway.srvd_a2x.api_product.v0002" Alias="SAP__self" xmlns="http://docs.oasis-open.org/odata/ns/edm">
<EntityType Name="ProductType"><Key><PropertyRef Name="Product"/></Key><Property Name="Product" Type="Edm.String" Nullable="false" MaxLength="40"/></EntityType>
<Function Name="GetDangerousGoodsDescriptions" IsBound="true" IsComposable="false"><Parameter Name="_it" Type="SAP__self.ProductType" Nullable="false"/><Parameter Name="Language" Type="Edm.String" Nullable="true" MaxLength="2"/><ReturnType Type="Collection(Edm.String)" Nullable="false"/></Function>
<Action Name="Release" IsBound="true"><Parameter Name="_it" Type="Collection(SAP__self.ProductType)" Nullable="false"/><Parameter Name="Note" Type="Edm.String" Nullable="true"/></Action>
<EntityContainer Name="Container"><EntitySet Name="Product" EntityType="SAP__self.ProductType"/></EntityContainer>
</Schema>
</edmx:DataServices>
</edmx:Edmx>`;

describe('edge cases of bound operations', () => {
	it('calls RAP operations under the full namespace for entity and collection binding', async () => {
		serve(RAP_METADATA, () => ({ value: ['Flammable'] }));
		const [items] = await run(
			context('callEntityOperation', {
				entitySet: 'Product',
				entityKey: "'FG126'",
				boundOperation: { mode: 'name', value: 'GetDangerousGoodsDescriptions' },
				operationParameters: '{"Language":"EN"}',
			}),
		);
		await run(
			context('callCollectionOperation', {
				entitySet: 'Product',
				boundOperation: { mode: 'name', value: 'Release' },
			}),
		);
		expect(calls().map(([method, resource]) => `${method} ${resource}`)).toEqual([
			"GET /Product('FG126')/com.sap.gateway.srvd_a2x.api_product.v0002.GetDangerousGoodsDescriptions(Language='EN')",
			'POST /Product/com.sap.gateway.srvd_a2x.api_product.v0002.Release',
		]);
		expect(items).toEqual([{ json: { value: 'Flammable' }, pairedItem: { item: 0 } }]);
	});

	it('requires nullable function parameters; actions may leave them out', async () => {
		serve(RAP_METADATA);
		const [items] = await run(
			context(
				'callEntityOperation',
				{
					entitySet: 'Product',
					entityKey: "'FG126'",
					boundOperation: { mode: 'name', value: 'GetDangerousGoodsDescriptions' },
				},
				true,
			),
		);
		expect(String(items[0].json.error)).toMatch(/Parameters do not match/);
		expect(calls()).toHaveLength(0);
		const entity = boundOperationsFor(schema, operations, 'Tickets', 'entity');
		expect(
			resolveBoundOperation(entity, 'Action::MockService.Hold', {}, 'Tickets', 'entity', node).name,
		).toBe('Hold');
	});

	it.each([
		['Edm.Byte', '-1'],
		['Edm.Byte', '256'],
		['Edm.SByte', '128'],
		['Edm.Int16', '32768'],
		['Edm.Int32', '2147483648'],
		['Edm.Int64', '9223372036854775808'],
		['Edm.Int64', '-9223372036854775809'],
	])('refuses %s %s outside its range', (type, value) => {
		expect(() =>
			formatFunctionLiteral({ name: 'p', type, nullable: true, optional: false }, value, node),
		).toThrow();
	});

	it.each([
		['Edm.Int64', '9223372036854775807'],
		['Edm.Int64', '-9223372036854775808'],
		['Edm.Byte', '255'],
		['Edm.SByte', '-128'],
	])('accepts %s %s at the edge of its range', (type, value) => {
		expect(
			formatFunctionLiteral({ name: 'p', type, nullable: true, optional: false }, value, node),
		).toBe(value);
	});

	it('refuses parameters that are no JSON object and an ETag with a line break', async () => {
		serve(V4_METADATA);
		const [array] = await run(
			context(
				'callEntityOperation',
				{ boundOperation: list('Action::MockService.Close'), operationParameters: '[]' },
				true,
			),
		);
		const [etag] = await run(
			context(
				'callEntityOperation',
				{
					boundOperation: list('Action::MockService.Close'),
					advancedOptions: { etag: 'W/"1"\r\nX-Evil: 1' },
				},
				true,
			),
		);
		expect(String(array[0].json.error)).toMatch(/JSON object/);
		expect(String(etag[0].json.error)).toMatch(/not allowed in a header/);
		expect(calls()).toHaveLength(0);
	});

	it('does not fetch unreachable $metadata again for every item', async () => {
		serve(Object.assign(new Error('Forbidden'), { httpCode: '403' }));
		const ctx = context(
			'callEntityOperation',
			{ boundOperation: list('Function::MockService.Age') },
			true,
		);
		(ctx as unknown as { getInputData: () => unknown[] }).getInputData = () => [
			{ json: {} },
			{ json: {} },
			{ json: {} },
		];
		const [items] = await run(ctx);
		expect(items).toHaveLength(3);
		expect(request.mock.calls.filter(([, resource]) => resource === '/$metadata')).toHaveLength(1);
	});

	it('shows the namespace in the list when a name exists in two namespaces', async () => {
		serve(V4_METADATA);
		const editorCtx = {
			getCurrentNodeParameter: (name: string) =>
				(
					({
						servicePath: '/service',
						entitySet: 'Tickets',
						operation: 'callEntityOperation',
					}) as Record<string, unknown>
				)[name],
			getNodeParameter: (_name: string, _i: number, fallback: unknown) => fallback,
			getCredentials: vi.fn().mockResolvedValue({
				host: 'https://sap.example.com',
				authentication: 'basicAuth',
				username: 'user',
			}),
			getNode: () => node,
			logger: { debug: vi.fn(), warn: vi.fn() },
		} as unknown as ILoadOptionsFunctions;
		const names = (await sapODataListSearch.boundOperationSearch.call(editorCtx)).results.map(
			(r) => r.name,
		);
		expect(names).toEqual(
			expect.arrayContaining([
				'[Action] MockService.Close',
				'[Action] Other.Service.Close',
				'[Action] Hold',
			]),
		);
	});
});
