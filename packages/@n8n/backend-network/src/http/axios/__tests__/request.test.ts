import { AiConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import FormData from 'form-data';
import type { Agent as HttpsAgent } from 'https';
import type { IHttpRequestMethods, IHttpRequestOptions, IRequestOptions } from 'n8n-workflow';
import nock from 'nock';
import { gzipSync } from 'node:zlib';
import { mock } from 'vitest-mock-extended';

import type { SsrfBridge } from '../../../ssrf';
import { startRecordingProxy, type RecordingProxy } from '../../__tests__/fixtures/recording-proxy';
import { configureGlobalAxiosDefaults } from '../config';
import { convertN8nRequestToAxios, httpRequest, removeEmptyBody } from '../request';
import { HttpResponseSizeLimitError } from '../../response-size-limit.error';
import { retryabilityFromError } from '../../retryability';

// Sets axios defaults and registers the vendor-header interceptor.
configureGlobalAxiosDefaults();

const TEST_CA_CERT = '-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----';

describe('removeEmptyBody', () => {
	test.each(['GET', 'HEAD', 'OPTIONS'] as IHttpRequestMethods[])(
		'Should remove empty body for %s',
		(method) => {
			const requestOptions = {
				method,
				body: {},
			} as IHttpRequestOptions | IRequestOptions;
			removeEmptyBody(requestOptions);
			expect(requestOptions.body).toEqual(undefined);
		},
	);

	test.each(['GET', 'HEAD', 'OPTIONS'] as IHttpRequestMethods[])(
		'Should not remove non-empty body for %s',
		(method) => {
			const requestOptions = {
				method,
				body: { test: true },
			} as IHttpRequestOptions | IRequestOptions;
			removeEmptyBody(requestOptions);
			expect(requestOptions.body).toEqual({ test: true });
		},
	);

	test.each(['POST', 'PUT', 'PATCH', 'DELETE'] as IHttpRequestMethods[])(
		'Should not remove empty body for %s',
		(method) => {
			const requestOptions = {
				method,
				body: {},
			} as IHttpRequestOptions | IRequestOptions;
			removeEmptyBody(requestOptions);
			expect(requestOptions.body).toEqual({});
		},
	);

	describe('empty-body detection across body shapes (GET)', () => {
		test.each([
			['null', null],
			['undefined', undefined],
			['empty string', ''],
			['empty array', []],
			['empty buffer', Buffer.alloc(0)],
			['empty object', {}],
		])('treats %s as empty and removes it', (_label, body) => {
			const requestOptions = {
				method: 'GET',
				body,
			} as unknown as IHttpRequestOptions | IRequestOptions;
			removeEmptyBody(requestOptions);
			expect(requestOptions.body).toBeUndefined();
		});

		test.each([
			['non-empty string', 'data'],
			['non-empty array', [1]],
			['non-empty buffer', Buffer.from('x')],
			['non-empty object', { test: true }],
			['zero', 0],
			['false', false],
		])('treats %s as non-empty and keeps it', (_label, body) => {
			const requestOptions = {
				method: 'GET',
				body,
			} as unknown as IHttpRequestOptions | IRequestOptions;
			removeEmptyBody(requestOptions);
			expect(requestOptions.body).toEqual(body);
		});
	});
});

describe('convertN8nRequestToAxios', () => {
	test('should convert basic HTTP request options', () => {
		const requestOptions: IHttpRequestOptions = {
			method: 'GET',
			url: 'https://example.com',
			headers: { 'Custom-Header': 'test' },
			qs: { param1: 'value1' },
		};

		const axiosConfig = convertN8nRequestToAxios(requestOptions);

		expect(axiosConfig).toEqual(
			expect.objectContaining({
				method: 'GET',
				url: 'https://example.com',
				headers: expect.objectContaining({
					'Custom-Header': 'test',
					'User-Agent': 'n8n',
				}) as Record<string, string>,
				params: { param1: 'value1' },
			}),
		);
	});

	test('should handle body and content type', () => {
		const requestOptions: IHttpRequestOptions = {
			method: 'POST',
			url: 'https://example.com',
			body: { key: 'value' },
			headers: { 'content-type': 'application/json' },
		};

		const axiosConfig = convertN8nRequestToAxios(requestOptions);

		expect(axiosConfig).toEqual(
			expect.objectContaining({
				method: 'POST',
				data: { key: 'value' },
				headers: expect.objectContaining({
					'content-type': 'application/json',
				}) as Record<string, string>,
			}),
		);
	});

	test('should handle form data', () => {
		const formData = new FormData();
		formData.append('key', 'value');

		const requestOptions: IHttpRequestOptions = {
			method: 'POST',
			url: 'https://example.com',
			body: formData,
		};

		const axiosConfig = convertN8nRequestToAxios(requestOptions);

		expect(axiosConfig).toEqual(
			expect.objectContaining({
				method: 'POST',
				data: formData,
				headers: expect.objectContaining({
					...formData.getHeaders(),
					'User-Agent': 'n8n',
				}) as Record<string, string>,
			}),
		);
	});

	test('should handle disable follow redirect', () => {
		const requestOptions: IHttpRequestOptions = {
			method: 'GET',
			url: 'https://example.com',
			disableFollowRedirect: true,
		};

		const axiosConfig = convertN8nRequestToAxios(requestOptions);

		expect(axiosConfig.maxRedirects).toBe(0);
	});

	test('should honor a configured maxRedirects limit', () => {
		const requestOptions: IHttpRequestOptions = {
			method: 'GET',
			url: 'https://example.com',
			maxRedirects: 3,
		};

		const axiosConfig = convertN8nRequestToAxios(requestOptions);

		expect(axiosConfig.maxRedirects).toBe(3);
	});

	test('should let disableFollowRedirect win over maxRedirects', () => {
		const requestOptions: IHttpRequestOptions = {
			method: 'GET',
			url: 'https://example.com',
			disableFollowRedirect: true,
			maxRedirects: 3,
		};

		const axiosConfig = convertN8nRequestToAxios(requestOptions);

		expect(axiosConfig.maxRedirects).toBe(0);
	});

	test('should handle SSL certificate validation', () => {
		const requestOptions: IHttpRequestOptions = {
			method: 'GET',
			url: 'https://example.com',
			skipSslCertificateValidation: true,
		};

		const axiosConfig = convertN8nRequestToAxios(requestOptions);

		expect((axiosConfig.httpsAgent as HttpsAgent | undefined)?.options.rejectUnauthorized).toBe(
			false,
		);
	});

	test('should ignore HTTP error except for the specified status codes', () => {
		const requestOptions: IHttpRequestOptions = {
			method: 'GET',
			url: 'https://example.com',
			ignoreHttpStatusErrors: { ignore: true, except: [401] },
		};

		const axiosConfig = convertN8nRequestToAxios(requestOptions);
		expect(axiosConfig.validateStatus).toBeDefined();
		expect(axiosConfig.validateStatus!(401)).toBe(false);
		expect(axiosConfig.validateStatus!(500)).toBe(true);
	});

	test('should ignore all HTTP errors', () => {
		const requestOptions: IHttpRequestOptions = {
			method: 'GET',
			url: 'https://example.com',
			ignoreHttpStatusErrors: true,
		};

		const axiosConfig = convertN8nRequestToAxios(requestOptions);
		expect(axiosConfig.validateStatus).toBeDefined();
		expect(axiosConfig.validateStatus!(401)).toBe(true);
		expect(axiosConfig.validateStatus!(500)).toBe(true);
	});

	test('should pass agentOptions through to the https agent', () => {
		const requestOptions: IHttpRequestOptions = {
			method: 'GET',
			url: 'https://example.com',
			agentOptions: {
				ca: TEST_CA_CERT,
			},
		};

		const axiosConfig = convertN8nRequestToAxios(requestOptions);

		expect((axiosConfig.httpsAgent as HttpsAgent).options.ca).toBe(TEST_CA_CERT);
	});

	test('should merge agentOptions with skipSslCertificateValidation', () => {
		const requestOptions: IHttpRequestOptions = {
			method: 'GET',
			url: 'https://example.com',
			skipSslCertificateValidation: true,
			agentOptions: {
				ca: TEST_CA_CERT,
			},
		};

		const axiosConfig = convertN8nRequestToAxios(requestOptions);

		expect((axiosConfig.httpsAgent as HttpsAgent).options.rejectUnauthorized).toBe(false);
		expect((axiosConfig.httpsAgent as HttpsAgent).options.ca).toBe(TEST_CA_CERT);
	});
});

describe('httpRequest', () => {
	const baseUrl = 'https://example.com';

	beforeEach(() => {
		nock.cleanAll();
	});

	test('keeps response sizes unlimited when no limit is configured', async () => {
		const body = { data: 'x'.repeat(4096) };
		const scope = nock(baseUrl).get('/data').reply(200, body);

		await expect(httpRequest({ url: `${baseUrl}/data`, json: true })).resolves.toEqual(body);
		scope.done();
	});

	test.each([false, true])('limits decoded response bytes with gzip: %s', async (compressed) => {
		const body = JSON.stringify({ data: 'x'.repeat(4096) });
		const scope = nock(baseUrl)
			.get('/data')
			.reply(200, compressed ? gzipSync(body) : body, {
				'Content-Type': 'application/json',
				...(compressed && { 'Content-Encoding': 'gzip' }),
			});
		const request = httpRequest({ url: `${baseUrl}/data`, json: true, maxResponseBodyBytes: 128 });

		await expect(request).rejects.toThrow(HttpResponseSizeLimitError);
		await expect(request).rejects.toMatchObject({ code: 'ERR_RESPONSE_TOO_LARGE' });
		await expect(request.catch(retryabilityFromError)).resolves.toMatchObject({ retryable: 'no' });
		scope.done();
	});

	test('should make a simple GET request', async () => {
		const scope = nock(baseUrl)
			.get('/users')
			.reply(200, { users: ['John', 'Jane'] });

		const response = await httpRequest({
			method: 'GET',
			url: `${baseUrl}/users`,
		});

		expect(response).toEqual({ users: ['John', 'Jane'] });
		scope.done();
	});

	test('should ignore invalid baseURL when url is absolute', async () => {
		const scope = nock(baseUrl)
			.get('/users')
			.reply(200, { users: ['John', 'Jane'] });

		const response = await httpRequest({
			method: 'GET',
			url: `${baseUrl}/users`,
			baseURL: 'not-a-valid-url',
		});

		expect(response).toEqual({ users: ['John', 'Jane'] });
		scope.done();
	});

	test('should make a POST request with JSON body', async () => {
		const requestBody = { name: 'John', age: 30 };
		const scope = nock(baseUrl)
			.post('/users', requestBody)
			.reply(201, { id: '123', ...requestBody });

		const response = await httpRequest({
			method: 'POST',
			url: `${baseUrl}/users`,
			body: requestBody,
			json: true,
		});

		expect(response).toEqual({ id: '123', name: 'John', age: 30 });
		scope.done();
	});

	test('should return full response when returnFullResponse is true', async () => {
		const scope = nock(baseUrl).get('/data').reply(
			200,
			{ key: 'value' },
			{
				'X-Custom-Header': 'test-header',
			},
		);

		const response = await httpRequest({
			method: 'GET',
			url: `${baseUrl}/data`,
			returnFullResponse: true,
		});

		expect(response).toEqual({
			body: { key: 'value' },
			headers: expect.objectContaining({
				'x-custom-header': 'test-header',
			}) as Record<string, string>,
			statusCode: 200,
			statusMessage: 'OK',
		});
		scope.done();
	});

	test('should handle form data request', async () => {
		const formData = new FormData();
		formData.append('file', 'test content', 'file.txt');

		const scope = nock(baseUrl)
			.post('/upload')
			.matchHeader('content-type', /multipart\/form-data; boundary=/)
			.reply(200, { success: true });

		const response = await httpRequest({
			method: 'POST',
			url: `${baseUrl}/upload`,
			body: formData,
		});

		expect(response).toEqual({ success: true });
		scope.done();
	});

	test('should handle query parameters', async () => {
		const scope = nock(baseUrl)
			.get('/search')
			.query({ q: 'test', page: '1' })
			.reply(200, { results: ['result1', 'result2'] });

		const response = await httpRequest({
			method: 'GET',
			url: `${baseUrl}/search`,
			qs: { q: 'test', page: '1' },
		});

		expect(response).toEqual({ results: ['result1', 'result2'] });
		scope.done();
	});

	test('should ignore HTTP status errors when configured', async () => {
		const scope = nock(baseUrl).get('/error').reply(500, { error: 'Internal Server Error' });

		const response = await httpRequest({
			method: 'GET',
			url: `${baseUrl}/error`,
			ignoreHttpStatusErrors: true,
		});

		expect(response).toEqual({ error: 'Internal Server Error' });
		scope.done();
	});

	test('should handle different array formats in query parameters', async () => {
		const scope = nock(baseUrl)
			.get('/list')
			.query({
				tags: ['tag1', 'tag2'],
				categories: ['cat1', 'cat2'],
			})
			.reply(200, { success: true });

		const response = await httpRequest({
			method: 'GET',
			url: `${baseUrl}/list`,
			qs: {
				tags: ['tag1', 'tag2'],
				categories: ['cat1', 'cat2'],
			},
			arrayFormat: 'indices',
		});

		expect(response).toEqual({ success: true });
		scope.done();
	});

	test('should remove empty body for GET requests', async () => {
		const scope = nock(baseUrl).get('/data').reply(200, { success: true });

		const response = await httpRequest({
			method: 'GET',
			url: `${baseUrl}/data`,
			body: {},
		});

		expect(response).toEqual({ success: true });
		scope.done();
	});

	test('should set default user agent', async () => {
		const scope = nock(baseUrl, {
			reqheaders: {
				'user-agent': 'n8n',
			},
		})
			.get('/test')
			.reply(200, { success: true });

		const response = await httpRequest({
			method: 'GET',
			url: `${baseUrl}/test`,
		});

		expect(response).toEqual({ success: true });
		scope.done();
	});

	test('should respect custom headers', async () => {
		const scope = nock(baseUrl, {
			reqheaders: {
				'X-Custom-Header': 'custom-value',
				'user-agent': 'n8n',
			},
		})
			.get('/test')
			.reply(200, { success: true });

		const response = await httpRequest({
			method: 'GET',
			url: `${baseUrl}/test`,
			headers: { 'X-Custom-Header': 'custom-value' },
		});

		expect(response).toEqual({ success: true });
		scope.done();
	});

	it('should include vendor headers in requests to OpenAi', async () => {
		const { openAiDefaultHeaders } = Container.get(AiConfig);
		const scope = nock('https://api.openai.com', {
			reqheaders: openAiDefaultHeaders,
		})
			.get('/chat')
			.reply(200, { success: true });

		const response = await httpRequest({
			method: 'GET',
			url: 'https://api.openai.com/chat',
			headers: { 'X-Custom-Header': 'custom-value' },
		});
		expect(response).toEqual({ success: true });
		scope.done();
	});

	describe('redirects', () => {
		test.each([['https://otherdomain.com'], ['https://api.example.com']])(
			'should forward authorization header but not cookie on cross-origin redirect to %s when sendCredentialsOnCrossOriginRedirect is true',
			async (targetOrigin) => {
				nock(baseUrl)
					.get('/redirect')
					.reply(301, '', { Location: `${targetOrigin}/test` });
				nock(targetOrigin)
					.get('/test')
					.reply(200, function () {
						return this.req.headers;
					});

				const response = (await httpRequest({
					url: `${baseUrl}/redirect`,
					auth: {
						username: 'testuser',
						password: 'testpassword',
					},
					headers: {
						Cookie: 'session=secret',
						'X-Other-Header': 'otherHeaderContent',
					},
					sendCredentialsOnCrossOriginRedirect: true,
				})) as { authorization: string; cookie?: string; 'x-other-header': string };

				expect(response.authorization).toBe('Basic dGVzdHVzZXI6dGVzdHBhc3N3b3Jk');
				expect(response.cookie).toBeUndefined();
				expect(response['x-other-header']).toBe('otherHeaderContent');
			},
		);

		test.each([[undefined], [false]])(
			'should not forward authorization header on cross-origin redirects when sendCredentialsOnCrossOriginRedirect is %s',
			async (sendCredentialsOnCrossOriginRedirect) => {
				nock(baseUrl).get('/redirect').reply(301, '', { Location: 'https://otherdomain.com/test' });
				nock('https://otherdomain.com')
					.get('/test')
					.reply(200, function () {
						return this.req.headers;
					});

				const response = (await httpRequest({
					url: `${baseUrl}/redirect`,
					auth: {
						username: 'testuser',
						password: 'testpassword',
					},
					headers: {
						'X-Other-Header': 'otherHeaderContent',
					},
					sendCredentialsOnCrossOriginRedirect,
				})) as { authorization: undefined; 'x-other-header': string };

				expect(response.authorization).toBeUndefined();
				expect(response['x-other-header']).toBe('otherHeaderContent');
			},
		);

		test.each([
			['https://example.com', 'http://example.com', undefined],
			['http://example.com', 'https://example.com:8443', undefined],
			['https://example.com', 'https://sub.example.com', undefined],
			['https://example.com', 'https://sub.example.com', false],
		])(
			'should not forward credential headers on a redirect from %s to %s when sendCredentialsOnCrossOriginRedirect is %s',
			async (fromOrigin, toOrigin, sendCredentialsOnCrossOriginRedirect) => {
				nock(fromOrigin)
					.get('/redirect')
					.reply(301, '', { Location: `${toOrigin}/test` });
				nock(toOrigin)
					.get('/test')
					.reply(200, function () {
						return this.req.headers;
					});

				const response = (await httpRequest({
					url: `${fromOrigin}/redirect`,
					headers: {
						authorization: 'Bearer secret',
						Cookie: 'session=secret',
						'X-Other-Header': 'otherHeaderContent',
					},
					sendCredentialsOnCrossOriginRedirect,
				})) as Record<string, string | undefined>;

				expect(response.authorization).toBeUndefined();
				expect(response.cookie).toBeUndefined();
				expect(response['x-other-header']).toBe('otherHeaderContent');
			},
		);

		test.each([[undefined], [false]])(
			'should forward credential headers on a redirect from http to https on the same host when sendCredentialsOnCrossOriginRedirect is %s',
			async (sendCredentialsOnCrossOriginRedirect) => {
				nock('http://example.com')
					.get('/redirect')
					.reply(301, '', { Location: 'https://example.com/test' });
				nock('https://example.com')
					.get('/test')
					.reply(200, function () {
						return this.req.headers;
					});

				const response = (await httpRequest({
					url: 'http://example.com/redirect',
					headers: {
						authorization: 'Bearer secret',
						Cookie: 'session=secret',
					},
					sendCredentialsOnCrossOriginRedirect,
				})) as Record<string, string | undefined>;

				expect(response.authorization).toBe('Bearer secret');
				expect(response.cookie).toBe('session=secret');
			},
		);

		test.each([[undefined], [true], [false]])(
			'should forward authorization header on same-origin redirects when sendCredentialsOnCrossOriginRedirect is %s',
			async (sendCredentialsOnCrossOriginRedirect) => {
				nock(baseUrl)
					.get('/redirect')
					.reply(301, '', { Location: `${baseUrl}/test` });
				nock(baseUrl)
					.get('/test')
					.reply(200, function () {
						return this.req.headers;
					});

				const response = (await httpRequest({
					url: `${baseUrl}/redirect`,
					auth: {
						username: 'testuser',
						password: 'testpassword',
					},
					headers: {
						'X-Other-Header': 'otherHeaderContent',
					},
					sendCredentialsOnCrossOriginRedirect,
				})) as { authorization: string; 'x-other-header': string };

				expect(response.authorization).toBe('Basic dGVzdHVzZXI6dGVzdHBhc3N3b3Jk');
				expect(response['x-other-header']).toBe('otherHeaderContent');
			},
		);

		test.each([
			['https://example.com', 'https://example.com'],
			['http://example.com', 'https://example.com'],
		])(
			'should keep axios-sanitized credential headers on redirect from %s to %s',
			async (fromOrigin, toOrigin) => {
				nock(fromOrigin)
					.get('/redirect')
					.reply(301, '', { Location: `${toOrigin}/test` });
				nock(toOrigin)
					.get('/test')
					.reply(200, function () {
						return this.req.headers;
					});

				const response = (await httpRequest({
					url: `${fromOrigin}/redirect`,
					headers: {
						Authorization: 'Bearer secret\n',
						Cookie: 'session=abc\n',
					},
				})) as Record<string, string | undefined>;

				expect(response.authorization).toBe('Bearer secret');
				expect(response.cookie).toBe('session=abc');
			},
		);

		test.each([false, true])(
			'should restore sanitized credentials when a redirect chain returns to the original origin with sendCredentialsOnCrossOriginRedirect=%s',
			async (sendCredentialsOnCrossOriginRedirect) => {
				let intermediateHeaders: Record<string, unknown> = {};
				nock(baseUrl).get('/start').reply(302, '', { Location: 'https://otherdomain.com/mid' });
				nock('https://otherdomain.com')
					.get('/mid')
					.reply(
						302,
						function () {
							intermediateHeaders = this.req.headers;
							return '';
						},
						{ Location: `${baseUrl}/final` },
					);
				nock(baseUrl)
					.get('/final')
					.reply(200, function () {
						return this.req.headers;
					});

				const response = (await httpRequest({
					url: `${baseUrl}/start`,
					headers: {
						Authorization: 'Bearer secret\n',
						Cookie: 'session=abc\n',
					},
					sendCredentialsOnCrossOriginRedirect,
				})) as Record<string, string | undefined>;

				expect(intermediateHeaders.authorization).toBe(
					sendCredentialsOnCrossOriginRedirect ? 'Bearer secret' : undefined,
				);
				expect(intermediateHeaders.cookie).toBeUndefined();
				expect(response.authorization).toBe('Bearer secret');
				expect(response.cookie).toBe('session=abc');
			},
		);

		test.each([
			['https://example.com', 'https://www.example.com'],
			['http://example.com', 'https://www.example.com'],
		])(
			'should forward lowercase authorization header without cookie on subdomain redirect from %s to %s when sendCredentialsOnCrossOriginRedirect is true',
			async (fromOrigin, toOrigin) => {
				nock(fromOrigin)
					.get('/redirect')
					.reply(301, '', { Location: `${toOrigin}/test` });
				nock(toOrigin)
					.get('/test')
					.reply(200, function () {
						return this.req.headers;
					});

				const response = (await httpRequest({
					url: `${fromOrigin}/redirect`,
					headers: {
						authorization: 'Bearer secret',
						Cookie: 'session=secret',
						'X-Other-Header': 'otherHeaderContent',
					},
					sendCredentialsOnCrossOriginRedirect: true,
				})) as Record<string, string | undefined>;

				expect(response.authorization).toBe('Bearer secret');
				expect(response.cookie).toBeUndefined();
				expect(response['x-other-header']).toBe('otherHeaderContent');
			},
		);

		test.each([
			['https://example.com', 'https://otherdomain.com'],
			['https://example.com', 'http://www.example.com'],
		])(
			'should not forward lowercase authorization header on cross-origin or protocol-downgraded redirect from %s to %s when sendCredentialsOnCrossOriginRedirect is true',
			async (fromOrigin, toOrigin) => {
				nock(fromOrigin)
					.get('/redirect')
					.reply(301, '', { Location: `${toOrigin}/test` });
				nock(toOrigin)
					.get('/test')
					.reply(200, function () {
						return this.req.headers;
					});

				const response = (await httpRequest({
					url: `${fromOrigin}/redirect`,
					headers: {
						authorization: 'Bearer secret',
						'X-Other-Header': 'otherHeaderContent',
					},
					sendCredentialsOnCrossOriginRedirect: true,
				})) as Record<string, string | undefined>;

				expect(response.authorization).toBeUndefined();
				expect(response['x-other-header']).toBe('otherHeaderContent');
			},
		);

		test('should keep Basic auth instead of restoring authorization header on same-origin redirect when auth is set', async () => {
			let firstHopAuth: unknown;
			nock(baseUrl)
				.get('/redirect')
				.reply(
					301,
					function () {
						firstHopAuth = this.req.headers.authorization;
						return '';
					},
					{ Location: `${baseUrl}/test` },
				);
			nock(baseUrl)
				.get('/test')
				.reply(200, function () {
					return this.req.headers;
				});

			const response = (await httpRequest({
				url: `${baseUrl}/redirect`,
				auth: {
					username: 'testuser',
					password: 'testpassword',
				},
				headers: {
					authorization: 'Bearer user-token',
					Cookie: 'session=secret',
				},
			})) as Record<string, string | undefined>;

			expect(firstHopAuth).toBe('Basic dGVzdHVzZXI6dGVzdHBhc3N3b3Jk');
			expect(response.authorization).toBe('Basic dGVzdHVzZXI6dGVzdHBhc3N3b3Jk');
			expect(response.cookie).toBe('session=secret');
		});

		test.each([
			[
				'https://example.com',
				'https://example.com',
				'https://testuser:testpassword@example.com/redirect',
				false,
				'session=secret',
			],
			[
				'http://example.com',
				'https://example.com',
				'http://testuser:testpassword@example.com/redirect',
				false,
				'session=secret',
			],
			[
				'https://example.com',
				'https://otherdomain.com',
				'https://testuser:testpassword@example.com/redirect',
				true,
				undefined,
			],
		])(
			'should keep URL Basic auth instead of restoring authorization header on allowed redirect from %s to %s',
			async (
				fromOrigin,
				toOrigin,
				requestUrl,
				sendCredentialsOnCrossOriginRedirect,
				expectedCookie,
			) => {
				let firstHopAuth: unknown;
				nock(fromOrigin)
					.get('/redirect')
					.reply(
						301,
						function () {
							firstHopAuth = this.req.headers.authorization;
							return '';
						},
						{ Location: `${toOrigin}/test` },
					);
				nock(toOrigin)
					.get('/test')
					.reply(200, function () {
						return this.req.headers;
					});

				const response = (await httpRequest({
					url: requestUrl,
					headers: {
						Authorization: 'Bearer user-token',
						Cookie: 'session=secret',
					},
					sendCredentialsOnCrossOriginRedirect,
				})) as Record<string, string | undefined>;

				expect(firstHopAuth).toBe('Basic dGVzdHVzZXI6dGVzdHBhc3N3b3Jk');
				expect(response.authorization).toBe('Basic dGVzdHVzZXI6dGVzdHBhc3N3b3Jk');
				expect(response.cookie).toBe(expectedCookie);
			},
		);

		test('should forward whitespace-padded credential header names on same-host http-to-https upgrade', async () => {
			nock('http://example.com')
				.get('/redirect')
				.reply(301, '', { Location: 'https://example.com/test' });
			nock('https://example.com')
				.get('/test')
				.reply(200, function () {
					return this.req.headers;
				});

			const response = (await httpRequest({
				url: 'http://example.com/redirect',
				headers: {
					'authorization ': 'Bearer secret',
					' cookie ': 'session=secret',
				},
			})) as Record<string, string | undefined>;

			expect(response.authorization).toBe('Bearer secret');
			expect(response.cookie).toBe('session=secret');
		});

		test('should forward Bearer credential on cross-origin redirect when a lowercase authorization header param was also configured', async () => {
			let firstHopAuth: unknown;
			nock(baseUrl)
				.get('/redirect')
				.reply(
					301,
					function () {
						firstHopAuth = this.req.headers.authorization;
						return '';
					},
					{ Location: 'https://otherdomain.com/test' },
				);
			nock('https://otherdomain.com')
				.get('/test')
				.reply(200, function () {
					return this.req.headers;
				});

			const response = (await httpRequest({
				url: `${baseUrl}/redirect`,
				headers: {
					authorization: 'Bearer param-token',
					Authorization: 'Bearer cred-token',
					Cookie: 'session=secret',
					'X-Other-Header': 'otherHeaderContent',
				},
				sendCredentialsOnCrossOriginRedirect: true,
			})) as Record<string, string | undefined>;

			expect(firstHopAuth).toBe('Bearer cred-token');
			expect(response.authorization).toBe('Bearer cred-token');
			expect(response.cookie).toBeUndefined();
			expect(response['x-other-header']).toBe('otherHeaderContent');
		});

		test('should preserve Digest authorization header on http-to-https redirect after 401 challenge', async () => {
			nock('http://example.com', { badheaders: ['authorization'] })
				.get('/redirect')
				.reply(401, '', {
					'www-authenticate': 'Digest realm="test", nonce="abc123", qop="auth"',
				});
			nock('http://example.com', { reqheaders: { authorization: /^Digest /i } })
				.get('/redirect')
				.reply(302, '', { Location: 'https://example.com/redirect' });
			nock('https://example.com')
				.get('/redirect')
				.reply(200, function () {
					return this.req.headers;
				});

			const response = (await httpRequest({
				url: 'http://example.com/redirect',
				auth: {
					username: 'testuser',
					password: 'testpassword',
					sendImmediately: false,
				},
			})) as Record<string, string | undefined>;

			expect(response.authorization).toMatch(
				/^Digest username="testuser",realm="test",nonce="abc123"/,
			);
		});
	});
});

describe('SSRF protection', () => {
	const baseUrl = 'https://example.com';

	const createSsrfBridge = (overrides?: Partial<SsrfBridge>): SsrfBridge => ({
		validateIp: vi.fn().mockReturnValue({ ok: true, result: undefined }),
		validateUrl: vi.fn().mockResolvedValue({ ok: true, result: undefined }),
		validateConnectionHost: vi.fn().mockReturnValue({ ok: true, result: undefined }),
		validateRedirectSync: vi.fn(),
		createSecureLookup: vi.fn().mockReturnValue(vi.fn()),
		...overrides,
	});

	beforeEach(() => {
		nock.cleanAll();
	});

	describe('httpRequest with an absolute url and a malformed baseURL', () => {
		test.each(['http:///', 'https://'])(
			'should ignore baseURL %s and validate the absolute url',
			async (baseURL) => {
				const ssrfBridge = createSsrfBridge();
				nock(baseUrl).get('/data').reply(200, 'ok');

				await expect(
					httpRequest({ url: `${baseUrl}/data`, baseURL, method: 'GET' }, ssrfBridge),
				).resolves.toEqual('ok');
				expect(ssrfBridge.validateUrl).toHaveBeenCalledWith(new URL(`${baseUrl}/data`));
				expect(ssrfBridge.createSecureLookup).toHaveBeenCalled();
			},
		);
	});

	describe('httpRequest with an unresolvable target', () => {
		test('should reject a target that cannot be resolved before sending the request', async () => {
			const ssrfBridge = createSsrfBridge();

			await expect(
				httpRequest({ url: '/check', baseURL: 'http://[', method: 'GET' }, ssrfBridge),
			).rejects.toThrow('The request target is not a valid URL');
		});

		test('should reject a relative url without a baseURL before sending the request', async () => {
			const ssrfBridge = createSsrfBridge();

			await expect(httpRequest({ url: '/check', method: 'GET' }, ssrfBridge)).rejects.toThrow(
				'The request target is not a valid URL',
			);
			expect(ssrfBridge.validateUrl).not.toHaveBeenCalled();
		});

		test.each([
			['http:///', 'http'],
			['http://', 'http'],
			['https://', 'https'],
		])('should validate the target that baseURL %s resolves to', async (baseURL, scheme) => {
			const ssrfBridge = createSsrfBridge({
				validateUrl: vi.fn().mockResolvedValue({ ok: false, error: new Error('Blocked') }),
			});
			const scope = nock('http://127.0.0.1:9777').get('/check').reply(200, 'secret');

			await expect(
				httpRequest({ url: '/127.0.0.1:9777/check', baseURL, method: 'GET' }, ssrfBridge),
			).rejects.toThrow('Blocked');
			expect(ssrfBridge.validateUrl).toHaveBeenCalledWith(
				new URL(`${scheme}://127.0.0.1:9777/check`),
			);
			expect(scope.isDone()).toBe(false);
		});
	});

	describe('convertN8nRequestToAxios with ssrfBridge', () => {
		test('should inject secureLookup into agent options when no proxy', () => {
			const lookupFn = vi.fn();
			const ssrfBridge = createSsrfBridge({
				createSecureLookup: vi.fn().mockReturnValue(lookupFn),
			});

			const axiosConfig = convertN8nRequestToAxios(
				{ method: 'GET', url: 'https://example.com/test' },
				ssrfBridge,
			);

			expect(ssrfBridge.createSecureLookup).toHaveBeenCalled();
			expect((axiosConfig.httpsAgent as HttpsAgent).options.lookup).toBe(lookupFn);
		});

		test('should NOT inject secureLookup when proxy is configured', () => {
			const lookupFn = vi.fn();
			const ssrfBridge = createSsrfBridge({
				createSecureLookup: vi.fn().mockReturnValue(lookupFn),
			});

			const axiosConfig = convertN8nRequestToAxios(
				{
					method: 'GET',
					url: 'https://example.com/test',
					proxy: { host: 'my-proxy', port: 8080 },
				},
				ssrfBridge,
			);

			expect((axiosConfig.httpsAgent as HttpsAgent).options.lookup).toBeUndefined();
		});

		test('should not inject secureLookup when ssrfBridge is absent', () => {
			const axiosConfig = convertN8nRequestToAxios({
				method: 'GET',
				url: 'https://example.com/test',
			});

			expect((axiosConfig.httpsAgent as HttpsAgent).options.lookup).toBeUndefined();
		});
	});

	describe('domain allowlist enforcement', () => {
		describe('httpRequest', () => {
			test('should block requests to disallowed domains', async () => {
				await expect(
					httpRequest({
						method: 'GET',
						url: `${baseUrl}/data`,
						allowedDomains: 'other.com',
					}),
				).rejects.toThrow('Domain not allowed');
			});

			test.each([['example.com'], [undefined]])(
				'should allow requests to allowed domains when allowedDomains is %s',
				async (allowedDomains) => {
					nock(baseUrl).get('/data').reply(200, 'ok');

					const response = await httpRequest({
						method: 'GET',
						url: `${baseUrl}/data`,
						allowedDomains,
					});

					expect(response).toEqual('ok');
				},
			);

			test('should block redirects to disallowed domains', async () => {
				nock(baseUrl).get('/redirect').reply(301, '', { Location: 'https://not-allowed.com/data' });
				nock('https://not-allowed.com').get('/data').reply(200, 'not-ok');

				await expect(
					httpRequest({
						method: 'GET',
						url: `${baseUrl}/redirect`,
						allowedDomains: 'example.com',
					}),
				).rejects.toThrow('Domain not allowed');
			});

			test.each([['example.com, allowed.com'], [undefined]])(
				'should allow redirects to allowed domains when allowedDomains is %s',
				async (allowedDomains) => {
					nock(baseUrl).get('/redirect').reply(301, '', { Location: 'https://allowed.com/data' });
					nock('https://allowed.com').get('/data').reply(200, 'ok');

					const response = await httpRequest({
						method: 'GET',
						url: `${baseUrl}/redirect`,
						allowedDomains,
					});

					expect(response).toEqual('ok');
				},
			);

			test('should support wildcard domains in allowedDomains', async () => {
				nock('https://api.example.com').get('/data').reply(200, 'ok');

				const response = await httpRequest({
					method: 'GET',
					url: 'https://api.example.com/data',
					allowedDomains: '*.example.com',
				});

				expect(response).toEqual('ok');
			});

			test('should block wildcard domains that do not match', async () => {
				await expect(
					httpRequest({
						method: 'GET',
						url: 'https://blocked.com/data',
						allowedDomains: '*.example.com',
					}),
				).rejects.toThrow('Domain not allowed');
			});

			describe('with a proxy', () => {
				let proxy: RecordingProxy;

				beforeEach(async () => {
					nock.restore();
					proxy = await startRecordingProxy();
				});

				afterEach(async () => {
					await proxy.close();
					nock.activate();
				});

				test('should block a proxy that is not in allowedDomains', async () => {
					await expect(
						httpRequest({
							method: 'GET',
							url: 'http://example.com/data',
							headers: { Authorization: 'Bearer token' },
							proxy: { host: proxy.host, port: proxy.port },
							allowedDomains: 'example.com',
						}),
					).rejects.toThrow('Domain not allowed');

					expect(proxy.received).toHaveLength(0);
				});

				test.each([['example.com, 127.0.0.1'], [undefined]])(
					'should use the proxy when allowedDomains is %s',
					async (allowedDomains) => {
						const response = await httpRequest({
							method: 'GET',
							url: 'http://example.com/data',
							proxy: { host: proxy.host, port: proxy.port },
							allowedDomains,
						});

						expect(response).toEqual('ok');
						expect(proxy.received).toHaveLength(1);
					},
				);
			});
		});

		describe('convertN8nRequestToAxios', () => {
			test('should pass allowedDomains to beforeRedirect', () => {
				const axiosConfig = convertN8nRequestToAxios({
					method: 'GET',
					url: `${baseUrl}/test`,
					allowedDomains: 'example.com',
				});
				const redirectOptions = {
					agents: {},
					hostname: 'not-allowed.com',
					href: 'https://not-allowed.com/data',
				};

				expect(axiosConfig.beforeRedirect).toBeDefined();
				expect(() => axiosConfig.beforeRedirect!(redirectOptions, mock(), mock())).toThrow(
					'Domain not allowed',
				);
			});

			test.each([['example.com'], [undefined]])(
				'should not block redirects when allowedDomains is %s',
				(allowedDomains) => {
					const axiosConfig = convertN8nRequestToAxios({
						method: 'GET',
						url: `${baseUrl}/test`,
						allowedDomains,
					});
					const redirectOptions = {
						agents: {},
						hostname: 'example.com',
						href: 'https://example.com/data',
					};

					expect(axiosConfig.beforeRedirect).toBeDefined();
					expect(() => axiosConfig.beforeRedirect!(redirectOptions, mock(), mock())).not.toThrow();
				},
			);
		});
	});
});
