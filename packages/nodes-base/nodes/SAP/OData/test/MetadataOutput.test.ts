import type { Mock } from 'vitest';
import type { IExecuteFunctions } from 'n8n-workflow';
import { SapOData } from '../SapOData.node';
import { sapODataProperties } from '../resources';
import { sapODataApiRequest } from '../transport/SapRequest';
import { unwrapV4Value } from '../helpers/ODataVersionHelper';
import { removeMetadata } from '../helpers/TypeConverter';

vi.mock('../transport/SapRequest', async () => ({
	...(await vi.importActual<Record<string, unknown>>('../transport/SapRequest')),
	sapODataApiRequest: vi.fn(),
}));

const request = sapODataApiRequest as Mock;
const etag = 'W/"2026-10-03T00:00:00.000Z"';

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
		resource: 'entity',
		operation,
		servicePath: '/service',
		entitySet: 'Customers',
		entityKey: "'ALFKI'",
		options: {},
		returnAll,
		limit: 2,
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
});
