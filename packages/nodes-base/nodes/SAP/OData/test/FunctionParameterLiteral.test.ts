import type { Mock } from 'vitest';
import type { IExecuteFunctions } from 'n8n-workflow';
import { MetadataSchemaCache } from '../helpers/MetadataSchema';
import { SapOData } from '../SapOData.node';
import { sapODataProperties } from '../resources';
import { sapODataApiRequest } from '../transport/SapRequest';

vi.mock('../transport/SapRequest', async () => ({
	...(await vi.importActual<Record<string, unknown>>('../transport/SapRequest')),
	sapODataApiRequest: vi.fn(),
}));

// A function parameter without quotes goes into the URL as written, so its
// value must have the literal form of a number, date, time, boolean or GUID
const request = sapODataApiRequest as Mock;
const V2_METADATA = `<Schema Namespace="Example"><EntityContainer>
  <FunctionImport Name="Reserve" m:HttpMethod="GET">
    <Parameter Name="Quantity" Type="Edm.Int32" Mode="In"/>
    <Parameter Name="Price" Type="Edm.Decimal" Mode="In"/>
    <Parameter Name="Active" Type="Edm.Boolean" Mode="In"/>
    <Parameter Name="Plant" Type="Edm.String" Mode="In"/>
  </FunctionImport>
</EntityContainer></Schema>`;

/** As n8n does: extractValue unwraps a resource locator { mode, value } */
const asExtracted = (value: unknown, options?: { extractValue?: boolean }) =>
	options?.extractValue && typeof value === 'object' && value !== null && 'value' in value
		? (value as { value: unknown }).value
		: value;

function execution(functionParameters: string): IExecuteFunctions {
	const params: Record<string, unknown> = {
		resource: 'functionImport',
		operation: 'functionImport',
		functionName: { mode: 'list', value: 'FunctionImport::Reserve' },
		functionParameters,
		servicePath: '/service',
		advancedOptions: { odataVersion: 'v2' },
	};
	return {
		getInputData: () => [{ json: {} }],
		getNode: () => ({ id: 'literal', name: 'SAP OData', type: 'sapOData', parameters: params }),
		getCredentials: vi.fn().mockResolvedValue({ host: 'https://sap.example.com' }),
		getNodeParameter: (
			name: string,
			_i: number,
			fallback: unknown,
			options?: { extractValue?: boolean },
		) =>
			asExtracted(
				name in params
					? params[name]
					: (sapODataProperties.find((p) => p.name === name)?.default ?? fallback),
				options,
			),
		continueOnFail: () => false,
	} as unknown as IExecuteFunctions;
}

async function run(parameters: Record<string, unknown>) {
	request.mockImplementation(async (_method: string, resource: string) =>
		resource === '/$metadata' ? V2_METADATA : { d: { Reserve: 1 } },
	);
	await new SapOData().execute.call(execution(JSON.stringify(parameters)));
	return request.mock.calls.filter((call) => call[1] !== '/$metadata').map((call) => call[1]);
}

beforeEach(() => {
	request.mockReset();
	MetadataSchemaCache.clear();
});

describe('function import parameters without quotes', () => {
	it.each([
		[{ Quantity: 5 }, '/Reserve?Quantity=5'],
		[{ Quantity: '5' }, '/Reserve?Quantity=5'],
		[{ Quantity: -5 }, '/Reserve?Quantity=-5'],
		[{ Quantity: null }, '/Reserve?Quantity=null'],
		[{ Price: '12.50' }, '/Reserve?Price=12.50M'],
		[{ Active: true }, '/Reserve?Active=true'],
		[{ Plant: '1000' }, "/Reserve?Plant='1000'"],
		[{ Plant: 'A&B=1' }, "/Reserve?Plant='A%26B%3D1'"],
	])('sends %j as %s', async (parameters, expected) => {
		expect(await run(parameters)).toEqual([expected]);
	});

	it.each([
		[{ Quantity: '1&Plant=2' }, 'Quantity'],
		[{ Quantity: '1 2' }, 'Quantity'],
		[{ Quantity: 'abc' }, 'Quantity'],
		[{ Price: '1.5?x' }, 'Price'],
		[{ Active: 'yes' }, 'Active'],
		// An array or object would go out as made-up text, '1,2' or '[object Object]'
		[{ Plant: [1, 2] }, 'Plant'],
		[{ Plant: { a: 1 } }, 'Plant'],
	])('rejects %j before the request', async (parameters, name) => {
		await expect(run(parameters)).rejects.toThrow(
			`Parameter ${name} has a value that does not fit its type`,
		);
		expect(request.mock.calls.filter((call) => call[1] !== '/$metadata')).toEqual([]);
	});
});
