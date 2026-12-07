import type { Mock } from 'vitest';
import type { IExecuteFunctions } from 'n8n-workflow';
import { SapOData } from '../SapOData.node';
import { sapODataProperties } from '../resources';
import { sapODataApiRequest } from '../transport/SapRequest';
import { MetadataSchemaCache } from '../helpers/MetadataSchema';

vi.mock(
	'../transport/SapRequest',
	async () => await (await import('./sapRequestMock')).mockSapRequest(),
);

// Get reads its entity by the shape of the answer, whatever version was
// detected or forced: V2 { d: entity }, V4 the entity itself, also when the
// entity has a property named value.
const request = sapODataApiRequest as Mock;

function context(forced: 'v2' | 'v4'): IExecuteFunctions {
	const all: Record<string, unknown> = {
		resource: 'entity',
		operation: 'get',
		servicePath: '/service',
		entitySet: 'Items',
		entityKey: "'A'",
		options: {},
		advancedOptions: { odataVersion: forced, convertDataTypes: false },
	};
	return {
		getInputData: () => [{ json: {} }],
		getNode: () => ({ id: 'get', name: 'SAP OData', type: 'sapOData', parameters: all }),
		getNodeParameter: (name: string, _index: number, fallback: unknown) =>
			name in all
				? all[name]
				: (sapODataProperties.find((property) => property.name === name)?.default ?? fallback),
		getCredentials: vi.fn().mockResolvedValue({ host: 'https://sap.example.com' }),
		continueOnFail: () => false,
		logger: { debug: vi.fn(), warn: vi.fn() },
	} as unknown as IExecuteFunctions;
}

const entity = async (answer: unknown, forced: 'v2' | 'v4') => {
	request.mockResolvedValue(answer);
	const [items] = await new SapOData().execute.call(context(forced));
	return items.map((item) => item.json);
};

beforeEach(() => {
	request.mockReset();
	MetadataSchemaCache.clear();
});

describe('Get reads its entity by shape', () => {
	it.each(['v2', 'v4'] as const)(
		'takes the entity out of a V2 answer with %s forced',
		async (forced) => {
			const answer = { d: { __metadata: { uri: 'Items(A)' }, ID: 'A', Name: 'Acme' } };
			expect(await entity(answer, forced)).toEqual([{ ID: 'A', Name: 'Acme' }]);
		},
	);

	it.each(['v2', 'v4'] as const)(
		'takes a V4 answer as the entity with %s forced',
		async (forced) => {
			const answer = { '@odata.context': '$metadata#Items/$entity', ID: 'A', Name: 'Acme' };
			expect(await entity(answer, forced)).toEqual([{ ID: 'A', Name: 'Acme' }]);
		},
	);

	it.each(['v2', 'v4'] as const)(
		'keeps a V4 entity with a property named value whole with %s forced',
		async (forced) => {
			const answer = { '@odata.context': '$metadata#Items/$entity', ID: 'A', value: 'abc' };
			expect(await entity(answer, forced)).toEqual([{ ID: 'A', value: 'abc' }]);
		},
	);
});
