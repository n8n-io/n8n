import type { IExecuteFunctions } from 'n8n-workflow';

import { SapOData } from '../SapOData.node';
import { sapODataApiRequest } from '../transport/SapRequest';

vi.mock('../transport/SapRequest', async () => ({
	...(await vi.importActual<Record<string, unknown>>('../transport/SapRequest')),
	sapODataApiRequest: vi.fn(),
}));

const request = sapODataApiRequest as unknown as ReturnType<typeof vi.fn>;

function context(
	operation: 'update' | 'delete',
	etagOption: string,
	itemJson: Record<string, unknown>,
): IExecuteFunctions {
	const params: Record<string, unknown> = {
		resource: 'entity',
		operation,
		servicePath: '/service',
		entitySet: 'Customers',
		entityKey: "'ALFKI'",
		data: '{"Name":"x"}',
		advancedOptions: { odataVersion: 'v2', convertDataTypes: false, etag: etagOption },
		authentication: 'sapODataApi',
	};
	return {
		getInputData: () => [{ json: itemJson }],
		getNode: () => ({ id: 'etag', name: 'SAP OData', type: 'sapOData', parameters: params }),
		getNodeParameter: (name: string, _i: number, fallback: unknown) =>
			name in params ? params[name] : fallback,
		getCredentials: vi.fn().mockResolvedValue({ host: 'https://sap.example.com' }),
		continueOnFail: () => false,
		logger: { debug: vi.fn(), warn: vi.fn() },
	} as unknown as IExecuteFunctions;
}

const sentHeaders = () => {
	const write = request.mock.calls.find((c) => c[0] === 'PATCH' || c[0] === 'DELETE')!;
	return (write[5] as { headers?: Record<string, string> } | undefined)?.headers;
};

describe('If-Match on Update and Delete', () => {
	beforeEach(() => {
		request.mockReset();
		request.mockResolvedValue({ d: { ID: 'ALFKI' } });
	});

	it.each(['update', 'delete'] as const)(
		'%s sends the ETag option when given',
		async (operation) => {
			await new SapOData().execute.call(context(operation, 'W/"7"', {}));
			expect(sentHeaders()).toEqual({ 'If-Match': 'W/"7"' });
		},
	);

	it('sends * only as an explicit choice', async () => {
		await new SapOData().execute.call(context('update', '*', { __metadata: { etag: 'W/"1"' } }));
		expect(sentHeaders()).toEqual({ 'If-Match': '*' });
	});

	it('uses the V2 ETag of the input item when the option is empty', async () => {
		await new SapOData().execute.call(context('update', '', { __metadata: { etag: 'W/"2"' } }));
		expect(sentHeaders()).toEqual({ 'If-Match': 'W/"2"' });
	});

	it('uses the V4 ETag of the input item when the option is empty', async () => {
		await new SapOData().execute.call(context('delete', '', { '@odata.etag': 'W/"3"' }));
		expect(sentHeaders()).toEqual({ 'If-Match': 'W/"3"' });
	});

	it('sends no If-Match without option and without item ETag', async () => {
		await new SapOData().execute.call(context('update', '', { Name: 'x' }));
		expect(sentHeaders()).toBeUndefined();
	});

	it.each(['*', 'bad\nvalue', 'W/"1" extra', '20240115'])(
		'rejects the item ETag %j, which does not have the form of an ETag',
		async (etag) => {
			for (const json of [{ __metadata: { etag } }, { '@odata.etag': etag }]) {
				await expect(new SapOData().execute.call(context('update', '', json))).rejects.toThrow(
					/does not have the form of an ETag/,
				);
			}
			expect(request.mock.calls.filter((c) => c[0] === 'PATCH')).toEqual([]);
		},
	);

	it.each(['W/"datetime\'2024-01-15T10%3A30%3A00\'"', 'W/"\'20240115103000\'"', '"abc"'])(
		'accepts the item ETag %s',
		async (etag) => {
			await new SapOData().execute.call(context('delete', '', { __metadata: { etag } }));
			expect(sentHeaders()).toEqual({ 'If-Match': etag });
		},
	);
});
