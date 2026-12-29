import type { Mock } from 'vitest';
import type { IExecuteFunctions } from 'n8n-workflow';
import { SapOData } from '../SapOData.node';
import { sapODataProperties } from '../resources';
import { sapODataApiRequest, sapODataApiRequestAllItems } from '../transport/SapRequest';
import { unwrapV4Value } from '../helpers/ODataVersionHelper';
import { removeMetadata } from '../helpers/TypeConverter';

vi.mock('../transport/SapRequest', async () => ({
	...(await vi.importActual<Record<string, unknown>>('../transport/SapRequest')),
	sapODataApiRequest: vi.fn(),
	sapODataApiRequestAllItems: vi.fn(),
}));

const request = sapODataApiRequest as Mock;
const requestAll = sapODataApiRequestAllItems as Mock;
const etag = 'W/"2026-10-03T00:00:00.000Z"';
// Declares CreditLimit as Decimal so the typed conversion keeps producing 175.5
const schema = `<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx"><edmx:DataServices>
<Schema Namespace="Model" xmlns="http://docs.oasis-open.org/odata/ns/edm">
<EntityType Name="Customer"><Key><PropertyRef Name="ID"/></Key><Property Name="ID" Type="Edm.String"/><Property Name="CreditLimit" Type="Edm.Decimal" Scale="2"/></EntityType>
<Function Name="GetCustomers"><ReturnType Type="Model.Customer"/></Function>
<EntityContainer Name="Container"><EntitySet Name="Customers" EntityType="Model.Customer"/><FunctionImport Name="GetCustomers" Function="Model.GetCustomers"/></EntityContainer>
</Schema></edmx:DataServices></edmx:Edmx>`;

function entity(version: string): Record<string, any> {
	const metadata =
		version === 'v2'
			? { __metadata: { uri: '/Customers(1)', etag }, __deferred: { uri: '/Customers(1)/Other' } }
			: {
					'@odata.context': '$metadata#Customers/$entity',
					'@odata.etag': etag,
					'@odata.id': 'Customers(1)',
					'@odata.type': '#Model.Customer',
					'@odata.metadataEtag': 'W/"schema"',
				};
	const child = { ID: 'child', ...metadata };
	return {
		ID: 'ALFKI',
		CreditLimit: '175.50',
		...metadata,
		'@custom.note': 'keep',
		Detail: { ...child },
		Orders: version === 'v2' ? { results: [{ ...child }] } : [{ ...child }],
	};
}

function context(
	version: string,
	operation: string,
	remove: boolean | undefined,
	returnAll = false,
	extraOptions = {},
): IExecuteFunctions {
	const parameters: Record<string, unknown> = {
		resource: operation === 'functionImport' ? 'functionImport' : 'entity',
		operation,
		servicePath: '/service',
		entitySet: 'Customers',
		entityKey: "'ALFKI'",
		data: '{"ID":"ALFKI"}',
		options: {},
		returnAll,
		limit: 2,
		functionName: 'Function::GetCustomers',
		functionParameters: '{}',
		advancedOptions: {
			odataVersion: version,
			...(remove === undefined ? {} : { removeMetadata: remove }),
			...extraOptions,
		},
	};
	return {
		getInputData: () => [{ json: {} }],
		getNode: () => ({ id: 'metadata', name: 'SAP OData', type: 'sapOData', parameters }),
		getNodeParameter: (name: string, _index: number, fallback: unknown) =>
			name in parameters
				? parameters[name]
				: (sapODataProperties.find((p) => p.name === name)?.default ?? fallback),
		getCredentials: vi.fn().mockResolvedValue({ host: 'https://sap.example.com' }),
		continueOnFail: () => false,
	} as unknown as IExecuteFunctions;
}

describe.each(['v2', 'v4'])('%s entity metadata output', (version) => {
	beforeEach(() => {
		request.mockReset();
		requestAll.mockReset();
	});

	const cases = ['get', 'getAll', 'getAllPages', 'create', 'update', 'functionImport'].flatMap(
		(operation) => [true, false, undefined].map((remove) => ({ operation, remove })),
	);
	it.each(cases)('$operation with removeMetadata=$remove', async ({ operation, remove }) => {
		const original = entity(version);
		const snapshot = JSON.stringify(original);
		const collection = operation === 'getAll' || operation === 'getAllPages';
		const response =
			version === 'v2'
				? { d: collection ? { results: [original, original], __count: '2' } : original }
				: collection
					? {
							'@odata.context': '$metadata#Customers',
							'@odata.count': 2,
							value: [original, original],
						}
					: original;
		request.mockImplementation(async (_method: string, resource: string) =>
			resource === '/$metadata' ? schema : response,
		);
		requestAll.mockResolvedValue([original, original]);
		const [items] = await new SapOData().execute.call(
			context(
				version,
				operation === 'getAllPages' ? 'getAll' : operation,
				remove,
				operation === 'getAllPages',
			),
		);
		expect(items).toHaveLength(collection ? 2 : 1);
		for (const item of items) {
			const value = item.json as Record<string, any>;
			expect(value.ID).toBe('ALFKI');
			expect(value.CreditLimit).toBe(175.5); // Decimal by schema.
			expect(value['@custom.note']).toBe('keep');
			expect(value['@odata.count']).toBeUndefined(); // No new collection envelope.
			expect(item.pairedItem).toEqual({ item: 0 });
			for (const obj of [value, value.Detail, value.Orders[0]]) {
				// The ETag of the returned entity stays; expanded objects keep no metadata
				const actual = version === 'v2' ? obj.__metadata?.etag : obj['@odata.etag'];
				expect(actual).toBe(remove === false || obj === value ? etag : undefined);
				if (version === 'v2' && remove !== false && obj === value) {
					expect(obj.__metadata).toEqual({ etag });
				}
				if (version === 'v4') {
					for (const key of ['context', 'id', 'type', 'metadataEtag']) {
						expect(obj[`@odata.${key}`]).toBe(
							remove === false ? original[`@odata.${key}`] : undefined,
						);
					}
				} else {
					expect(obj.__deferred).toEqual(remove === false ? original.__deferred : undefined);
				}
			}
		}
		expect(JSON.stringify(original)).toBe(snapshot);
	});
});

describe('metadata boundary cases', () => {
	it('extracts a V4 entity without deleting annotations', () => {
		const response = entity('v4');
		expect(unwrapV4Value(response)).toEqual(response);
	});
	it('extracts only collection items, leaving wrapper metadata out of the item contract', () => {
		const items = [entity('v4')];
		expect(unwrapV4Value({ value: items, '@odata.count': 1 })).toEqual(items);
	});
	it('applies the exact @odata. prefix recursively without deleting custom or property annotations', () => {
		const data = {
			'@odata.future': 'remove',
			'@custom.note': 'keep',
			'Price@odata.type': '#Decimal',
			'@etag': 'short-form',
			child: [{ '@odata.id': 'remove', ID: 1 }, null],
		};
		expect(removeMetadata(data)).toEqual({
			'@custom.note': 'keep',
			'Price@odata.type': '#Decimal',
			'@etag': 'short-form',
			child: [{ ID: 1 }, null],
		});
	});
	it.each([true, false])(
		'preserves scalar function output with removeMetadata=%s',
		async (remove) => {
			request.mockResolvedValue({ '@odata.context': '$metadata#Edm.Int32', value: 7 });
			const [items] = await new SapOData().execute.call(context('v4', 'functionImport', remove));
			expect(items[0].json).toEqual({ value: 7 });
		},
	);
	it.each(['get', 'create', 'update', 'functionImport'])(
		'keeps a V4 entity with a property named value for %s',
		async (operation) => {
			request.mockResolvedValue({
				'@odata.context': '$metadata#Customers/$entity',
				ID: 'ALFKI',
				value: 42,
				unit: 'kg',
			});
			const [items] = await new SapOData().execute.call(context('v4', operation, true));
			expect(items[0].json).toEqual({ ID: 'ALFKI', value: 42, unit: 'kg' });
		},
	);
	it.each([
		{ removeMetadata: true },
		{ removeMetadata: false },
		{ removeMetadata: true, convertDataTypes: false },
	])(
		'keeps count and next link of a paged expanded V2 collection with %o',
		async ({ removeMetadata: remove, convertDataTypes }) => {
			const next = 'https://sap.example.com/service/Customers(1)/Orders?$skiptoken=2';
			request.mockResolvedValue({
				d: {
					__metadata: { uri: '/Customers(1)', etag },
					ID: 'ALFKI',
					Orders: {
						results: [{ ID: 'O1', __metadata: { uri: '/Orders(1)' } }],
						__count: '2',
						__next: next,
					},
				},
			});
			const options = convertDataTypes === undefined ? {} : { convertDataTypes };
			const [items] = await new SapOData().execute.call(
				context('v2', 'get', remove, false, options),
			);
			const value = items[0].json as Record<string, any>;
			expect(value.Orders).toEqual([
				remove ? { ID: 'O1' } : { ID: 'O1', __metadata: { uri: '/Orders(1)' } },
			]);
			expect(value['Orders@odata.count']).toBe(2);
			expect(value['Orders@odata.nextLink']).toBe(next);
			expect(value.__metadata).toEqual(remove ? { etag } : { uri: '/Customers(1)', etag });
		},
	);
	it.each([true, false])(
		'reports an empty update response as success with removeMetadata=%s',
		async (remove) => {
			request.mockResolvedValue({});
			const [items] = await new SapOData().execute.call(context('v4', 'update', remove));
			expect(items[0].json).toEqual({ success: true });
		},
	);
	it('does not couple metadata removal to type conversion', async () => {
		request.mockResolvedValue(entity('v4'));
		const ctx = context('v4', 'get', true, false, { convertDataTypes: false });
		const [items] = await new SapOData().execute.call(ctx);
		expect(items[0].json.CreditLimit).toBe('175.50');
		expect(items[0].json['@odata.etag']).toBe(etag);
		expect(items[0].json['@odata.context']).toBeUndefined();
	});
});
