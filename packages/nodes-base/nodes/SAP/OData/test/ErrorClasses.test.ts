import type { IExecuteFunctions } from 'n8n-workflow';
import { NodeApiError, NodeOperationError } from 'n8n-workflow';

import { SapOData } from '../SapOData.node';

vi.mock('@n8n/utils/sleep', () => ({
	sleep: vi.fn().mockResolvedValue(undefined),
}));

function context(
	parameters: Record<string, unknown>,
	request: (options: { method?: string }) => Promise<unknown>,
) {
	const all: Record<string, unknown> = {
		resource: 'entity',
		operation: 'get',
		servicePath: '/odata/test',
		entitySet: 'Customers',
		entityKey: "'ALFKI'",
		options: {},
		advancedOptions: { odataVersion: 'v4', convertDataTypes: false },
		authentication: 'sapODataApi',
		...parameters,
	};
	const data: Record<string, Record<string, unknown>> = {};
	return {
		getInputData: () => [{ json: {} }],
		getNode: () => ({ id: 'cls', name: 'SAP OData', type: 'sapOData', parameters: all }),
		getNodeParameter: (name: string, _i: number, fallback: unknown) =>
			name in all ? all[name] : fallback,
		getCredentials: vi.fn().mockResolvedValue({
			host: 'https://sap.example.com',
			authentication: 'basicAuth',
			username: 'u',
			password: 'p',
		}),
		getWorkflowStaticData: (scope: string) => (data[scope] ??= {}),
		continueOnFail: () => false,
		helpers: {
			httpRequestWithAuthentication: async (_type: string, options: { method?: string }) =>
				await request(options),
		},
		logger: { debug: vi.fn(), warn: vi.fn() },
	} as unknown as IExecuteFunctions;
}

describe('error classes', () => {
	it('throws NodeApiError with the SAP message when SAP answers an error', async () => {
		const request = vi.fn(async () => {
			throw Object.assign(new Error('Request failed with status code 400'), {
				httpCode: '400',
				context: {
					data: {
						error: {
							code: '/IWBEP/CM_MGW_RT/022',
							message: { value: 'Customer name is required' },
							innererror: {
								errordetails: [{ code: 'ZX/001', message: 'Name empty', severity: 'error' }],
							},
						},
					},
				},
			});
		});
		const error = (await new SapOData().execute
			.call(context({}, request))
			.catch((e: unknown) => e)) as NodeApiError;
		expect(error).toBeInstanceOf(NodeApiError);
		expect(error).not.toBeInstanceOf(NodeOperationError);
		expect(error.message).toContain('Customer name is required');
		expect(error.message).toContain('/IWBEP/CM_MGW_RT/022');
		expect(String(error.description)).toContain('Status Code: 400');
		expect(String(error.description)).toContain('Name empty');
	});

	it('throws NodeOperationError for an input problem before any request', async () => {
		const request = vi.fn();
		const error = (await new SapOData().execute
			.call(context({ entityKey: '' }, request))
			.catch((e: unknown) => e)) as NodeOperationError;
		expect(error).toBeInstanceOf(NodeOperationError);
		expect(error).not.toBeInstanceOf(NodeApiError);
		expect(error.message).toMatch(/Item 0: entity\/get/);
		expect(request).not.toHaveBeenCalled();
	});

	it('throws NodeApiError on a network failure', async () => {
		const request = vi
			.fn()
			.mockRejectedValue(
				Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
			);
		const error = (await new SapOData().execute
			.call(context({ operation: 'getAll', returnAll: false, limit: 1 }, request))
			.catch((e: unknown) => e)) as NodeApiError;
		expect(error).toBeInstanceOf(NodeApiError);
		expect(error.message).toMatch(/Connection Refused/);
	});
});
