import type { Mock, MockInstance } from 'vitest';
import type { IExecuteFunctions } from 'n8n-workflow';
import { executeRequest } from '../transport/ApiClient';
import { getCsrfToken } from '../transport/SapRequest';
import { SapGatewayCompat } from '../helpers/SapGatewayCompat';
import { SapGatewaySessionManager } from '../helpers/SapGatewaySession';

vi.mock('@n8n/utils/sleep', () => ({
	sleep: vi.fn().mockResolvedValue(undefined),
}));

const SERVICE_PATH = '/sap/opu/odata/SAP/TEST_SRV';

interface IContextOptions {
	authentication?: string;
	httpRequestWithAuthentication?: Mock;
	credentials?: Record<string, unknown>;
	advancedOptions?: Record<string, unknown>;
}

function createContext(httpRequest: Mock, options: IContextOptions = {}): IExecuteFunctions {
	const staticData: Record<string, Record<string, unknown>> = {};
	const authentication = options.authentication ?? 'sapODataApi';
	return {
		getCredentials: vi.fn().mockResolvedValue(
			options.credentials ?? {
				host: 'https://sap.example.com',
				authentication: 'basicAuth',
				username: 'user',
				password: 'pass',
			},
		),
		getNode: vi.fn().mockReturnValue({
			name: 'SAP OData',
			type: 'n8n-nodes-sap-odata.sapOData',
			id: 'node-1',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		}),
		getNodeParameter: vi.fn((name: string, _index: number, fallback?: unknown) => {
			if (name === 'authentication') return authentication;
			if (name === 'advancedOptions') return options.advancedOptions ?? {};
			return fallback ?? {};
		}),
		getWorkflowStaticData: vi.fn((scope: string) => {
			staticData[scope] = staticData[scope] ?? {};
			return staticData[scope];
		}),
		helpers: {
			httpRequest,
			// Every request runs through the authenticated helper; unless a test
			// inspects the credential type, the fixture forwards the request
			// options to the plain mock so assertions stay on `httpRequest`
			httpRequestWithAuthentication:
				options.httpRequestWithAuthentication ??
				vi.fn(async (_credentialType: string, requestOptions: unknown) =>
					httpRequest(requestOptions),
				),
		},
		logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
	} as unknown as IExecuteFunctions;
}

function httpError(statusCode: number): Error {
	const error = new Error(`HTTP ${statusCode}`) as Error & { statusCode: number };
	error.statusCode = statusCode;
	return error;
}

function csrfError(): Error {
	return Object.assign(httpError(403), { response: { headers: { 'x-csrf-token': 'Required' } } });
}

describe('executeRequest', () => {
	let clearSessionSpy: MockInstance;
	let fetchCsrfTokenSpy: MockInstance;
	let updateCookiesSpy: MockInstance;

	beforeEach(() => {
		clearSessionSpy = vi.spyOn(SapGatewayCompat, 'clearSession').mockResolvedValue(undefined);
		fetchCsrfTokenSpy = vi
			.spyOn(SapGatewayCompat, 'fetchCsrfToken')
			.mockResolvedValue('FRESH-TOKEN');
		updateCookiesSpy = vi
			.spyOn(SapGatewaySessionManager, 'updateCookies')
			.mockReturnValue(undefined);
		vi.spyOn(SapGatewaySessionManager, 'getCookieHeader').mockReturnValue(null);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe('CSRF 403 retry', () => {
		it('retries once after an explicit CSRF rejection even when no token was set', async () => {
			const httpRequest = vi
				.fn()
				.mockRejectedValueOnce(csrfError())
				.mockResolvedValueOnce({ body: { d: { ID: '1' } }, headers: {}, statusCode: 201 });
			const context = createContext(httpRequest);

			const result = await executeRequest.call(context, {
				method: 'POST',
				resource: 'ProductSet',
				body: { Name: 'Test' },
				servicePath: SERVICE_PATH,
				// no csrfToken — initial fetch failed
			});

			expect(clearSessionSpy).toHaveBeenCalledTimes(1);
			expect(fetchCsrfTokenSpy).toHaveBeenCalledTimes(1);
			expect(httpRequest).toHaveBeenCalledTimes(2);
			expect(result).toEqual({ d: { ID: '1' } });
		});

		it('does not loop on repeated 403 and names the CSRF rejection', async () => {
			const httpRequest = vi.fn().mockRejectedValue(csrfError());
			const context = createContext(httpRequest);

			// The renewed token was rejected again: a CSRF failure, not an
			// authorization problem
			await expect(
				executeRequest.call(context, {
					method: 'POST',
					resource: 'ProductSet',
					body: {},
					csrfToken: 'STALE',
					servicePath: SERVICE_PATH,
				}),
			).rejects.toThrow(/Write Rejected - CSRF validation failed/);

			expect(httpRequest).toHaveBeenCalledTimes(2);
			expect(fetchCsrfTokenSpy).toHaveBeenCalledTimes(1);
		});

		it('does not CSRF-retry GET requests', async () => {
			const httpRequest = vi.fn().mockRejectedValue(httpError(403));
			const context = createContext(httpRequest);

			await expect(
				executeRequest.call(context, {
					method: 'GET',
					resource: 'ProductSet',
					servicePath: SERVICE_PATH,
				}),
			).rejects.toThrow(/Forbidden/i);

			expect(httpRequest).toHaveBeenCalledTimes(1);
			expect(fetchCsrfTokenSpy).not.toHaveBeenCalled();
		});
	});

	describe('retryable status codes', () => {
		it.each([429, 502, 503, 504])('retries %s up to maxAttempts', async (statusCode) => {
			const httpRequest = vi.fn().mockRejectedValue(httpError(statusCode));
			const context = createContext(httpRequest);

			await expect(
				executeRequest.call(context, {
					method: 'GET',
					resource: 'ProductSet',
					servicePath: SERVICE_PATH,
				}),
			).rejects.toMatchObject({ httpStatusCode: statusCode });

			expect(httpRequest).toHaveBeenCalledTimes(3);
		});

		it.each([502, 503, 504])('does not retry a write on %s', async (statusCode) => {
			const httpRequest = vi.fn().mockRejectedValue(httpError(statusCode));
			const context = createContext(httpRequest);

			await expect(
				executeRequest.call(context, {
					method: 'POST',
					resource: 'ProductSet',
					body: { Name: 'Test' },
					csrfToken: 'TOKEN',
					servicePath: SERVICE_PATH,
				}),
			).rejects.toMatchObject({ httpStatusCode: statusCode });

			expect(httpRequest).toHaveBeenCalledTimes(1);
		});

		it.each(['POST', 'PATCH', 'PUT', 'DELETE'])(
			'retries a %s write on 429 only',
			async (method) => {
				const httpRequest = vi.fn().mockRejectedValue(httpError(429));
				const context = createContext(httpRequest);

				await expect(
					executeRequest.call(context, {
						method,
						resource: 'ProductSet',
						body: {},
						csrfToken: 'TOKEN',
						servicePath: SERVICE_PATH,
					}),
				).rejects.toMatchObject({ httpStatusCode: 429 });

				expect(httpRequest).toHaveBeenCalledTimes(3);
			},
		);

		it('recovers when a 502 succeeds on retry', async () => {
			const httpRequest = vi
				.fn()
				.mockRejectedValueOnce(httpError(502))
				.mockResolvedValueOnce({ d: { results: [] } });
			const context = createContext(httpRequest);

			const result = await executeRequest.call(context, {
				method: 'GET',
				resource: 'ProductSet',
				servicePath: SERVICE_PATH,
			});

			expect(result).toEqual({ d: { results: [] } });
			expect(httpRequest).toHaveBeenCalledTimes(2);
		});
	});

	describe('Set-Cookie capture on writes', () => {
		it('feeds set-cookie headers from write responses into the session', async () => {
			const httpRequest = vi.fn().mockResolvedValue({
				body: { d: { ID: '42' } },
				headers: { 'set-cookie': ['SAP_SESSIONID_X=abc; path=/'] },
				statusCode: 201,
			});
			const context = createContext(httpRequest);

			const result = await executeRequest.call(context, {
				method: 'POST',
				resource: 'ProductSet',
				body: { Name: 'Test' },
				csrfToken: 'TOKEN',
				servicePath: SERVICE_PATH,
			});

			expect(httpRequest.mock.calls[0][0].returnFullResponse).toBe(true);
			expect(updateCookiesSpy).toHaveBeenCalledWith(
				context,
				'https://sap.example.com',
				SERVICE_PATH,
				['SAP_SESSIONID_X=abc; path=/'],
			);
			expect(result).toEqual({ d: { ID: '42' } });
		});

		it('returns empty object for empty write responses (DELETE)', async () => {
			const httpRequest = vi.fn().mockResolvedValue({
				body: undefined,
				headers: {},
				statusCode: 204,
			});
			const context = createContext(httpRequest);

			const result = await executeRequest.call(context, {
				method: 'DELETE',
				resource: "ProductSet('1')",
				csrfToken: 'TOKEN',
				servicePath: SERVICE_PATH,
			});

			expect(result).toEqual({});
			expect(updateCookiesSpy).not.toHaveBeenCalled();
		});

		it('does not reject a write answered with an empty text body', async () => {
			const httpRequest = vi.fn().mockResolvedValue({ body: '', headers: {}, statusCode: 204 });
			const context = createContext(httpRequest);

			await expect(
				executeRequest.call(context, {
					method: 'DELETE',
					resource: "ProductSet('1')",
					csrfToken: 'TOKEN',
					servicePath: SERVICE_PATH,
				}),
			).resolves.toBe('');
		});

		// A logon or SAML page or a proxy answers 200 with HTML: the write did
		// not reach the service and must not count as done
		it.each(['DELETE', 'POST'])(
			'fails a %s answered with a page instead of OData',
			async (method) => {
				const httpRequest = vi.fn().mockResolvedValue({
					body: '<!DOCTYPE html><html><body>Logon</body></html>',
					headers: { 'content-type': 'text/html' },
					statusCode: 200,
				});
				const context = createContext(httpRequest);

				await expect(
					executeRequest.call(context, {
						method,
						resource: method === 'DELETE' ? "ProductSet('1')" : 'ProductSet',
						body: method === 'POST' ? { Name: 'Test' } : {},
						csrfToken: 'TOKEN',
						servicePath: SERVICE_PATH,
					}),
				).rejects.toThrow('The write was answered with a page instead of OData');
				expect(httpRequest).toHaveBeenCalledTimes(1);
			},
		);

		it.each([
			['without a doctype', '<html><head><title>Logon</title></head><body></body></html>'],
			['with a lowercase doctype after a line break', '\n<!doctype html>\n<html></html>'],
		])('fails a write answered with an HTML page %s', async (_, body) => {
			const httpRequest = vi.fn().mockResolvedValue({ body, headers: {}, statusCode: 200 });
			const context = createContext(httpRequest);

			await expect(
				executeRequest.call(context, {
					method: 'POST',
					resource: 'ProductSet',
					body: { Name: 'Test' },
					csrfToken: 'TOKEN',
					servicePath: SERVICE_PATH,
				}),
			).rejects.toThrow('The write was answered with a page instead of OData');
		});

		// The service itself answers in XML when the request asked for it, e.g.
		// with Accept in Custom Headers: the write is committed
		it.each([
			['POST', 'ProductSet', 201],
			['PATCH', "ProductSet('1')", 200],
		])('returns the Atom entry of a %s as before', async (method, resource, statusCode) => {
			const atom =
				'<?xml version="1.0" encoding="utf-8"?><entry xmlns="http://www.w3.org/2005/Atom" xmlns:d="http://schemas.microsoft.com/ado/2007/08/dataservices"><content type="application/xml"><m:properties xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata"><d:ProductID>1</d:ProductID></m:properties></content></entry>';
			const httpRequest = vi.fn().mockResolvedValue({
				body: atom,
				headers: { 'content-type': 'application/atom+xml;type=entry' },
				statusCode,
			});
			const context = createContext(httpRequest);

			await expect(
				executeRequest.call(context, {
					method,
					resource,
					body: { Name: 'Test' },
					csrfToken: 'TOKEN',
					servicePath: SERVICE_PATH,
				}),
			).resolves.toBe(atom);
		});

		it('OAuth2 routes through httpRequestWithAuthentication without manual auth', async () => {
			const httpRequest = vi.fn();
			const httpRequestWithAuthentication = vi.fn().mockResolvedValue({ value: [{ ID: '1' }] });
			const context = createContext(httpRequest, {
				authentication: 'sapODataOAuth2Api',
				httpRequestWithAuthentication,
				credentials: {
					host: 'https://sap.example.com',
					sapClient: '100',
				},
			});

			const result = await executeRequest.call(context, {
				method: 'GET',
				resource: 'ProductSet',
				servicePath: SERVICE_PATH,
			});

			expect(httpRequest).not.toHaveBeenCalled();
			expect(httpRequestWithAuthentication).toHaveBeenCalledTimes(1);
			expect(httpRequestWithAuthentication.mock.calls[0][0]).toBe('sapODataOAuth2Api');
			const requestOptions = httpRequestWithAuthentication.mock.calls[0][1];
			expect(requestOptions.auth).toBeUndefined();
			expect(requestOptions.headers['sap-client']).toBeUndefined();
			expect(requestOptions.url).toMatch(/[?&]sap-client=100(?:&|$)/);
			expect(result).toEqual({ value: [{ ID: '1' }] });
		});

		it('basic auth routes through httpRequestWithAuthentication without manual auth', async () => {
			const httpRequest = vi.fn();
			const httpRequestWithAuthentication = vi.fn().mockResolvedValue({ d: {} });
			const context = createContext(httpRequest, { httpRequestWithAuthentication });

			await executeRequest.call(context, {
				method: 'GET',
				resource: 'ProductSet',
				servicePath: SERVICE_PATH,
			});

			expect(httpRequest).not.toHaveBeenCalled();
			expect(httpRequestWithAuthentication.mock.calls[0][0]).toBe('sapODataApi');
			// n8n applies the credential's authenticate function
			expect(httpRequestWithAuthentication.mock.calls[0][1].auth).toBeUndefined();
		});

		it('api key auth routes through httpRequestWithAuthentication without the key header', async () => {
			const httpRequest = vi.fn();
			const httpRequestWithAuthentication = vi.fn().mockResolvedValue({ d: {} });
			const context = createContext(httpRequest, {
				authentication: 'sapODataApi',
				httpRequestWithAuthentication,
				credentials: {
					host: 'https://sap.example.com',
					authentication: 'apiKey',
					apiKey: 'hub-key-1',
				},
			});

			await executeRequest.call(context, {
				method: 'GET',
				resource: 'A_SalesOrder',
				servicePath: SERVICE_PATH,
			});

			expect(httpRequest).not.toHaveBeenCalled();
			expect(httpRequestWithAuthentication.mock.calls[0][0]).toBe('sapODataApi');
			const requestOptions = httpRequestWithAuthentication.mock.calls[0][1];
			expect(requestOptions.headers.APIKey).toBeUndefined();
			expect(requestOptions.auth).toBeUndefined();
		});

		it('masks the API key header name configured on the credential in the error', async () => {
			const failure = Object.assign(new Error('Gateway rejected MyGatewayKey: leak-me'), {
				statusCode: 400,
			});
			const context = createContext(vi.fn(), {
				httpRequestWithAuthentication: vi.fn().mockRejectedValue(failure),
				credentials: {
					host: 'https://sap.example.com',
					authentication: 'apiKey',
					apiKey: 'hub-key-1',
					headerName: 'MyGatewayKey',
				},
			});

			const thrown = (await executeRequest
				.call(context, { method: 'GET', resource: 'A_SalesOrder', servicePath: SERVICE_PATH })
				.catch((error: unknown) => error)) as { message: string; description?: string };

			expect(thrown.message).toContain('MyGatewayKey: [REDACTED]');
			expect(`${thrown.message} ${thrown.description}`).not.toContain('leak-me');
		});

		it('leaves GET responses untouched (no full-response unwrap)', async () => {
			const httpRequest = vi.fn().mockResolvedValue({ d: { results: [{ ID: '1' }] } });
			const context = createContext(httpRequest);

			const result = await executeRequest.call(context, {
				method: 'GET',
				resource: 'ProductSet',
				servicePath: SERVICE_PATH,
			});

			expect(httpRequest.mock.calls[0][0].returnFullResponse).toBe(false);
			expect(result).toEqual({ d: { results: [{ ID: '1' }] } });
		});
	});
});

describe('403 discrimination on writes', () => {
	beforeEach(() => {
		vi.spyOn(SapGatewayCompat, 'clearSession').mockResolvedValue(undefined);
		vi.spyOn(SapGatewayCompat, 'fetchCsrfToken').mockResolvedValue('FRESH-TOKEN');
		vi.spyOn(SapGatewaySessionManager, 'updateCookies').mockReturnValue(undefined);
		vi.spyOn(SapGatewaySessionManager, 'getCookieHeader').mockReturnValue(null);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	function forbidden(headers?: Record<string, string>): Error {
		const error = new Error('HTTP 403') as Error & {
			statusCode: number;
			response?: { headers: Record<string, string> };
		};
		error.statusCode = 403;
		if (headers) error.response = { headers };
		return error;
	}

	it('retries when SAP marks the CSRF token as required', async () => {
		const httpRequest = vi
			.fn()
			.mockRejectedValueOnce(forbidden({ 'x-csrf-token': 'Required' }))
			.mockResolvedValueOnce({ body: { d: { ID: '1' } }, headers: {}, statusCode: 201 });
		const context = createContext(httpRequest);

		await executeRequest.call(context, {
			method: 'POST',
			resource: 'ProductSet',
			body: { Name: 'Test' },
			csrfToken: 'STALE',
			servicePath: SERVICE_PATH,
		});

		expect(httpRequest).toHaveBeenCalledTimes(2);
	});

	it('does not replay the write on an authorization 403', async () => {
		const httpRequest = vi
			.fn()
			.mockRejectedValue(forbidden({ 'content-type': 'application/json' }));
		const context = createContext(httpRequest);

		await expect(
			executeRequest.call(context, {
				method: 'POST',
				resource: 'ProductSet',
				body: { Name: 'Test' },
				csrfToken: 'VALID',
				servicePath: SERVICE_PATH,
			}),
		).rejects.toThrow();

		expect(httpRequest).toHaveBeenCalledTimes(1);
	});
});

describe('custom headers with the OAuth2 credential', () => {
	it('sends the configured headers on the data request and never an authorization header from them', async () => {
		const httpRequestWithAuthentication = vi.fn().mockResolvedValue({ value: [] });
		const context = createContext(vi.fn(), {
			authentication: 'sapODataOAuth2Api',
			httpRequestWithAuthentication,
			credentials: { host: 'https://sap.example.com' },
			advancedOptions: {
				customHeaders: JSON.stringify({
					'X-Tenant': 'T1',
					Authorization: 'Bearer attacker',
					'Bad Name': 'x',
				}),
			},
		});
		await executeRequest.call(context, {
			method: 'GET',
			resource: 'ProductSet',
			servicePath: SERVICE_PATH,
		});
		const headers = httpRequestWithAuthentication.mock.calls[0][1].headers as Record<
			string,
			string
		>;
		expect(headers['x-tenant']).toBe('T1');
		expect(Object.keys(headers).some((name) => name.toLowerCase() === 'authorization')).toBe(false);
		expect(Object.keys(headers).some((name) => name.toLowerCase() === 'bad name')).toBe(false);
	});
});

// A gateway may repeat the API key header in its error body; the header name
// configured on the credential is masked wherever that text reaches the user
// or the log, also in the SAP messages that Continue on Fail copies
describe('API key header configured on the credential', () => {
	const credentials = {
		host: 'https://sap.example.com',
		authentication: 'apiKey',
		apiKey: 'hub-key-1',
		headerName: 'X-Partner-Key',
	};

	function rejected(statusCode: number, message: string, data?: unknown): Error {
		return Object.assign(new Error(message), {
			httpCode: String(statusCode),
			response: { status: statusCode, headers: {}, data },
		});
	}

	async function failedRead(failure: Error) {
		const context = createContext(vi.fn(), {
			httpRequestWithAuthentication: vi.fn().mockRejectedValue(failure),
			credentials,
		});
		return (await executeRequest
			.call(context, { method: 'GET', resource: 'A_SalesOrder', servicePath: SERVICE_PATH })
			.catch((error: unknown) => error)) as { sapMessages: Array<Record<string, unknown>> };
	}

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('is masked in the SAP messages of an error with status hints', async () => {
		const thrown = await failedRead(
			rejected(400, 'Request failed with status code 400', {
				error: {
					code: 'ZGW/001',
					message: { lang: 'en', value: 'Rejected X-Partner-Key: leak-me' },
					innererror: {
						errordetails: [
							{
								code: 'ZGW/002',
								message: 'Header X-Partner-Key: leak-me',
								target: 'X-Partner-Key: leak-me',
								severity: 'error',
							},
						],
					},
				},
			}),
		);

		expect(thrown.sapMessages).toHaveLength(2);
		expect(thrown.sapMessages[1]).toMatchObject({
			message: 'Header X-Partner-Key: [REDACTED]',
			target: 'X-Partner-Key: [REDACTED]',
		});
		expect(JSON.stringify(thrown.sapMessages)).not.toContain('leak-me');
	});

	it('is masked in the SAP messages of the generic error', async () => {
		const thrown = await failedRead(
			rejected(409, 'Request failed with status code 409', {
				error: { message: 'Conflict for X-Partner-Key: leak-me' },
			}),
		);

		expect(thrown.sapMessages).toEqual([
			expect.objectContaining({ message: 'Conflict for X-Partner-Key: [REDACTED]' }),
		]);
	});

	it('is masked in the warning of a failed CSRF token fetch', async () => {
		const context = createContext(vi.fn(), {
			httpRequestWithAuthentication: vi
				.fn()
				.mockRejectedValue(rejected(500, 'Proxy rejected X-Partner-Key: leak-me')),
			credentials,
		});
		const onFailure = vi.fn();

		await expect(
			getCsrfToken.call(context, credentials.host, '/sap/opu/odata/SAP/ZKEY_FETCH_SRV', onFailure),
		).resolves.toBe('');

		const warning = vi.mocked(context.logger.warn).mock.calls[0][0];
		expect(warning).toContain('X-Partner-Key: [REDACTED]');
		expect(warning).not.toContain('leak-me');
		expect(onFailure).toHaveBeenCalledWith(expect.not.stringContaining('leak-me'));
	});

	it('is masked in the warning of a failed CSRF token renewal', async () => {
		const context = createContext(vi.fn(), {
			httpRequestWithAuthentication: vi
				.fn()
				.mockRejectedValueOnce(csrfError())
				.mockRejectedValueOnce(rejected(500, 'Proxy rejected X-Partner-Key: leak-me')),
			credentials,
		});

		await expect(
			executeRequest.call(context, {
				method: 'POST',
				resource: 'ProductSet',
				body: { Name: 'Test' },
				csrfToken: 'STALE',
				servicePath: '/sap/opu/odata/SAP/ZKEY_RENEW_SRV',
			}),
		).rejects.toThrow();

		const warning = vi.mocked(context.logger.warn).mock.calls[0][0];
		expect(warning).toContain('X-Partner-Key: [REDACTED]');
		expect(warning).not.toContain('leak-me');
	});
});

// A logon or SAML page or a proxy can answer a read with 200 and HTML. With
// json: true the http helper hands the page back as text, which Get Many would
// otherwise output as an item
describe('read answered with a page instead of OData', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it.each([
		['with a doctype', '<!DOCTYPE html><html><body>Logon</body></html>'],
		['without a doctype', '<html><head><title>Logon</title></head><body></body></html>'],
	])('fails a GET answered with an HTML page %s, without retrying', async (_, page) => {
		const httpRequest = vi.fn().mockResolvedValue(page);
		const context = createContext(httpRequest);

		await expect(
			executeRequest.call(context, {
				method: 'GET',
				resource: 'ProductSet',
				servicePath: SERVICE_PATH,
				itemIndex: 2,
			}),
		).rejects.toMatchObject({
			message: 'The read was answered with a page instead of OData',
			context: expect.objectContaining({ itemIndex: 2 }),
		});
		expect(httpRequest).toHaveBeenCalledTimes(1);
	});

	it.each([
		['JSON', { d: { results: [{ ID: '1' }] } }],
		[
			'an Atom feed',
			'<?xml version="1.0" encoding="utf-8"?><feed xmlns="http://www.w3.org/2005/Atom"></feed>',
		],
	])('returns %s as before', async (_, answer) => {
		const context = createContext(vi.fn().mockResolvedValue(answer));

		await expect(
			executeRequest.call(context, {
				method: 'GET',
				resource: 'ProductSet',
				servicePath: SERVICE_PATH,
			}),
		).resolves.toEqual(answer);
	});

	it('returns the $metadata document as before', async () => {
		const metadata =
			'<?xml version="1.0" encoding="utf-8"?><edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx"></edmx:Edmx>';
		const context = createContext(vi.fn().mockResolvedValue(metadata));

		await expect(
			executeRequest.call(context, {
				method: 'GET',
				resource: '/$metadata',
				servicePath: SERVICE_PATH,
			}),
		).resolves.toBe(metadata);
	});
});

// Core resends a request once on 401 for a credential with an authenticate
// function, even with nothing to refresh: a wrong password would reach SAP
// twice and count as two failed logons. Both request sites turn that off.
describe('no 401 resend by the authenticated helper', () => {
	const noResend = { preAuthenticationRetryStatusCode: [] };

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it.each(['GET', 'POST'])('passes the option on a %s', async (method) => {
		const httpRequestWithAuthentication = vi
			.fn()
			.mockResolvedValue(method === 'GET' ? { d: {} } : { body: {}, headers: {} });
		const context = createContext(vi.fn(), { httpRequestWithAuthentication });
		vi.spyOn(SapGatewaySessionManager, 'getCookieHeader').mockReturnValue(null);

		await executeRequest.call(context, {
			method,
			resource: 'ProductSet',
			body: method === 'POST' ? { Name: 'Test' } : {},
			csrfToken: 'TOKEN',
			servicePath: SERVICE_PATH,
		});

		expect(httpRequestWithAuthentication).toHaveBeenCalledTimes(1);
		expect(httpRequestWithAuthentication.mock.calls[0][2]).toEqual(noResend);
	});

	it('passes the option on the CSRF token fetch', async () => {
		const httpRequestWithAuthentication = vi
			.fn()
			.mockResolvedValue({ body: '', headers: { 'x-csrf-token': 'TOKEN-1' }, statusCode: 200 });
		const context = createContext(vi.fn(), { httpRequestWithAuthentication });

		await getCsrfToken.call(
			context,
			'https://sap.example.com',
			'/sap/opu/odata/SAP/ZNO_RESEND_SRV',
		);

		expect(httpRequestWithAuthentication).toHaveBeenCalledTimes(1);
		expect(httpRequestWithAuthentication.mock.calls[0][2]).toEqual(noResend);
	});

	it('does not resend a request answered with 401 in its own retry either', async () => {
		const httpRequestWithAuthentication = vi.fn().mockRejectedValue(httpError(401));
		const context = createContext(vi.fn(), { httpRequestWithAuthentication });

		await expect(
			executeRequest.call(context, {
				method: 'GET',
				resource: 'ProductSet',
				servicePath: SERVICE_PATH,
			}),
		).rejects.toThrow();
		expect(httpRequestWithAuthentication).toHaveBeenCalledTimes(1);
	});
});

// EAI_AGAIN is a temporary DNS lookup failure: reads retry it like the other
// network errors, writes never retry a network error
describe('temporary DNS failure', () => {
	const dnsError = () =>
		Object.assign(new Error('getaddrinfo EAI_AGAIN sap.example.com'), { code: 'EAI_AGAIN' });

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('retries a read and succeeds', async () => {
		const httpRequest = vi
			.fn()
			.mockRejectedValueOnce(dnsError())
			.mockResolvedValueOnce({ d: { results: [] } });
		const context = createContext(httpRequest);

		await expect(
			executeRequest.call(context, {
				method: 'GET',
				resource: 'ProductSet',
				servicePath: SERVICE_PATH,
			}),
		).resolves.toEqual({ d: { results: [] } });
		expect(httpRequest).toHaveBeenCalledTimes(2);
	});

	it('does not retry a write', async () => {
		const httpRequest = vi.fn().mockRejectedValue(dnsError());
		const context = createContext(httpRequest);
		vi.spyOn(SapGatewaySessionManager, 'getCookieHeader').mockReturnValue(null);

		await expect(
			executeRequest.call(context, {
				method: 'POST',
				resource: 'ProductSet',
				body: { Name: 'Test' },
				csrfToken: 'TOKEN',
				servicePath: SERVICE_PATH,
			}),
		).rejects.toThrow();
		expect(httpRequest).toHaveBeenCalledTimes(1);
	});
});

// A failed request names the input item it was made for
describe('item of a failed request', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('names the item when the request fails', async () => {
		const context = createContext(vi.fn().mockRejectedValue(httpError(404)));

		await expect(
			executeRequest.call(context, {
				method: 'GET',
				resource: "ProductSet('1')",
				servicePath: SERVICE_PATH,
				itemIndex: 2,
			}),
		).rejects.toMatchObject({ context: expect.objectContaining({ itemIndex: 2 }) });
	});

	it('names the item when the CSRF token fetch answers 401', async () => {
		const context = createContext(vi.fn(), {
			httpRequestWithAuthentication: vi.fn().mockRejectedValue(httpError(401)),
		});

		await expect(
			getCsrfToken.call(
				context,
				'https://sap.example.com',
				'/sap/opu/odata/SAP/ZITEM_FETCH_SRV',
				undefined,
				2,
			),
		).rejects.toMatchObject({ context: expect.objectContaining({ itemIndex: 2 }) });
	});
});
