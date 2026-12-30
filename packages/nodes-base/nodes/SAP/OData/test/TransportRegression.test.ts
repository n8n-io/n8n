import type { Mock } from 'vitest';
import type { IExecuteFunctions, JsonObject } from 'n8n-workflow';
import { deepCopy, NodeApiError } from 'n8n-workflow';
import { executeRequest } from '../transport/ApiClient';
import { getCsrfToken } from '../transport/SapRequest';
import captures from './fixtures/n8n-2.41-errors.json';
import { rejection } from './rejection';

vi.mock('@n8n/utils/sleep', () => ({
	sleep: vi.fn().mockResolvedValue(undefined),
}));

// Reduced, sanitized transport captures from n8n 2.41.6, 2026-10-03.
function captured(prefix: string): any {
	return deepCopy(captures.find((item) => item.case.startsWith(prefix))!.error);
}

const servicePath = '/odata/test';
function contextFor(request: Mock, version = 'v4'): IExecuteFunctions {
	const data: Record<string, any> = {};
	return {
		getCredentials: vi.fn().mockResolvedValue({
			host: 'https://sap.example.com',
			authentication: 'basicAuth',
			username: 'test-user',
			password: 'test-password',
			sapClient: '100',
		}),
		getNode: () => ({
			id: 'transport-test',
			name: 'SAP OData',
			type: 'sapOData',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		}),
		getNodeParameter: (name: string, _index: number, fallback: unknown) =>
			name === 'advancedOptions'
				? { odataVersion: version, sapLanguage: 'DE' }
				: name === 'servicePath'
					? servicePath
					: name === 'authentication'
						? 'sapODataApi'
						: fallback,
		getWorkflowStaticData: (scope: string) => (data[scope] ??= {}),
		helpers: {
			httpRequestWithAuthentication: (_type: string, options: unknown) => request(options),
		},
		logger: { warn: vi.fn(), debug: vi.fn() },
	} as unknown as IExecuteFunctions;
}

describe('captured n8n transport errors', () => {
	it.each(['VALID', undefined])(
		'does not replay authorization 403 with token %s',
		async (csrfToken) => {
			const request = vi.fn().mockRejectedValue(captured('A-12'));
			await expect(
				executeRequest.call(contextFor(request), {
					method: 'POST',
					resource: 'Customers',
					servicePath,
					csrfToken,
				}),
			).rejects.toMatchObject({ httpStatusCode: 403, sapErrorCode: '/IWFND/CM_MGW/005' });
			expect(request).toHaveBeenCalledTimes(1);
		},
	);

	it.each(['VALID', undefined])(
		'does not replay an ambiguous 403 with token %s',
		async (csrfToken) => {
			const request = vi.fn().mockRejectedValue({ httpCode: '403', message: 'Forbidden' });
			await expect(
				executeRequest.call(contextFor(request), {
					method: 'POST',
					resource: 'Customers',
					servicePath,
					csrfToken,
				}),
			).rejects.toMatchObject({ httpStatusCode: 403 });
			expect(request).toHaveBeenCalledTimes(1);
		},
	);

	it.each(['S-04', 'S-05'])('preserves SAP details from %s', async (prefix) => {
		const error = captured(prefix);
		const sap = error.context.data.error;
		const request = vi.fn().mockRejectedValue(error);
		await expect(
			executeRequest.call(contextFor(request), {
				method: 'GET',
				resource: 'Customers',
				servicePath,
			}),
		).rejects.toMatchObject({
			httpStatusCode: Number(error.httpCode),
			sapErrorCode: sap.code,
			message: expect.stringContaining(
				typeof sap.message === 'string' ? sap.message : sap.message.value,
			),
		});
	});

	it('normalizes the final error after three 429 attempts', async () => {
		const request = vi.fn().mockRejectedValue(captured('N-06'));
		await expect(
			executeRequest.call(contextFor(request), {
				method: 'GET',
				resource: 'Customers',
				servicePath,
			}),
		).rejects.toMatchObject({ httpStatusCode: 429, sapErrorCode: '/IWFND/CM_MGW/429' });
		expect(request).toHaveBeenCalledTimes(3);
	});

	it.each(['S-14a', 'A-19e'])('retries GET network failure %s three times', async (prefix) => {
		const request = vi.fn().mockRejectedValue(captured(prefix));
		await expect(
			executeRequest.call(contextFor(request), {
				method: 'GET',
				resource: 'Customers',
				servicePath,
			}),
		).rejects.toThrow();
		expect(request).toHaveBeenCalledTimes(3);
	});

	it.each(['POST', 'PATCH'])('does not retry %s on a network error', async (method) => {
		const request = vi.fn().mockRejectedValue(captured('S-14a'));
		await expect(
			executeRequest.call(contextFor(request), {
				method,
				resource: 'Customers',
				servicePath,
			}),
		).rejects.toThrow();
		expect(request).toHaveBeenCalledTimes(1);
	});

	it('supports n8n errors without cause via context.data', async () => {
		const error = captured('S-04');
		delete error.cause;
		const request = vi.fn().mockRejectedValue(error);
		await expect(
			executeRequest.call(contextFor(request), {
				method: 'GET',
				resource: 'Customers',
				servicePath,
			}),
		).rejects.toMatchObject({ httpStatusCode: 500, sapErrorCode: '/IWBEP/CM_MGW_RT/999' });
	});

	it('recognizes a network code in httpCode without a cause', async () => {
		const request = vi.fn().mockRejectedValue({ httpCode: 'ECONNREFUSED', message: 'Unavailable' });
		await expect(
			executeRequest.call(contextFor(request), {
				method: 'GET',
				resource: 'Customers',
				servicePath,
			}),
		).rejects.toThrow('Connection Refused');
		expect(request).toHaveBeenCalledTimes(3);
	});

	it('supports a raw Axios error without the n8n wrapper', async () => {
		const request = vi.fn().mockRejectedValue(captured('S-04').cause);
		await expect(
			executeRequest.call(contextFor(request), {
				method: 'GET',
				resource: 'Customers',
				servicePath,
			}),
		).rejects.toMatchObject({ httpStatusCode: 500, sapErrorCode: '/IWBEP/CM_MGW_RT/999' });
	});

	it('does not leak request config, response cookies or secrets in SAP messages', async () => {
		const error = captured('S-05');
		error.context.data.error.message = 'Rejected APIKey: secret-sap-value';
		error.cause.config = { headers: { Authorization: 'Bearer secret-auth-value' } };
		error.cause.response.headers['set-cookie'] = 'sid=secret-cookie-value';
		const request = vi.fn().mockRejectedValue(error);
		const result = await executeRequest
			.call(contextFor(request), {
				method: 'GET',
				resource: 'Customers',
				servicePath,
			})
			.catch((e) => e);
		const output = JSON.stringify(result) + result.message + result.description;
		for (const secret of ['secret-sap-value', 'secret-auth-value', 'secret-cookie-value']) {
			expect(output).not.toContain(secret);
		}
	});
});

// The real n8n wrapper: httpRequestWithAuthentication throws
// new NodeApiError(node, axiosError); the constructor keeps the Axios error
// as cause, takes the status from response.status and copies the body to
// context.data (n8n-workflow node-api.error.js)
class AxiosError extends Error {
	isAxiosError = true;
	response: { status: number; headers: Record<string, string>; data: unknown };
	constructor(status: number, headers: Record<string, string>, data: unknown) {
		super(`Request failed with status code ${status}`);
		this.response = { status, headers, data };
	}
}
const node = {
	id: 'transport-test',
	name: 'SAP OData',
	type: 'sapOData',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
} as never;
const sapBody = {
	error: { code: '/IWFND/CM_MGW/005', message: { lang: 'en', value: 'No authorization' } },
};
// n8n-workflow 2.x keeps the Axios error as `cause` (probed against 2.41.2,
// the n8n runtime in use); the 1.120 devDependency used here runs the
// same constructor but does not retain it, so the link is restored to the
// runtime shape after construction. Without the link no renewal happens,
// which the README documents for such n8n versions.
const wrapped = (headers: Record<string, string>) => {
	const axiosError = new AxiosError(403, headers, sapBody);
	const error = new NodeApiError(node, axiosError as unknown as JsonObject);
	if (!error.cause)
		Object.defineProperty(error, 'cause', {
			value: axiosError,
			enumerable: false,
			configurable: true,
		});
	return error;
};
const tokenFetch = (token: string) => ({
	statusCode: 200,
	headers: { 'x-csrf-token': token, 'set-cookie': ['sid=s; Path=/'] },
	body: {},
});

describe('403 through the real NodeApiError wrapper', () => {
	it('renews the token once on Required and replays the write', async () => {
		const request = vi
			.fn()
			.mockRejectedValueOnce(wrapped({ 'x-csrf-token': 'Required' }))
			.mockResolvedValueOnce(tokenFetch('FRESH'))
			.mockResolvedValueOnce({ statusCode: 201, headers: {}, body: { ID: '1' } });
		await expect(
			executeRequest.call(contextFor(request), {
				method: 'POST',
				resource: 'Customers',
				servicePath,
				csrfToken: 'STALE',
			}),
		).resolves.toEqual({ ID: '1' });
		expect(request.mock.calls.map((c) => c[0].method)).toEqual(['POST', 'GET', 'POST']);
		expect(request.mock.calls[2][0].headers['X-CSRF-Token']).toBe('FRESH');
	});

	it('stops after one renewal when Required repeats and keeps the SAP code', async () => {
		const request = vi
			.fn()
			.mockRejectedValueOnce(wrapped({ 'x-csrf-token': 'Required' }))
			.mockResolvedValueOnce(tokenFetch('FRESH'))
			.mockRejectedValueOnce(wrapped({ 'x-csrf-token': 'Required' }));
		await expect(
			executeRequest.call(contextFor(request), {
				method: 'POST',
				resource: 'Customers',
				servicePath,
				csrfToken: 'STALE',
			}),
		).rejects.toMatchObject({ httpStatusCode: 403, sapErrorCode: '/IWFND/CM_MGW/005' });
		expect(request.mock.calls.map((c) => c[0].method)).toEqual(['POST', 'GET', 'POST']);
	});

	it('does not replay an authorization 403 without the marker and keeps the SAP code', async () => {
		const request = vi.fn().mockRejectedValue(wrapped({ 'content-type': 'application/json' }));
		const error = await rejection(
			executeRequest.call(contextFor(request), {
				method: 'POST',
				resource: 'Customers',
				servicePath,
				csrfToken: 'VALID',
			}),
		);
		expect(error).toMatchObject({ httpStatusCode: 403, sapErrorCode: '/IWFND/CM_MGW/005' });
		expect(error.message).toContain('No authorization');
		expect(request).toHaveBeenCalledTimes(1);
	});
});

describe('CSRF fetch and one-time renewal with the same SAP context', () => {
	it.each(['v2', 'v4', 'auto'])(
		'sends the SAP context on initial and renewal fetches (%s)',
		async (version) => {
			const request = vi
				.fn()
				.mockResolvedValueOnce({
					statusCode: 200,
					headers: { 'x-csrf-token': 'INITIAL', 'set-cookie': ['sid=first; Path=/'] },
					body: {},
				})
				.mockRejectedValueOnce(captured('A-11'))
				.mockResolvedValueOnce({
					statusCode: 200,
					headers: { 'x-csrf-token': 'FRESH', 'set-cookie': ['sid=second; Path=/'] },
					body: {},
				})
				.mockResolvedValueOnce({ statusCode: 201, headers: {}, body: { ID: '1' } });
			const context = contextFor(request, version);
			const csrfToken = await getCsrfToken.call(context, 'https://sap.example.com', servicePath);
			await expect(
				executeRequest.call(context, {
					method: 'POST',
					resource: 'Customers',
					servicePath,
					csrfToken,
				}),
			).resolves.toEqual({ ID: '1' });
			expect(request).toHaveBeenCalledTimes(4);
			for (const index of [0, 2]) {
				const options = request.mock.calls[index][0];
				expect(options.headers).toMatchObject({
					'X-CSRF-Token': 'Fetch',
					'sap-language': 'DE',
				});
				expect(options.headers).not.toHaveProperty('sap-client');
				expect(options.url).toMatch(/[?&]sap-client=100(?:&|$)/);
				if (version !== 'v2') {
					expect(options.headers.DataServiceVersion).toBeUndefined();
					expect(options.headers.MaxDataServiceVersion).toBeUndefined();
				}
			}
			expect(request.mock.calls[1][0].headers).toMatchObject({
				'X-CSRF-Token': 'INITIAL',
				Cookie: 'sid=first',
			});
			expect(request.mock.calls[3][0].headers).toMatchObject({
				'X-CSRF-Token': 'FRESH',
				Cookie: 'sid=second',
			});
		},
	);

	it('stops after one renewal if the second write is also rejected', async () => {
		const request = vi
			.fn()
			.mockRejectedValueOnce(captured('A-11'))
			.mockResolvedValueOnce({ statusCode: 200, headers: { 'x-csrf-token': 'FRESH' }, body: {} })
			.mockRejectedValueOnce(captured('A-11'));
		await expect(
			executeRequest.call(contextFor(request), {
				method: 'POST',
				resource: 'Customers',
				servicePath,
				csrfToken: 'STALE',
			}),
		).rejects.toMatchObject({ httpStatusCode: 403 });
		expect(request.mock.calls.map((call) => call[0].method)).toEqual(['POST', 'GET', 'POST']);
	});

	it('does not replay the write when CSRF renewal fails, and logs the safe SAP text', async () => {
		const request = vi
			.fn()
			.mockRejectedValueOnce(captured('A-11'))
			.mockRejectedValueOnce(captured('S-04'));
		const context = contextFor(request);
		await expect(
			executeRequest.call(context, {
				method: 'POST',
				resource: 'Customers',
				servicePath,
				csrfToken: 'STALE',
			}),
		).rejects.toMatchObject({ httpStatusCode: 403 });
		expect(request.mock.calls.map((call) => call[0].method)).toEqual(['POST', 'GET']);
		expect(context.logger.warn).toHaveBeenCalledWith(
			expect.stringContaining('Internal server error injected by mock'),
		);
	});
});
