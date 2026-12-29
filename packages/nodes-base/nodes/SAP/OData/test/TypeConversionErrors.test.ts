import type { Mock } from 'vitest';
import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { applyTypeConversion } from '../helpers/StrategyHelpers';
import { convertDataTypes } from '../helpers/TypeConverter';
import { resolveSchema } from '../transport/MetadataLoader';

vi.mock('../transport/MetadataLoader', async () => ({
	...(await vi.importActual<Record<string, unknown>>('../transport/MetadataLoader')),
	resolveSchema: vi.fn(),
}));

vi.mock('../helpers/TypeConverter', async () => {
	const actual = await vi.importActual<typeof import('../helpers/TypeConverter')>(
		'../helpers/TypeConverter',
	);
	return { ...actual, convertDataTypes: vi.fn(actual.convertDataTypes) };
});

// Only the schema lookup may fail quietly. Any other error in the type
// conversion surfaces instead of returning the rows unconverted.
const schemaLookup = resolveSchema as Mock;
const byShape = convertDataTypes as Mock;

function context(
	getNodeParameter = (_name: string, _index: number, fallback: unknown) => fallback,
): IExecuteFunctions {
	return { getNodeParameter, logger: { debug: vi.fn() } } as unknown as IExecuteFunctions;
}

const rows = (): IDataObject[] => [{ ID: '7', CreatedAt: '/Date(1507161600000)/' }];

beforeEach(() => {
	schemaLookup.mockReset();
	byShape.mockClear();
});

describe('errors in the type conversion', () => {
	it('returns the rows converted by their shape when the schema lookup fails', async () => {
		schemaLookup.mockRejectedValue(new Error('$metadata not reachable'));
		const [row] = (await applyTypeConversion(rows(), context(), 0, {
			entitySet: 'Orders',
		})) as IDataObject[];
		expect(row.ID).toBe('7');
		expect(row.CreatedAt).toMatch(/^2017-10-05T00:00:00/);
	});

	it('throws when the options cannot be read instead of returning raw rows', async () => {
		const failing = context(() => {
			throw new Error('Could not get parameter');
		});
		await expect(applyTypeConversion(rows(), failing, 0, { entitySet: 'Orders' })).rejects.toThrow(
			'Could not get parameter',
		);
	});

	it('throws when a converter fails instead of returning raw rows', async () => {
		schemaLookup.mockResolvedValue(null);
		byShape.mockImplementationOnce(() => {
			throw new Error('converter bug');
		});
		await expect(
			applyTypeConversion(rows(), context(), 0, { entitySet: 'Orders' }),
		).rejects.toThrow('converter bug');
	});
});
