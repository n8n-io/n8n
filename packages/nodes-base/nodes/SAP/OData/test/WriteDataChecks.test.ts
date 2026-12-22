import type { Mock } from 'vitest';
import type { IExecuteFunctions } from 'n8n-workflow';
import { SapOData } from '../SapOData.node';
import { sapODataApiRequest } from '../transport/SapRequest';

vi.mock('../transport/SapRequest', async () => ({
	...(await vi.importActual<Record<string, unknown>>('../transport/SapRequest')),
	sapODataApiRequest: vi.fn(),
}));

// Data must be one JSON object. An array from an expression stops the item
// before the write request instead of going to SAP as it is.
const request = sapODataApiRequest as Mock;

function execution(operation: 'create' | 'update', data: unknown): IExecuteFunctions {
	const params: Record<string, unknown> = {
		resource: 'entity',
		operation,
		servicePath: '/service',
		entitySet: 'Orders',
		entityKey: "'A'",
		data,
		advancedOptions: { odataVersion: 'v4' },
	};
	return {
		getInputData: () => [{ json: {} }],
		getNode: () => ({
			id: 'write',
			name: 'SAP OData',
			type: 'sapOData',
			typeVersion: 1,
			position: [0, 0],
			parameters: params,
		}),
		getNodeParameter: (name: string, _index: number, fallback: unknown) =>
			name in params ? params[name] : fallback,
		getCredentials: vi.fn().mockResolvedValue({
			host: 'https://sap.example.com',
			authentication: 'basicAuth',
			username: 'user',
		}),
		continueOnFail: () => false,
		logger: { debug: vi.fn(), warn: vi.fn() },
	} as unknown as IExecuteFunctions;
}

const writes = () => request.mock.calls.filter((call) => call[1] !== '/$metadata');

beforeEach(() => {
	request.mockReset();
});

describe('Data of Create and Update', () => {
	it.each(['create', 'update'] as const)(
		'%s stops on an array before the write request',
		async (operation) => {
			await expect(
				new SapOData().execute.call(execution(operation, [{ Name: 'A' }])),
			).rejects.toThrow(/Data must be a JSON object/);
			expect(writes()).toEqual([]);
		},
	);
});
