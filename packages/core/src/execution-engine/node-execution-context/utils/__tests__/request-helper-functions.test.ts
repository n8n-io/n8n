import FormData from 'form-data';
import type { Agent as HttpsAgent } from 'https';
import { mock, mockDeep } from 'jest-mock-extended';
import type {
	IAllExecuteFunctions,
	IDataObject,
	IExecuteFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	INode,
	IRequestOptions,
	IWorkflowDataProxyAdditionalKeys,
	IWorkflowExecuteAdditionalData,
	PaginationOptions,
	Workflow,
} from 'n8n-workflow';
import nock from 'nock';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { SecureContextOptions } from 'tls';

import type { ExecutionLifecycleHooks } from '@/execution-engine/execution-lifecycle-hooks';

import {
	applyPaginationRequestData,
	convertN8nRequestToAxios,
	getRequestHelperFunctions,
	httpRequest,
	invokeAxios,
	parseRequestObject,
	proxyRequestToAxios,
	refreshOAuth2Token,
	removeEmptyBody,
} from '../request-helper-functions';
import { createFormDataObject } from '../request-helpers/axios-utils';

async function startRecordingProxy() {
	const receivedUrls: Array<string | undefined> = [];
	const server = createServer((req, res) => {
		receivedUrls.push(req.url);
		res.end('ok');
	});
	const host = '127.0.0.1';
	await new Promise<void>((resolve) => server.listen(0, host, resolve));
	const { port } = server.address() as AddressInfo;

	return {
		url: `http://${host}:${port}`,
		host,
		port,
		receivedUrls,
		close: async () => {
			server.closeAllConnections();
			await new Promise<void>((resolve) => server.close(() => resolve()));
		},
	};
}

type RecordingProxy = Awaited<ReturnType<typeof startRecordingProxy>>;

function useRecordingProxy() {
	const ref = {} as { proxy: RecordingProxy };

	beforeEach(async () => {
		nock.restore();
		ref.proxy = await startRecordingProxy();
	});

	afterEach(async () => {
		await ref.proxy.close();
		nock.activate();
	});

	return ref;
}

describe('Request Helper Functions', () => {
	describe('proxyRequestToAxios', () => {
		const baseUrl = 'https://example.de';
		const workflow = mock<Workflow>();
		const hooks = mock<ExecutionLifecycleHooks>();
		const additionalData = mock<IWorkflowExecuteAdditionalData>({ hooks });
		const node = mock<INode>();

		beforeEach(() => {
			hooks.runHook.mockClear();
		});

		test('should rethrow an error with `status` property', async () => {
			nock(baseUrl).get('/test').reply(400);

			try {
				await proxyRequestToAxios(workflow, additionalData, node, `${baseUrl}/test`);
			} catch (error) {
				expect(error.status).toEqual(400);
			}
		});

		test('should not throw if the response status is 200', async () => {
			nock(baseUrl).get('/test').reply(200);
			await proxyRequestToAxios(workflow, additionalData, node, `${baseUrl}/test`);
			expect(hooks.runHook).toHaveBeenCalledWith('nodeFetchedData', [workflow.id, node]);
		});

		test('should throw if the response status is 403', async () => {
			const headers = { 'content-type': 'text/plain' };
			nock(baseUrl).get('/test').reply(403, 'Forbidden', headers);
			try {
				await proxyRequestToAxios(workflow, additionalData, node, `${baseUrl}/test`);
			} catch (error) {
				expect(error.statusCode).toEqual(403);
				expect(error.request).toBeUndefined();
				expect(error.response).toMatchObject({ headers, status: 403 });
				expect(error.options).toMatchObject({
					headers: { Accept: '*/*' },
					method: 'get',
					url: 'https://example.de/test',
				});
				expect(error.config).toBeUndefined();
				expect(error.message).toEqual('403 - "Forbidden"');
			}
			expect(hooks.runHook).not.toHaveBeenCalled();
		});

		test('should not throw if the response status is 404, but `simple` option is set to `false`', async () => {
			nock(baseUrl).get('/test').reply(404, 'Not Found');
			const response = await proxyRequestToAxios(workflow, additionalData, node, {
				url: `${baseUrl}/test`,
				simple: false,
			});

			expect(response).toEqual('Not Found');
			expect(hooks.runHook).toHaveBeenCalledWith('nodeFetchedData', [workflow.id, node]);
		});

		test('should return full response when `resolveWithFullResponse` is set to true', async () => {
			nock(baseUrl).get('/test').reply(404, 'Not Found');
			const response = await proxyRequestToAxios(workflow, additionalData, node, {
				url: `${baseUrl}/test`,
				resolveWithFullResponse: true,
				simple: false,
			});

			expect(response).toMatchObject({
				body: 'Not Found',
				headers: {},
				statusCode: 404,
				statusMessage: 'Not Found',
			});
			expect(hooks.runHook).toHaveBeenCalledWith('nodeFetchedData', [workflow.id, node]);
		});

		describe('redirects', () => {
			test('should forward authorization header', async () => {
				nock(baseUrl).get('/redirect').reply(301, '', { Location: 'https://otherdomain.com/test' });
				nock('https://otherdomain.com')
					.get('/test')
					.reply(200, function () {
						return this.req.headers;
					});

				const response = await proxyRequestToAxios(workflow, additionalData, node, {
					url: `${baseUrl}/redirect`,
					auth: {
						username: 'testuser',
						password: 'testpassword',
					},
					headers: {
						'X-Other-Header': 'otherHeaderContent',
					},
					resolveWithFullResponse: true,
				});

				expect(response.statusCode).toBe(200);
				const forwardedHeaders = JSON.parse(response.body);
				expect(forwardedHeaders.authorization).toBe('Basic dGVzdHVzZXI6dGVzdHBhc3N3b3Jk');
				expect(forwardedHeaders['x-other-header']).toBe('otherHeaderContent');
			});

			test('should follow redirects by default', async () => {
				nock(baseUrl)
					.get('/redirect')
					.reply(301, '', { Location: `${baseUrl}/test` });
				nock(baseUrl).get('/test').reply(200, 'Redirected');

				const response = await proxyRequestToAxios(workflow, additionalData, node, {
					url: `${baseUrl}/redirect`,
					resolveWithFullResponse: true,
				});

				expect(response).toMatchObject({
					body: 'Redirected',
					headers: {},
					statusCode: 200,
				});
			});

			test('should strip authorization and cookie headers on same-host http to https redirect when cross-origin credentials are disabled', async () => {
				nock('http://api.example.com')
					.get('/redirect')
					.reply(301, '', { Location: 'https://api.example.com/test' });
				nock('https://api.example.com')
					.get('/test')
					.reply(200, function () {
						return this.req.headers;
					});

				const response = await proxyRequestToAxios(workflow, additionalData, node, {
					url: 'http://api.example.com/redirect',
					headers: {
						Authorization: 'Bearer secret-token',
						Cookie: 'session=abc123',
					},
					sendCredentialsOnCrossOriginRedirect: false,
					resolveWithFullResponse: true,
				});

				expect(response.statusCode).toBe(200);
				const forwardedHeaders = JSON.parse(response.body);
				expect(forwardedHeaders.authorization).toBeUndefined();
				expect(forwardedHeaders.cookie).toBeUndefined();
			});

			test('should strip authorization and cookie headers on https to http downgrade when cross-origin credentials are disabled', async () => {
				nock('https://api.example.com')
					.get('/redirect')
					.reply(301, '', { Location: 'http://api.example.com/test' });
				nock('http://api.example.com')
					.get('/test')
					.reply(200, function () {
						return this.req.headers;
					});

				const response = await proxyRequestToAxios(workflow, additionalData, node, {
					url: 'https://api.example.com/redirect',
					headers: {
						Authorization: 'Bearer secret-token',
						Cookie: 'session=abc123',
					},
					sendCredentialsOnCrossOriginRedirect: false,
					resolveWithFullResponse: true,
				});

				expect(response.statusCode).toBe(200);
				const forwardedHeaders = JSON.parse(response.body);
				expect(forwardedHeaders.authorization).toBeUndefined();
				expect(forwardedHeaders.cookie).toBeUndefined();
			});

			test('should strip cookie header on cross-origin redirect even when cross-origin credentials are enabled', async () => {
				nock(baseUrl).get('/redirect').reply(301, '', { Location: 'https://otherdomain.com/test' });
				nock('https://otherdomain.com')
					.get('/test')
					.reply(200, function () {
						return this.req.headers;
					});

				const response = await proxyRequestToAxios(workflow, additionalData, node, {
					url: `${baseUrl}/redirect`,
					headers: {
						Authorization: 'Bearer secret-token',
						Cookie: 'session=abc123',
					},
					sendCredentialsOnCrossOriginRedirect: true,
					resolveWithFullResponse: true,
				});

				expect(response.statusCode).toBe(200);
				const forwardedHeaders = JSON.parse(response.body);
				expect(forwardedHeaders.authorization).toBe('Bearer secret-token');
				expect(forwardedHeaders.cookie).toBeUndefined();
			});

			test('should strip authorization and cookie headers on both hops of an http -> https -> http chain when cross-origin credentials are disabled', async () => {
				let httpsHopHeaders: Record<string, string | string[] | undefined> | undefined;
				nock('http://api.example.com')
					.get('/start')
					.reply(301, '', { Location: 'https://api.example.com/secure' });
				nock('https://api.example.com')
					.get('/secure')
					.reply(
						302,
						function () {
							httpsHopHeaders = this.req.headers;
							return '';
						},
						{ Location: 'http://api.example.com/downgrade' },
					);
				nock('http://api.example.com')
					.get('/downgrade')
					.reply(200, function () {
						return this.req.headers;
					});

				const response = await proxyRequestToAxios(workflow, additionalData, node, {
					url: 'http://api.example.com/start',
					headers: {
						Authorization: 'Bearer secret-token',
						Cookie: 'session=abc123',
					},
					sendCredentialsOnCrossOriginRedirect: false,
					resolveWithFullResponse: true,
				});

				expect(response.statusCode).toBe(200);
				expect(httpsHopHeaders).toBeDefined();
				expect(httpsHopHeaders?.authorization).toBeUndefined();
				expect(httpsHopHeaders?.cookie).toBeUndefined();
				const downgradedHeaders = JSON.parse(response.body);
				expect(downgradedHeaders.authorization).toBeUndefined();
				expect(downgradedHeaders.cookie).toBeUndefined();
			});

			test('should strip Basic auth and cookie on both hops of an http -> https -> http chain when cross-origin credentials are disabled', async () => {
				let httpsHopHeaders: Record<string, string | string[] | undefined> | undefined;
				nock('http://api.example.com')
					.get('/start')
					.reply(301, '', { Location: 'https://api.example.com/secure' });
				nock('https://api.example.com')
					.get('/secure')
					.reply(
						302,
						function () {
							httpsHopHeaders = this.req.headers;
							return '';
						},
						{ Location: 'http://api.example.com/downgrade' },
					);
				nock('http://api.example.com')
					.get('/downgrade')
					.reply(200, function () {
						return this.req.headers;
					});

				const response = await proxyRequestToAxios(workflow, additionalData, node, {
					url: 'http://api.example.com/start',
					auth: {
						username: 'testuser',
						password: 'testpassword',
					},
					headers: {
						Cookie: 'session=abc123',
					},
					sendCredentialsOnCrossOriginRedirect: false,
					resolveWithFullResponse: true,
				});

				expect(response.statusCode).toBe(200);
				expect(httpsHopHeaders).toBeDefined();
				expect(httpsHopHeaders?.authorization).toBeUndefined();
				expect(httpsHopHeaders?.cookie).toBeUndefined();
				const downgradedHeaders = JSON.parse(response.body);
				expect(downgradedHeaders.authorization).toBeUndefined();
				expect(downgradedHeaders.cookie).toBeUndefined();
			});

			test('should strip cookie but keep authorization on http -> https -> http downgrade chain when cross-origin credentials are enabled', async () => {
				nock('http://api.example.com')
					.get('/start')
					.reply(301, '', { Location: 'https://api.example.com/secure' });
				nock('https://api.example.com')
					.get('/secure')
					.reply(302, '', { Location: 'http://api.example.com/downgrade' });
				nock('http://api.example.com')
					.get('/downgrade')
					.reply(200, function () {
						return this.req.headers;
					});

				const response = await proxyRequestToAxios(workflow, additionalData, node, {
					url: 'http://api.example.com/start',
					headers: {
						Authorization: 'Bearer secret-token',
						Cookie: 'session=abc123',
					},
					sendCredentialsOnCrossOriginRedirect: true,
					resolveWithFullResponse: true,
				});

				expect(response.statusCode).toBe(200);
				const downgradedHeaders = JSON.parse(response.body);
				expect(downgradedHeaders.authorization).toBe('Bearer secret-token');
				expect(downgradedHeaders.cookie).toBeUndefined();
			});

			test('should not re-add authorization or cookie on http -> https -> https redirect chain when cross-origin credentials are disabled', async () => {
				nock('http://api.example.com')
					.get('/start')
					.reply(301, '', { Location: 'https://api.example.com/mid' });
				nock('https://api.example.com')
					.get('/mid')
					.reply(302, '', { Location: 'https://api.example.com/final' });
				nock('https://api.example.com')
					.get('/final')
					.reply(200, function () {
						return this.req.headers;
					});

				const response = await proxyRequestToAxios(workflow, additionalData, node, {
					url: 'http://api.example.com/start',
					headers: {
						Authorization: 'Bearer secret-token',
						Cookie: 'session=abc123',
					},
					sendCredentialsOnCrossOriginRedirect: false,
					resolveWithFullResponse: true,
				});

				expect(response.statusCode).toBe(200);
				const finalHeaders = JSON.parse(response.body);
				expect(finalHeaders.authorization).toBeUndefined();
				expect(finalHeaders.cookie).toBeUndefined();
			});

			test('should not re-add credentials on http -> https -> http -> https chain after downgrade', async () => {
				nock('http://api.example.com')
					.get('/start')
					.reply(301, '', { Location: 'https://api.example.com/secure' });
				nock('https://api.example.com')
					.get('/secure')
					.reply(302, '', { Location: 'http://api.example.com/downgrade' });
				nock('http://api.example.com')
					.get('/downgrade')
					.reply(302, '', { Location: 'https://api.example.com/reupgrade' });
				nock('https://api.example.com')
					.get('/reupgrade')
					.reply(200, function () {
						return this.req.headers;
					});

				const response = await proxyRequestToAxios(workflow, additionalData, node, {
					url: 'http://api.example.com/start',
					headers: {
						Authorization: 'Bearer secret-token',
						Cookie: 'session=abc123',
					},
					sendCredentialsOnCrossOriginRedirect: false,
					resolveWithFullResponse: true,
				});

				expect(response.statusCode).toBe(200);
				const finalHeaders = JSON.parse(response.body);
				expect(finalHeaders.authorization).toBeUndefined();
				expect(finalHeaders.cookie).toBeUndefined();
			});

			test('should strip authorization and cookie headers on cross-origin subdomain redirect when cross-origin credentials are disabled', async () => {
				nock('https://example.com')
					.get('/start')
					.reply(302, '', { Location: 'https://sub.example.com/target' });
				nock('https://sub.example.com')
					.get('/target')
					.reply(200, function () {
						return this.req.headers;
					});

				const response = await proxyRequestToAxios(workflow, additionalData, node, {
					url: 'https://example.com/start',
					headers: {
						Authorization: 'Bearer secret-token',
						Cookie: 'session=abc123',
					},
					sendCredentialsOnCrossOriginRedirect: false,
					resolveWithFullResponse: true,
				});

				expect(response.statusCode).toBe(200);
				const finalHeaders = JSON.parse(response.body);
				expect(finalHeaders.authorization).toBeUndefined();
				expect(finalHeaders.cookie).toBeUndefined();
			});

			test('should strip authorization and cookie headers on relative redirect to a different host via Host header when cross-origin credentials are disabled', async () => {
				nock('https://example.com').get('/start').reply(302, '', { Location: '/target' });
				nock('https://sub.example.com')
					.get('/target')
					.reply(200, function () {
						return this.req.headers;
					});

				const response = await proxyRequestToAxios(workflow, additionalData, node, {
					url: 'https://example.com/start',
					headers: {
						Host: 'sub.example.com',
						Authorization: 'Bearer secret-token',
						Cookie: 'session=abc123',
					},
					sendCredentialsOnCrossOriginRedirect: false,
					resolveWithFullResponse: true,
				});

				expect(response.statusCode).toBe(200);
				const finalHeaders = JSON.parse(response.body);
				expect(finalHeaders.authorization).toBeUndefined();
				expect(finalHeaders.cookie).toBeUndefined();
			});

			test('should keep cookie and authorization on relative redirect to a subdomain via Host header when cross-origin credentials are enabled', async () => {
				nock('https://example.com').get('/start').reply(302, '', { Location: '/target' });
				nock('https://sub.example.com')
					.get('/target')
					.reply(200, function () {
						return this.req.headers;
					});

				const response = await proxyRequestToAxios(workflow, additionalData, node, {
					url: 'https://example.com/start',
					headers: {
						Host: 'sub.example.com',
						Authorization: 'Bearer secret-token',
						Cookie: 'session=abc123',
					},
					sendCredentialsOnCrossOriginRedirect: true,
					resolveWithFullResponse: true,
				});

				expect(response.statusCode).toBe(200);
				const finalHeaders = JSON.parse(response.body);
				expect(finalHeaders.authorization).toBe('Bearer secret-token');
				expect(finalHeaders.cookie).toBe('session=abc123');
			});

			test('should not follow redirects when configured', async () => {
				nock(baseUrl)
					.get('/redirect')
					.reply(301, '', { Location: `${baseUrl}/test` });
				nock(baseUrl).get('/test').reply(200, 'Redirected');

				await expect(
					proxyRequestToAxios(workflow, additionalData, node, {
						url: `${baseUrl}/redirect`,
						resolveWithFullResponse: true,
						followRedirect: false,
					}),
				).rejects.toThrowError(expect.objectContaining({ statusCode: 301 }));
			});
		});

		describe('domain allowlist', () => {
			test('should block a URL that is not in allowedDomains', async () => {
				const scope = nock(baseUrl).get('/test').reply(200, 'ok');

				await expect(
					proxyRequestToAxios(workflow, additionalData, node, {
						url: `${baseUrl}/test`,
						allowedDomains: 'other.com',
					}),
				).rejects.toThrow('Domain not allowed');

				expect(scope.isDone()).toBe(false);
				nock.cleanAll();
			});

			test('should show only the host in the error message', async () => {
				const error = await proxyRequestToAxios(workflow, additionalData, node, {
					url: `${baseUrl}/path-value?inline=query-value`,
					qs: { api_key: 'param-value' },
					allowedDomains: 'other.com',
				}).catch((e: Error) => e);

				expect(error.message).toContain('restricted from accessing example.de.');
				expect(error.message).not.toMatch(/path-value|query-value|param-value/);
			});

			test('should show only the proxy host in the error message', async () => {
				const error = await proxyRequestToAxios(workflow, additionalData, node, {
					url: `${baseUrl}/test`,
					proxy: 'http://user:proxy-password@proxy.test:8080',
					allowedDomains: 'example.de',
				}).catch((e: Error) => e);

				expect(error.message).toContain('restricted from accessing proxy.test:8080.');
				expect(error.message).not.toContain('proxy-password');
			});

			test.each([['example.de'], [undefined]])(
				'should allow the URL when allowedDomains is %s',
				async (allowedDomains) => {
					nock(baseUrl).get('/test').reply(200, 'ok');

					const response = await proxyRequestToAxios(workflow, additionalData, node, {
						url: `${baseUrl}/test`,
						allowedDomains,
					});

					expect(response).toEqual('ok');
				},
			);

			describe('with a proxy', () => {
				const ref = useRecordingProxy();

				test('should block a proxy that is not in allowedDomains', async () => {
					await expect(
						proxyRequestToAxios(workflow, additionalData, node, {
							url: 'http://example.de/test',
							proxy: ref.proxy.url,
							allowedDomains: 'example.de',
						}),
					).rejects.toThrow('Domain not allowed');

					expect(ref.proxy.receivedUrls).toHaveLength(0);
				});

				test.each([['example.de, 127.0.0.1'], [undefined]])(
					'should use the proxy when allowedDomains is %s',
					async (allowedDomains) => {
						const response = await proxyRequestToAxios(workflow, additionalData, node, {
							url: 'http://example.de/test',
							proxy: ref.proxy.url,
							allowedDomains,
						});

						expect(response).toEqual('ok');
						expect(ref.proxy.receivedUrls).toEqual(['http://example.de/test']);
					},
				);
			});
		});
	});

	describe('invokeAxios', () => {
		const baseUrl = 'https://example.de';

		beforeEach(() => {
			nock.cleanAll();
			jest.clearAllMocks();
		});

		it('should throw error for non-401 status codes', async () => {
			nock(baseUrl).get('/test').reply(500, {});

			await expect(invokeAxios({ url: `${baseUrl}/test` })).rejects.toThrow(
				'Request failed with status code 500',
			);
		});

		it('should throw error on 401 without digest auth challenge', async () => {
			nock(baseUrl).get('/test').reply(401, {});

			await expect(
				invokeAxios(
					{
						url: `${baseUrl}/test`,
					},
					{ sendImmediately: false },
				),
			).rejects.toThrow('Request failed with status code 401');
		});

		it('should make successful requests', async () => {
			nock(baseUrl).get('/test').reply(200, { success: true });

			const response = await invokeAxios({
				url: `${baseUrl}/test`,
			});

			expect(response.status).toBe(200);
			expect(response.data).toEqual({ success: true });
		});

		it('should handle digest auth when receiving 401 with nonce', async () => {
			nock(baseUrl)
				.get('/test')
				.matchHeader('authorization', 'Basic dXNlcjpwYXNz')
				.once()
				.reply(401, {}, { 'www-authenticate': 'Digest realm="test", nonce="abc123", qop="auth"' });

			nock(baseUrl)
				.get('/test')
				.matchHeader(
					'authorization',
					/^Digest username="user",realm="test",nonce="abc123",uri="\/test",qop="auth",algorithm="MD5",response="[0-9a-f]{32}"/,
				)
				.reply(200, { success: true });

			const response = await invokeAxios(
				{
					url: `${baseUrl}/test`,
					auth: {
						username: 'user',
						password: 'pass',
					},
				},
				{ sendImmediately: false },
			);

			expect(response.status).toBe(200);
			expect(response.data).toEqual({ success: true });
		});
	});

	describe('removeEmptyBody', () => {
		test.each(['GET', 'HEAD', 'OPTIONS'] as IHttpRequestMethods[])(
			'Should remove empty body for %s',
			async (method) => {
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
			async (method) => {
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
			async (method) => {
				const requestOptions = {
					method,
					body: {},
				} as IHttpRequestOptions | IRequestOptions;
				removeEmptyBody(requestOptions);
				expect(requestOptions.body).toEqual({});
			},
		);
	});

	describe('parseRequestObject', () => {
		test('should handle basic request options', async () => {
			const axiosOptions = await parseRequestObject({
				url: 'https://example.com',
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: { key: 'value' },
			});

			expect(axiosOptions).toEqual(
				expect.objectContaining({
					url: 'https://example.com',
					method: 'POST',
					headers: { accept: '*/*', 'content-type': 'application/json' },
					data: { key: 'value' },
					maxRedirects: 0,
				}),
			);
		});

		test('should set correct headers for FormData', async () => {
			const formData = new FormData();
			formData.append('key', 'value');

			const axiosOptions = await parseRequestObject({
				url: 'https://example.com',
				formData,
				headers: {
					'content-type': 'multipart/form-data',
				},
			});

			expect(axiosOptions.headers).toMatchObject({
				accept: '*/*',
				'content-length': 163,
				'content-type': expect.stringMatching(/^multipart\/form-data; boundary=/),
			});

			expect(axiosOptions.data).toBeInstanceOf(FormData);
		});

		test('should not use Host header for SNI', async () => {
			const axiosOptions = await parseRequestObject({
				url: 'https://example.de/foo/bar',
				headers: { Host: 'other.host.com' },
			});
			expect((axiosOptions.httpsAgent as HttpsAgent).options.servername).toEqual('example.de');
		});

		describe('should set SSL certificates', () => {
			const agentOptions: SecureContextOptions = {
				ca: '-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----',
			};
			const requestObject: IRequestOptions = {
				method: 'GET',
				uri: 'https://example.de',
				agentOptions,
			};

			test('on regular requests', async () => {
				const axiosOptions = await parseRequestObject(requestObject);
				expect((axiosOptions.httpsAgent as HttpsAgent).options).toMatchObject({
					servername: 'example.de',
					...agentOptions,
					noDelay: true,
					path: null,
				});
			});

			test('on redirected requests', async () => {
				const axiosOptions = await parseRequestObject(requestObject);
				expect(axiosOptions.beforeRedirect).toBeDefined;
				// eslint-disable-next-line @typescript-eslint/no-explicit-any
				const redirectOptions: Record<string, any> = {
					agents: {},
					hostname: 'example.de',
					href: requestObject.uri,
				};
				axiosOptions.beforeRedirect!(redirectOptions, mock(), mock());
				expect(redirectOptions.agent).toEqual(redirectOptions.agents.https);
				expect((redirectOptions.agent as HttpsAgent).options).toMatchObject({
					servername: 'example.de',
					...agentOptions,
					noDelay: true,
					path: null,
				});
			});
		});

		describe('when followRedirect is true', () => {
			test.each(['GET', 'HEAD'] as IHttpRequestMethods[])(
				'should set maxRedirects on %s ',
				async (method) => {
					const axiosOptions = await parseRequestObject({
						method,
						followRedirect: true,
						maxRedirects: 1234,
					});
					expect(axiosOptions.maxRedirects).toEqual(1234);
				},
			);

			test.each(['POST', 'PUT', 'PATCH', 'DELETE'] as IHttpRequestMethods[])(
				'should not set maxRedirects on %s ',
				async (method) => {
					const axiosOptions = await parseRequestObject({
						method,
						followRedirect: true,
						maxRedirects: 1234,
					});
					expect(axiosOptions.maxRedirects).toEqual(0);
				},
			);
		});

		describe('when followAllRedirects is true', () => {
			test.each(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as IHttpRequestMethods[])(
				'should set maxRedirects on %s ',
				async (method) => {
					const axiosOptions = await parseRequestObject({
						method,
						followAllRedirects: true,
						maxRedirects: 1234,
					});
					expect(axiosOptions.maxRedirects).toEqual(1234);
				},
			);
		});
	});

	describe('createFormDataObject', () => {
		test('should create FormData with simple key-value pairs', () => {
			const data = { key1: 'value1', key2: 'value2' };
			const formData = createFormDataObject(data);

			expect(formData).toBeInstanceOf(FormData);

			const formDataEntries: string[] = [];
			formData.getHeaders(); // Ensures form data is processed

			formData.on('data', (chunk) => {
				formDataEntries.push(chunk.toString());
			});
		});

		test('should handle array values', () => {
			const data = { files: ['file1.txt', 'file2.txt'] };
			const formData = createFormDataObject(data);

			expect(formData).toBeInstanceOf(FormData);
		});

		test('should handle complex form data with options', () => {
			const data = {
				file: {
					value: Buffer.from('test content'),
					options: {
						filename: 'test.txt',
						contentType: 'text/plain',
					},
				},
			};

			const formData = createFormDataObject(data);

			expect(formData).toBeInstanceOf(FormData);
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
					}),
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
					}),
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
					}),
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

		test('should handle SSL certificate validation', () => {
			const requestOptions: IHttpRequestOptions = {
				method: 'GET',
				url: 'https://example.com',
				skipSslCertificateValidation: true,
			};

			const axiosConfig = convertN8nRequestToAxios(requestOptions);

			expect(axiosConfig.httpsAgent?.options.rejectUnauthorized).toBe(false);
		});
	});

	describe('applyPaginationRequestData', () => {
		test('should merge pagination request data with original request options', () => {
			const originalRequestOptions: IRequestOptions = {
				uri: 'https://original.com/api',
				method: 'GET',
				qs: { page: 1 },
				headers: { 'X-Original-Header': 'original' },
			};

			const paginationRequestData: PaginationOptions['request'] = {
				url: 'https://pagination.com/api',
				body: { key: 'value' },
				headers: { 'X-Pagination-Header': 'pagination' },
			};

			const result = applyPaginationRequestData(originalRequestOptions, paginationRequestData);

			expect(result).toEqual({
				uri: 'https://pagination.com/api',
				url: 'https://pagination.com/api',
				method: 'GET',
				qs: { page: 1 },
				headers: {
					'X-Original-Header': 'original',
					'X-Pagination-Header': 'pagination',
				},
				body: { key: 'value' },
			});
		});

		test('should handle formData correctly', () => {
			const originalRequestOptions: IRequestOptions = {
				uri: 'https://original.com/api',
				method: 'POST',
				formData: { original: 'data' },
			};

			const paginationRequestData: PaginationOptions['request'] = {
				url: 'https://pagination.com/api',
				body: { key: 'value' },
			};

			const result = applyPaginationRequestData(originalRequestOptions, paginationRequestData);

			expect(result).toEqual({
				uri: 'https://pagination.com/api',
				url: 'https://pagination.com/api',
				method: 'POST',
				formData: { key: 'value', original: 'data' },
			});
		});

		test('should handle form data correctly', () => {
			const originalRequestOptions: IRequestOptions = {
				uri: 'https://original.com/api',
				method: 'POST',
				form: { original: 'data' },
			};

			const paginationRequestData: PaginationOptions['request'] = {
				url: 'https://pagination.com/api',
				body: { key: 'value' },
			};

			const result = applyPaginationRequestData(originalRequestOptions, paginationRequestData);

			expect(result).toEqual({
				uri: 'https://pagination.com/api',
				url: 'https://pagination.com/api',
				method: 'POST',
				form: { key: 'value', original: 'data' },
			});
		});

		test('should prefer pagination body over original body', () => {
			const originalRequestOptions: IRequestOptions = {
				uri: 'https://original.com/api',
				method: 'POST',
				body: { original: 'data' },
			};

			const paginationRequestData: PaginationOptions['request'] = {
				url: 'https://pagination.com/api',
				body: { key: 'value' },
			};

			const result = applyPaginationRequestData(originalRequestOptions, paginationRequestData);

			expect(result).toEqual({
				uri: 'https://pagination.com/api',
				url: 'https://pagination.com/api',
				method: 'POST',
				body: { key: 'value', original: 'data' },
			});
		});

		test('should merge complex request options', () => {
			const originalRequestOptions: IRequestOptions = {
				uri: 'https://original.com/api',
				method: 'GET',
				qs: { page: 1, limit: 10 },
				headers: { 'X-Original-Header': 'original' },
				body: { filter: 'active' },
			};

			const paginationRequestData: PaginationOptions['request'] = {
				url: 'https://pagination.com/api',
				body: { key: 'value' },
				headers: { 'X-Pagination-Header': 'pagination' },
				qs: { offset: 20 },
			};

			const result = applyPaginationRequestData(originalRequestOptions, paginationRequestData);

			expect(result).toEqual({
				uri: 'https://pagination.com/api',
				url: 'https://pagination.com/api',
				method: 'GET',
				qs: { offset: 20, limit: 10, page: 1 },
				headers: {
					'X-Original-Header': 'original',
					'X-Pagination-Header': 'pagination',
				},
				body: { key: 'value', filter: 'active' },
			});
		});

		test('should handle edge cases with empty pagination data', () => {
			const originalRequestOptions: IRequestOptions = {
				uri: 'https://original.com/api',
				method: 'GET',
			};

			const paginationRequestData: PaginationOptions['request'] = {};

			const result = applyPaginationRequestData(originalRequestOptions, paginationRequestData);

			expect(result).toEqual({
				uri: 'https://original.com/api',
				method: 'GET',
			});
		});
	});

	describe('requestWithAuthenticationPaginated', () => {
		const node = mock<INode>({ name: 'Test', typeVersion: 1 });

		const setup = () => {
			const paginationOptions = {
				continue: '={{ false }}',
				request: { url: 'https://example.com/page' },
				maxRequests: 1,
			} as unknown as PaginationOptions;

			// Capture the additionalKeys (which carry $request) handed to each
			// resolved expression so we can assert what pagination expressions see.
			const capturedKeys: IWorkflowDataProxyAdditionalKeys[] = [];
			const getParameterValue = jest.fn(
				(parameterValue, _red, _ri, _ii, _name, _cid, _mode, additionalKeys) => {
					if (additionalKeys) capturedKeys.push(additionalKeys);
					if (parameterValue === paginationOptions.request) {
						return { url: 'https://example.com/page' };
					}
					return 1;
				},
			);
			const workflow = mock<Workflow>({ expression: { getParameterValue } });
			const additionalData = mock<IWorkflowExecuteAdditionalData>();
			const helpers = getRequestHelperFunctions(workflow, node, additionalData);

			const request = jest.fn().mockResolvedValue({ body: {}, headers: {}, statusCode: 200 });
			const ctx = { helpers: { request } } as unknown as IExecuteFunctions;

			const requestOptions: IRequestOptions = {
				uri: 'https://example.com',
				headers: { 'x-secret': 'live-secret' },
			};

			return { helpers, ctx, request, requestOptions, paginationOptions, capturedKeys };
		};

		test('exposes the sanitized request to pagination expressions while sending the live one', async () => {
			const { helpers, ctx, request, requestOptions, paginationOptions, capturedKeys } = setup();

			const sanitizedRequest: IDataObject = {
				uri: 'https://example.com',
				headers: { 'x-secret': '**hidden**' },
			};

			await helpers.requestWithAuthenticationPaginated.call(
				ctx,
				requestOptions,
				0,
				paginationOptions,
				undefined,
				undefined,
				sanitizedRequest,
			);

			expect(capturedKeys.length).toBeGreaterThan(0);
			expect(capturedKeys[0].$request).toBe(sanitizedRequest);

			const sentOptions = request.mock.calls[0][0] as IRequestOptions;
			expect((sentOptions.headers as IDataObject)['x-secret']).toBe('live-secret');
		});

		test('falls back to the request options when no sanitized request is provided', async () => {
			const { helpers, ctx, requestOptions, paginationOptions, capturedKeys } = setup();

			await helpers.requestWithAuthenticationPaginated.call(
				ctx,
				requestOptions,
				0,
				paginationOptions,
			);

			expect(capturedKeys[0].$request).toBe(requestOptions);
		});
	});

	describe('httpRequest', () => {
		const baseUrl = 'https://example.com';

		beforeEach(() => {
			nock.cleanAll();
		});

		describe('with a proxy', () => {
			const ref = useRecordingProxy();

			test('should block a proxy that is not in allowedDomains', async () => {
				await expect(
					httpRequest({
						method: 'GET',
						url: 'http://example.com/users',
						proxy: { host: ref.proxy.host, port: ref.proxy.port },
						allowedDomains: 'example.com',
					}),
				).rejects.toThrow('Domain not allowed');

				expect(ref.proxy.receivedUrls).toHaveLength(0);
			});

			test.each([['example.com, 127.0.0.1'], [undefined]])(
				'should use the proxy when allowedDomains is %s',
				async (allowedDomains) => {
					const response = await httpRequest({
						method: 'GET',
						url: 'http://example.com/users',
						proxy: { host: ref.proxy.host, port: ref.proxy.port },
						allowedDomains,
					});

					expect(response).toEqual('ok');
					expect(ref.proxy.receivedUrls).toEqual(['http://example.com/users']);
				},
			);
		});

		test.each([
			['https://example.com', 'https://sub.example.com', true],
			['http://example.com', 'https://example.com', true],
			['https://example.com', 'https://otherdomain.com', false],
			['https://example.com', 'http://example.com', false],
			['https://example.com', 'https://example.com:8443', false],
		] as const)(
			'should follow 1.x header rules from %s to %s when forwarding is enabled',
			async (from, to, keepHeaders) => {
				nock(from)
					.get('/start')
					.reply(302, '', { Location: `${to}/end` });
				nock(to)
					.get('/end')
					.reply(200, function () {
						return this.req.headers;
					});

				const result = await httpRequest({
					method: 'GET',
					url: `${from}/start`,
					headers: { authorization: 'Bearer test', cookie: 'sid=test', 'X-Trace-Id': '123' },
					sendCredentialsOnCrossOriginRedirect: true,
				});

				expect(result).toHaveProperty('x-trace-id', '123');
				if (keepHeaders) {
					expect(result).toMatchObject({ authorization: 'Bearer test', cookie: 'sid=test' });
				} else {
					expect(result).not.toHaveProperty('authorization');
					expect(result).not.toHaveProperty('cookie');
				}
			},
		);

		test('should not restore dropped headers on a later subdomain redirect', async () => {
			nock(baseUrl).get('/start').reply(302, '', { Location: 'https://otherdomain.com/mid' });
			nock('https://otherdomain.com')
				.get('/mid')
				.reply(302, '', { Location: 'https://sub.otherdomain.com/end' });
			nock('https://sub.otherdomain.com')
				.get('/end')
				.reply(200, function () {
					return this.req.headers;
				});

			const result = await httpRequest({
				method: 'GET',
				url: `${baseUrl}/start`,
				headers: { authorization: 'Bearer test', cookie: 'sid=test' },
				sendCredentialsOnCrossOriginRedirect: true,
			});

			expect(result).not.toHaveProperty('authorization');
			expect(result).not.toHaveProperty('cookie');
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
				}),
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
	});

	describe('refreshOAuth2Token', () => {
		const baseUrl = 'https://example.com';
		const mockThis = mockDeep<IAllExecuteFunctions>();
		const mockNode = mockDeep<INode>();
		const mockAdditionalData = mockDeep<IWorkflowExecuteAdditionalData>();
		const mockCredentialData = {
			clientId: 'test-client-id',
			clientSecret: 'test-client-secret',
			grantType: 'authorizationCode',
			authUrl: 'https://example.com/auth',
			accessTokenUrl: 'https://example.com/token',
			authentication: 'body',
			scope: 'openid',
			oauthTokenData: {
				access_token: 'old-token',
				refresh_token: 'old-refresh-token',
			},
		};

		beforeEach(() => {
			nock.cleanAll();
			jest.resetAllMocks();
			mockNode.name = 'test-node-name';
			mockNode.credentials = {
				'test-credentials-type': {
					id: 'test-credentials-id',
					name: 'test-credentials-name',
				},
			};
		});

		test('should refresh the OAuth2 token with pkce grant type', async () => {
			mockThis.getCredentials.mockResolvedValue({
				...mockCredentialData,
				clientSecret: undefined,
				grantType: 'pkce',
			});
			nock(baseUrl)
				.post('/token', {
					client_id: 'test-client-id',
					grant_type: 'refresh_token',
					refresh_token: 'old-refresh-token',
				})
				.reply(200, {
					access_token: 'new-token',
					refresh_token: 'new-refresh-token',
				});

			const result = await refreshOAuth2Token.call(
				mockThis,
				'test-credentials-type',
				mockNode,
				mockAdditionalData,
			);

			expect(result).toEqual({
				access_token: 'new-token',
				refresh_token: 'new-refresh-token',
			});
			expect(
				mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
			).toHaveBeenCalledWith(
				mockNode.credentials!['test-credentials-type'],
				'test-credentials-type',
				expect.objectContaining({
					oauthTokenData: expect.objectContaining({
						access_token: 'new-token',
						refresh_token: 'new-refresh-token',
					}),
				}),
			);
		});

		test('should refresh the OAuth2 token with client credentials grant type', async () => {
			mockThis.getCredentials.mockResolvedValue({
				...mockCredentialData,
				grantType: 'clientCredentials',
			});
			nock(baseUrl)
				.post('/token', {
					client_id: 'test-client-id',
					client_secret: 'test-client-secret',
					grant_type: 'client_credentials',
					scope: 'openid',
				})
				.reply(200, {
					access_token: 'new-token',
					refresh_token: 'new-refresh-token',
				});

			const result = await refreshOAuth2Token.call(
				mockThis,
				'test-credentials-type',
				mockNode,
				mockAdditionalData,
			);

			expect(result).toEqual({
				access_token: 'new-token',
				refresh_token: 'new-refresh-token',
			});
			expect(
				mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
			).toHaveBeenCalledWith(
				mockNode.credentials!['test-credentials-type'],
				'test-credentials-type',
				expect.objectContaining({
					oauthTokenData: expect.objectContaining({
						access_token: 'new-token',
						refresh_token: 'new-refresh-token',
					}),
				}),
			);
		});

		test('should refresh the OAuth2 token with authorization code grant type', async () => {
			mockThis.getCredentials.mockResolvedValue(mockCredentialData);
			nock(baseUrl)
				.post('/token', {
					client_id: 'test-client-id',
					client_secret: 'test-client-secret',
					grant_type: 'refresh_token',
					refresh_token: 'old-refresh-token',
				})
				.reply(200, {
					access_token: 'new-token',
					refresh_token: 'new-refresh-token',
				});

			const result = await refreshOAuth2Token.call(
				mockThis,
				'test-credentials-type',
				mockNode,
				mockAdditionalData,
			);

			expect(result).toEqual({
				access_token: 'new-token',
				refresh_token: 'new-refresh-token',
			});
			expect(
				mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
			).toHaveBeenCalledWith(
				mockNode.credentials!['test-credentials-type'],
				'test-credentials-type',
				expect.objectContaining({
					oauthTokenData: expect.objectContaining({
						access_token: 'new-token',
						refresh_token: 'new-refresh-token',
					}),
				}),
			);
		});

		test('should throw an error if the OAuth2 token is not connected', async () => {
			mockThis.getCredentials.mockResolvedValue({
				...mockCredentialData,
				oauthTokenData: undefined,
			});

			await expect(
				refreshOAuth2Token.call(mockThis, 'test-credentials-type', mockNode, mockAdditionalData),
			).rejects.toThrow('OAuth credentials not connected');
			expect(
				mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
			).not.toHaveBeenCalled();
		});

		test('should throw an error if node does not have credentials', async () => {
			mockNode.credentials!['test-credentials-type'] = undefined!;
			mockThis.getCredentials.mockResolvedValue(mockCredentialData);
			nock(baseUrl).post('/token').reply(200, {
				access_token: 'new-token',
				refresh_token: 'new-refresh-token',
			});

			await expect(
				refreshOAuth2Token.call(mockThis, 'test-credentials-type', mockNode, mockAdditionalData),
			).rejects.toThrow('Node does not have credential type');
			expect(
				mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
			).not.toHaveBeenCalled();
		});
	});
});
