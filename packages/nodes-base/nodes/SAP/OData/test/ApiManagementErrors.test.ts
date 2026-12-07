import type { Mock } from 'vitest';
import type { IExecuteFunctions } from 'n8n-workflow';
import { normalizeHttpError } from '../helpers/HttpStatus';
import { SapOData } from '../SapOData.node';

vi.mock('@n8n/utils/sleep', () => ({
	sleep: vi.fn().mockResolvedValue(undefined),
}));

const quotaMessage = 'Rate limit quota violation. Quota limit exceeded.';
const quotaCode = 'policies.ratelimit.QuotaViolation';
const faultBody = { fault: { faultstring: quotaMessage, detail: { errorcode: quotaCode } } };

function contextFor(request: Mock, continueOnFail = true): IExecuteFunctions {
	const data: Record<string, Record<string, unknown>> = {};
	const parameters: Record<string, unknown> = {
		resource: 'entity',
		operation: 'getAll',
		servicePath: '/odata/test',
		entitySet: 'Customers',
		returnAll: false,
		limit: 1,
		options: {},
		advancedOptions: { odataVersion: 'v4' },
		authentication: 'sapODataApi',
	};
	return {
		getInputData: () => [{ json: {} }],
		getCredentials: vi.fn().mockResolvedValue({
			host: 'https://sap.example.com',
			authentication: 'basicAuth',
			username: 'test-user',
			password: 'test-password',
		}),
		getNode: () => ({
			id: 'fault-test',
			name: 'SAP OData',
			type: 'sapOData',
			typeVersion: 1,
			position: [0, 0],
			parameters,
		}),
		getNodeParameter: (name: string, _index: number, fallback: unknown) =>
			parameters[name] ?? fallback,
		getWorkflowStaticData: (scope: string) => (data[scope] ??= {}),
		continueOnFail: () => continueOnFail,
		helpers: {
			httpRequestWithAuthentication: (_type: string, options: unknown) => request(options),
		},
		logger: { warn: vi.fn(), debug: vi.fn() },
	} as unknown as IExecuteFunctions;
}

// Shape independently observed at the n8n 2.41.6 boundary in S-31.
function failure(status: number, body: unknown = faultBody): Record<string, unknown> {
	return {
		httpCode: String(status),
		message: 'Request failed',
		description: `Request failed with status code ${status}`,
		context: { data: body },
	};
}

describe('API Management diagnostics at the transport boundary', () => {
	it.each([
		{ context: { data: faultBody } },
		{ response: { data: faultBody } },
		{ response: { body: JSON.stringify(faultBody) } },
		{ error: JSON.stringify(faultBody) },
		{ cause: { response: { data: faultBody } } },
	])('recognizes the fault envelope in helper shape %#', (error) => {
		const normalized = normalizeHttpError(error);
		expect(normalized).toMatchObject({
			upstreamMessage: quotaMessage,
			upstreamErrorCode: quotaCode,
		});
		expect(normalized.sapErrorCode).toBeUndefined();
		expect(normalizeHttpError(normalized)).toBe(normalized);
	});

	it.each([null, [], { faultstring: 42, detail: { errorcode: {} } }, { faultstring: '   ' }])(
		'ignores malformed or empty fault fields (%j)',
		(fault) => {
			const normalized = normalizeHttpError(failure(500, { fault }));
			expect(normalized).not.toHaveProperty('upstreamMessage');
			expect(normalized).not.toHaveProperty('upstreamErrorCode');
		},
	);

	it('does not serialize unknown bodies or retain request details', () => {
		const error = failure(500, { password: 'secret-body', nested: { token: 'secret-token' } });
		error.cause = {
			config: { auth: 'secret-auth' },
			response: { headers: { 'set-cookie': 'secret-cookie' } },
		};
		const normalized = normalizeHttpError(error);
		expect(JSON.stringify(normalized)).not.toContain('secret-');
		expect(normalized).not.toHaveProperty('cause');
		expect(normalized).not.toHaveProperty('upstreamMessage');
	});
});

describe('API Management errors through node execution', () => {
	it.each([400, 401, 403, 404, 405, 409, 429, 500, 502, 503, 504])(
		'preserves the fault text and HTTP %s in Continue on Fail without changing retries',
		async (status) => {
			const request = vi.fn().mockRejectedValue(failure(status));
			const [items] = await new SapOData().execute.call(contextFor(request));
			expect(items).toHaveLength(1);
			expect(items[0]).toMatchObject({
				json: {
					error: expect.stringContaining(quotaMessage),
					statusCode: status,
					sapErrorCode: null,
					context: 'Item 0: entity/getAll',
				},
				pairedItem: { item: 0 },
			});
			expect(items[0].json.error).toContain(quotaCode);
			expect(Object.keys(items[0].json).sort()).toEqual([
				'context',
				'error',
				'sapErrorCode',
				'statusCode',
			]);
			expect(request).toHaveBeenCalledTimes([429, 502, 503, 504].includes(status) ? 3 : 1);
		},
	);

	it('preserves the fault message when Continue on Fail is disabled', async () => {
		const request = vi.fn().mockRejectedValue(failure(500));
		await expect(new SapOData().execute.call(contextFor(request, false))).rejects.toThrow(
			quotaMessage,
		);
		expect(request).toHaveBeenCalledTimes(1);
	});

	it.each([
		{ fault: { faultstring: quotaMessage } },
		{ error: { message: { value: quotaMessage } } },
	])(
		'includes server messages without a code in a fixed HTTP status message (%j)',
		async (body) => {
			const request = vi.fn().mockRejectedValue(failure(500, body));
			const [items] = await new SapOData().execute.call(contextFor(request));
			expect(items[0].json).toMatchObject({
				error: `SAP Internal Server Error: ${quotaMessage}`,
				statusCode: 500,
				sapErrorCode: null,
			});
		},
	);

	it('shows a fault code without a message without labeling it a SAP code', async () => {
		const request = vi
			.fn()
			.mockRejectedValue(failure(500, { fault: { detail: { errorcode: quotaCode } } }));
		const [items] = await new SapOData().execute.call(contextFor(request));
		expect(items[0].json.error).toContain(quotaCode);
		expect(items[0].json.sapErrorCode).toBeNull();
	});

	it('prefers the SAP code over the API Management fault when both envelopes are present', async () => {
		const request = vi.fn().mockRejectedValue(
			failure(500, {
				...faultBody,
				error: { code: '/IWBEP/CM_MGW_RT/999', message: 'Internal server error injected by mock' },
			}),
		);
		const [items] = await new SapOData().execute.call(contextFor(request));
		expect(items[0].json).toMatchObject({
			// A Gateway framework code is no function error
			error: 'SAP Error (/IWBEP/CM_MGW_RT/999): Internal server error injected by mock',
			sapErrorCode: '/IWBEP/CM_MGW_RT/999',
			statusCode: 500,
		});
		expect(request).toHaveBeenCalledTimes(1);
	});

	it('retains the generic status message when there are no recognized diagnostics', async () => {
		const request = vi.fn().mockRejectedValue(failure(500, '<html>secret-login-page</html>'));
		const [items] = await new SapOData().execute.call(contextFor(request));
		expect(items[0].json.error).toBe('SAP Internal Server Error');
		expect(JSON.stringify(items)).not.toContain('secret-login-page');
	});

	it('sanitizes and bounds fault fields without passing sibling fields, cookies or config', async () => {
		const error = failure(500, {
			fault: {
				faultstring:
					'Quota exceeded; APIKey: secret-api Authorization: Bearer secret-auth ' + 'x'.repeat(900),
				detail: { errorcode: 'policy password=secret-code', debug: 'secret-debug' },
				password: 'secret-body',
			},
		});
		error.cause = {
			config: { headers: { Authorization: 'secret-config' } },
			response: { headers: { 'set-cookie': 'secret-cookie' } },
		};
		const request = vi.fn().mockRejectedValue(error);
		const [items] = await new SapOData().execute.call(contextFor(request));
		expect(items[0].json.error).toContain('Quota exceeded');
		expect(JSON.stringify(items)).not.toContain('secret-');
		expect(String(items[0].json.error).length).toBeLessThanOrEqual(515);
	});
});
