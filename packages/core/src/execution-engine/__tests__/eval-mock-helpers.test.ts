import type { IHttpRequestOptions, INode, INodeProperties, IRequestOptions } from 'n8n-workflow';
import { createPrivateKey, createSign } from 'node:crypto';
import { Readable } from 'node:stream';
import { mock } from 'vitest-mock-extended';

import {
	buildEvalMockCredentials,
	callEvalMockHandler,
	isSecretCredentialProperty,
	normalizeLegacyRequest,
	resolveEvalMockRequestUrl,
	serializeMockToHttpResponse,
} from '../eval-mock-helpers';
import type { EvalLlmMockHandler, EvalMockHttpResponse } from '../index';

// ---------------------------------------------------------------------------
// Helper to build a minimal INodeProperties with sensible defaults
// ---------------------------------------------------------------------------
function credProp(overrides: Partial<INodeProperties> & { name: string }): INodeProperties {
	return {
		displayName: overrides.name,
		type: 'string',
		default: '',
		...overrides,
	};
}

describe('eval-mock-helpers', () => {
	// -----------------------------------------------------------------------
	// isSecretCredentialProperty
	// -----------------------------------------------------------------------
	describe('isSecretCredentialProperty', () => {
		it('should classify typeOptions.password as secret', () => {
			expect(
				isSecretCredentialProperty(
					credProp({ name: 'someField', typeOptions: { password: true } }),
				),
			).toBe(true);
		});

		it('should classify secret name patterns as secret', () => {
			const secretNames = [
				'apiKey',
				'secretAccessKey',
				'accessToken',
				'password',
				'credentials',
				'authHeader',
				'connectionString',
				// Also match a config pattern: the secret pattern must win.
				'databasePassword',
				'projectApiKey',
			];
			for (const name of secretNames) {
				expect(isSecretCredentialProperty(credProp({ name }))).toBe(true);
			}
		});

		it('should classify boolean, number, and options types as config', () => {
			expect(
				isSecretCredentialProperty(credProp({ name: 'useTls', type: 'boolean', default: false })),
			).toBe(false);
			expect(
				isSecretCredentialProperty(credProp({ name: 'port', type: 'number', default: 5432 })),
			).toBe(false);
			expect(
				isSecretCredentialProperty(
					credProp({
						name: 'region',
						type: 'options',
						default: 'us-east-1',
						options: [{ name: 'US East', value: 'us-east-1' }],
					}),
				),
			).toBe(false);
		});

		it('should classify config name patterns as config', () => {
			const configNames = [
				'baseUrl',
				'hostname',
				'region',
				'endpoint',
				'subdomain',
				'domain',
				'server',
				'namespace',
				'workspace',
				'database',
			];
			for (const name of configNames) {
				expect(isSecretCredentialProperty(credProp({ name }))).toBe(false);
			}
		});

		it('should fall back to secret for ambiguous string properties', () => {
			expect(isSecretCredentialProperty(credProp({ name: 'customField' }))).toBe(true);
		});

		it.each([
			credProp({ name: 'allowUnauthorizedCerts', type: 'boolean', default: false }),
			credProp({ name: 'tokenExpiredStatusCode', type: 'number', default: 401 }),
			credProp({
				name: 'authentication',
				type: 'options',
				default: 'basicAuth',
				options: [{ name: 'Basic Auth', value: 'basicAuth' }],
			}),
		])('should classify non-string $name as config despite a secret-like name', (prop) => {
			expect(isSecretCredentialProperty(prop)).toBe(false);
		});

		it('should classify a non-string property marked as password as secret', () => {
			expect(
				isSecretCredentialProperty(
					credProp({ name: 'pin', type: 'number', default: 0, typeOptions: { password: true } }),
				),
			).toBe(true);
		});
	});

	// -----------------------------------------------------------------------
	// buildEvalMockCredentials
	// -----------------------------------------------------------------------
	describe('buildEvalMockCredentials', () => {
		it('should mock secret properties with descriptive placeholders', () => {
			const result = buildEvalMockCredentials([
				credProp({ name: 'apiKey', typeOptions: { password: true } }),
				credProp({ name: 'secretAccessKey' }),
			]);

			expect(result.apiKey).toBe('<api-key>');
			expect(result.secretAccessKey).toBe('<secret-access-key>');
		});

		it('should preserve default values for config properties', () => {
			const result = buildEvalMockCredentials([
				credProp({ name: 'baseUrl', default: 'https://api.example.com' }),
				credProp({ name: 'region', type: 'options', default: 'eu-west-1' }),
				credProp({ name: 'port', type: 'number', default: 443 }),
				credProp({ name: 'useTls', type: 'boolean', default: true }),
			]);

			expect(result.baseUrl).toBe('https://api.example.com');
			expect(result.region).toBe('eu-west-1');
			expect(result.port).toBe(443);
			expect(result.useTls).toBe(true);
		});

		it('should fall back to placeholder for config properties with no default', () => {
			const result = buildEvalMockCredentials([
				credProp({ name: 'endpoint', default: undefined as unknown as string }),
			]);

			expect(result.endpoint).toBe('<endpoint>');
		});

		it('should fill an empty config identifier with a placeholder that is valid in a URL', () => {
			const result = buildEvalMockCredentials([
				credProp({ name: 'accountSid' }),
				credProp({ name: 'businessAccountId' }),
				credProp({ name: 'tenantId' }),
				credProp({ name: 'subdomain' }),
				credProp({ name: 'shopSubdomain' }),
				credProp({ name: 'database' }),
			]);

			expect(result.accountSid).toBe('mock-account-sid');
			expect(result.businessAccountId).toBe('mock-business-account-id');
			expect(result.tenantId).toBe('mock-tenant-id');
			expect(result.subdomain).toBe('mock-subdomain');
			expect(result.shopSubdomain).toBe('mock-shop-subdomain');
			expect(result.database).toBe('mock-database');
		});

		it('should keep an empty URL-like config property empty', () => {
			const result = buildEvalMockCredentials([
				credProp({ name: 'url' }),
				credProp({ name: 'baseUrl' }),
				credProp({ name: 'host' }),
				credProp({ name: 'endpoint' }),
				credProp({ name: 'server' }),
			]);

			for (const name of ['url', 'baseUrl', 'host', 'endpoint', 'server']) {
				expect(result[name]).toBe('');
			}
		});

		it('should keep an empty options or hidden config property empty', () => {
			const result = buildEvalMockCredentials([
				credProp({ name: 'apiVersion', type: 'options', options: [] }),
				credProp({ name: 'teamId', type: 'hidden' }),
			]);

			expect(result.apiVersion).toBe('');
			expect(result.teamId).toBe('');
		});

		it('should handle a realistic credential with mixed secret and config properties', () => {
			const result = buildEvalMockCredentials([
				credProp({ name: 'accessKeyId' }),
				credProp({
					name: 'secretAccessKey',
					typeOptions: { password: true },
				}),
				credProp({
					name: 'region',
					type: 'options',
					default: 'us-east-1',
					options: [
						{ name: 'US East', value: 'us-east-1' },
						{ name: 'EU West', value: 'eu-west-1' },
					],
				}),
				credProp({ name: 'customEndpoint', default: 'https://s3.amazonaws.com' }),
			]);

			// Secrets
			expect(result.accessKeyId).toBe('<access-key-id>');
			expect(result.secretAccessKey).toBe('<secret-access-key>');
			// Config
			expect(result.region).toBe('us-east-1');
			expect(result.customEndpoint).toBe('https://s3.amazonaws.com');
		});

		it('should keep the JWT key type default so the node signs with the passphrase', () => {
			const result = buildEvalMockCredentials([
				credProp({
					name: 'keyType',
					type: 'options',
					default: 'passphrase',
					options: [
						{ name: 'Passphrase', value: 'passphrase' },
						{ name: 'PEM Key', value: 'pemKey' },
					],
				}),
				credProp({ name: 'secret', typeOptions: { password: true } }),
				credProp({ name: 'algorithm', type: 'options', default: 'HS256' }),
			]);

			expect(result.keyType).toBe('passphrase');
			expect(result.secret).toBe('<secret>');
			expect(result.algorithm).toBe('HS256');
		});

		it('should always include oauthTokenData with access_token, token_type, and refresh_token', () => {
			const result = buildEvalMockCredentials([
				credProp({ name: 'apiKey', typeOptions: { password: true } }),
			]);

			expect(result.oauthTokenData).toEqual({
				access_token: 'eval-mock-access-token',
				token_type: 'Bearer',
				refresh_token: 'eval-mock-refresh-token',
			});
		});

		it('should always include a privateKey containing an RSA key', () => {
			const result = buildEvalMockCredentials([
				credProp({ name: 'apiKey', typeOptions: { password: true } }),
			]);

			expect(result.privateKey).toEqual(expect.stringContaining('BEGIN RSA PRIVATE KEY'));
			expect(result.privateKey).toEqual(expect.stringContaining('END RSA PRIVATE KEY'));
		});

		it('should include a privateKey that parses and RS256-signs', () => {
			// PEM markers alone are not enough: service-account nodes jwt.sign()
			// with this key before any HTTP request, so it must be a real key.
			const result = buildEvalMockCredentials([]);

			const key = createPrivateKey(String(result.privateKey));
			expect(key.asymmetricKeyType).toBe('rsa');
			const signer = createSign('RSA-SHA256');
			signer.update('eval-mock');
			expect(signer.sign(key).length).toBeGreaterThan(0);
		});

		it('should reuse the same generated privateKey across calls', () => {
			expect(buildEvalMockCredentials([]).privateKey).toBe(buildEvalMockCredentials([]).privateKey);
		});

		it('should return oauthTokenData and privateKey even with empty properties array', () => {
			const result = buildEvalMockCredentials([]);

			expect(Object.keys(result)).toEqual(expect.arrayContaining(['oauthTokenData', 'privateKey']));
			expect(result.oauthTokenData).toBeDefined();
			expect(result.privateKey).toBeDefined();
		});

		it('should produce structurally valid JSON for properties of type "json"', () => {
			const result = buildEvalMockCredentials([
				credProp({ name: 'json', type: 'json', default: '' }),
			]);

			expect(() => JSON.parse(result.json as string)).not.toThrow();
		});
	});

	// -----------------------------------------------------------------------
	// serializeMockToHttpResponse
	// -----------------------------------------------------------------------
	describe('serializeMockToHttpResponse', () => {
		it('should pass through a JSON body as the parsed object', () => {
			const mockResponse: EvalMockHttpResponse = {
				body: { message: 'hello' },
				headers: { 'content-type': 'application/json' },
				statusCode: 200,
			};

			const result = serializeMockToHttpResponse(mockResponse);

			expect(result.body).toEqual({ message: 'hello' });
			expect(Buffer.isBuffer(result.body)).toBe(false);
		});

		it('should mark JSON responses as __bodyResolved', () => {
			// HttpRequestV3's autodetect path only re-decodes body if
			// __bodyResolved is falsy. When we hand over a parsed object we must
			// set this flag so the node skips its Buffer→string→parse pipeline.
			const mockResponse: EvalMockHttpResponse = {
				body: [{ id: 1 }],
				headers: { 'content-type': 'application/json' },
				statusCode: 200,
			};

			const result = serializeMockToHttpResponse(mockResponse) as { __bodyResolved?: boolean };

			expect(result.__bodyResolved).toBe(true);
		});

		it('should pass string bodies through as-is with __bodyResolved on the default path', () => {
			// Matches axios default (responseType: 'json') which returns the
			// original string when JSON.parse fails — consumer-ready.
			const mockResponse: EvalMockHttpResponse = {
				body: 'plain text',
				headers: { 'content-type': 'text/plain' },
				statusCode: 200,
			};

			const result = serializeMockToHttpResponse(mockResponse) as {
				body: unknown;
				__bodyResolved?: boolean;
			};

			expect(result.body).toBe('plain text');
			expect(result.__bodyResolved).toBe(true);
		});

		it('should match JSON content types with charset parameters', () => {
			const mockResponse: EvalMockHttpResponse = {
				body: [{ id: 1 }, { id: 2 }],
				headers: { 'content-type': 'application/json; charset=utf-8' },
				statusCode: 200,
			};

			const result = serializeMockToHttpResponse(mockResponse);

			expect(result.body).toEqual([{ id: 1 }, { id: 2 }]);
			expect(Buffer.isBuffer(result.body)).toBe(false);
		});

		it('should accept mixed-case Content-Type headers', () => {
			const mockResponse: EvalMockHttpResponse = {
				body: { ok: true },
				headers: { 'Content-Type': 'application/json' },
				statusCode: 200,
			};

			const result = serializeMockToHttpResponse(mockResponse);

			expect(result.body).toEqual({ ok: true });
			expect(Buffer.isBuffer(result.body)).toBe(false);
		});

		it('should pass object bodies through regardless of content-type on the default path', () => {
			// Content-Type is not the gatekeeper — axios's default responseType
			// ('json') parses any parseable body. The mock respects the
			// producer's chosen body shape and marks it consumer-ready.
			const mockResponse: EvalMockHttpResponse = {
				body: { message: 'hello' },
				headers: { 'content-type': 'text/plain' },
				statusCode: 200,
			};

			const result = serializeMockToHttpResponse(mockResponse) as {
				body: unknown;
				__bodyResolved?: boolean;
			};

			expect(result.body).toEqual({ message: 'hello' });
			expect(result.__bodyResolved).toBe(true);
		});

		it('should pass object bodies through as-is when no content-type is set', () => {
			// Matches axios's default behavior (responseType: 'json') — when no
			// Content-Type is declared, axios tries to JSON.parse the body, so
			// the mock hands over the already-parsed object with __bodyResolved.
			const mockResponse: EvalMockHttpResponse = {
				body: { message: 'hello' },
				headers: {},
				statusCode: 200,
			};

			const result = serializeMockToHttpResponse(mockResponse);

			expect(result.body).toEqual({ message: 'hello' });
			expect((result as { __bodyResolved?: boolean }).__bodyResolved).toBe(true);
		});

		it('should preserve headers and statusCode', () => {
			const mockResponse: EvalMockHttpResponse = {
				body: { ok: true },
				headers: { 'x-custom': 'value' },
				statusCode: 201,
			};

			const result = serializeMockToHttpResponse(mockResponse);

			expect(result.headers).toEqual({ 'x-custom': 'value' });
			expect(result.statusCode).toBe(201);
			expect(result.statusMessage).toBe('Created');
		});

		it('should carry the standard reason phrase of the status code', () => {
			const result = serializeMockToHttpResponse({
				body: { error: 'not found' },
				headers: {},
				statusCode: 404,
			});

			expect(result.statusMessage).toBe('Not Found');
		});

		it('should pass through a Buffer body without double-encoding', () => {
			const originalBuffer = Buffer.from('raw-binary-data');
			const mockResponse: EvalMockHttpResponse = {
				body: originalBuffer,
				headers: {},
				statusCode: 200,
			};

			const result = serializeMockToHttpResponse(mockResponse);

			expect(result.body).toBe(originalBuffer);
			expect((result.body as Buffer).toString()).toBe('raw-binary-data');
		});

		it('should pass a Buffer body through even when Content-Type is JSON', () => {
			// If the mock handler hands us a Buffer explicitly, trust it — don't
			// silently unwrap it to an object just because headers claim JSON.
			const originalBuffer = Buffer.from('{"already":"serialized"}');
			const mockResponse: EvalMockHttpResponse = {
				body: originalBuffer,
				headers: { 'content-type': 'application/json' },
				statusCode: 200,
			};

			const result = serializeMockToHttpResponse(mockResponse);

			expect(result.body).toBe(originalBuffer);
		});

		// -----------------------------------------------------------------------
		// Request-aware body shaping — matches axios responseType behavior
		// -----------------------------------------------------------------------
		describe('with request options (axios-parity mode)', () => {
			const jsonResponse: EvalMockHttpResponse = {
				body: { data: [1, 2, 3] },
				headers: { 'content-type': 'application/json' },
				statusCode: 200,
			};

			it('should return a Readable stream when requestOptions.encoding is "stream"', async () => {
				const result = serializeMockToHttpResponse(jsonResponse, {
					url: 'https://api.example.com/file',
					encoding: 'stream',
				});

				expect(result.body).toBeInstanceOf(Readable);
				// Consume the stream to verify it holds the serialized body bytes.
				const chunks: Buffer[] = [];
				for await (const chunk of result.body as Readable) {
					chunks.push(chunk as Buffer);
				}
				expect(Buffer.concat(chunks).toString()).toBe(JSON.stringify({ data: [1, 2, 3] }));
			});

			it('should return a Buffer when requestOptions.encoding is "arraybuffer"', () => {
				const result = serializeMockToHttpResponse(jsonResponse, {
					url: 'https://api.example.com/image',
					encoding: 'arraybuffer',
				});

				expect(Buffer.isBuffer(result.body)).toBe(true);
				expect((result.body as Buffer).toString()).toBe(JSON.stringify({ data: [1, 2, 3] }));
				// No __bodyResolved flag on the Buffer path — the node still needs to decode.
				expect((result as { __bodyResolved?: boolean }).__bodyResolved).toBeUndefined();
			});

			it('should return parsed body + __bodyResolved in the default (JSON) path', () => {
				const result = serializeMockToHttpResponse(jsonResponse, {
					url: 'https://api.example.com/posts',
				});

				expect(result.body).toEqual({ data: [1, 2, 3] });
				expect(Buffer.isBuffer(result.body)).toBe(false);
				expect((result as { __bodyResolved?: boolean }).__bodyResolved).toBe(true);
			});

			it('should pass text responses through as strings on the default path', () => {
				// The default path (undefined encoding) matches axios responseType:'json',
				// which keeps unparseable strings as strings — not Buffers.
				const textResponse: EvalMockHttpResponse = {
					body: 'hello world',
					headers: { 'content-type': 'text/plain' },
					statusCode: 200,
				};

				const result = serializeMockToHttpResponse(textResponse, {
					url: 'https://api.example.com/robots.txt',
				});

				expect(result.body).toBe('hello world');
				expect((result as { __bodyResolved?: boolean }).__bodyResolved).toBe(true);
			});

			it('should preserve a Buffer body on the stream path (wrap, not copy)', async () => {
				const bufferResponse: EvalMockHttpResponse = {
					body: Buffer.from('raw bytes'),
					headers: { 'content-type': 'application/octet-stream' },
					statusCode: 200,
				};

				const result = serializeMockToHttpResponse(bufferResponse, {
					url: 'https://api.example.com/file',
					encoding: 'stream',
				});

				expect(result.body).toBeInstanceOf(Readable);
				const chunks: Buffer[] = [];
				for await (const chunk of result.body as Readable) {
					chunks.push(chunk as Buffer);
				}
				expect(Buffer.concat(chunks).toString()).toBe('raw bytes');
			});

			it('should pass Buffer through unchanged on the arraybuffer path', () => {
				const original = Buffer.from('raw bytes');
				const bufferResponse: EvalMockHttpResponse = {
					body: original,
					headers: { 'content-type': 'application/octet-stream' },
					statusCode: 200,
				};

				const result = serializeMockToHttpResponse(bufferResponse, {
					url: 'https://api.example.com/file',
					encoding: 'arraybuffer',
				});

				expect(result.body).toBe(original);
			});

			it('should return a string body + __bodyResolved when encoding is "text"', () => {
				const textResponse: EvalMockHttpResponse = {
					body: 'hello world',
					headers: { 'content-type': 'text/plain' },
					statusCode: 200,
				};

				const result = serializeMockToHttpResponse(textResponse, {
					url: 'https://api.example.com/robots.txt',
					encoding: 'text',
				});

				expect(result.body).toBe('hello world');
				expect((result as { __bodyResolved?: boolean }).__bodyResolved).toBe(true);
			});
		});
	});

	// -----------------------------------------------------------------------
	// normalizeLegacyRequest
	// -----------------------------------------------------------------------
	describe('normalizeLegacyRequest', () => {
		it('maps the legacy `simple: false` opt-out to ignoreHttpStatusErrors', () => {
			const fromString = normalizeLegacyRequest('https://api.example.com/data', {
				method: 'GET',
				simple: false,
			});
			const fromObject = normalizeLegacyRequest({
				uri: 'https://api.example.com/data',
				method: 'GET',
				simple: false,
				resolveWithFullResponse: true,
			});

			expect(fromString.ignoreHttpStatusErrors).toBe(true);
			expect(fromObject.ignoreHttpStatusErrors).toBe(true);
		});

		it('leaves ignoreHttpStatusErrors unset when the legacy request did not opt out', () => {
			const defaulted = normalizeLegacyRequest({ uri: 'https://api.example.com', method: 'GET' });
			const explicit = normalizeLegacyRequest('https://api.example.com', { simple: true });

			expect('ignoreHttpStatusErrors' in defaulted).toBe(false);
			expect('ignoreHttpStatusErrors' in explicit).toBe(false);
		});

		it('should convert string URI + options object into IHttpRequestOptions', () => {
			const options: IRequestOptions = {
				method: 'POST',
				headers: { Authorization: 'Bearer token' },
				body: { key: 'value' },
				qs: { page: '1' },
				uri: 'ignored-when-string-first-arg',
			};

			const result = normalizeLegacyRequest('https://api.example.com/data', options);

			expect(result.url).toBe('https://api.example.com/data');
			expect(result.method).toBe('POST');
			expect(result.headers).toEqual({ Authorization: 'Bearer token' });
			expect(result.body).toEqual({ key: 'value' });
			expect(result.qs).toEqual({ page: '1' });
		});

		it('should use uri field when given an IRequestOptions object with uri', () => {
			const requestObj: IRequestOptions = {
				uri: 'https://api.example.com/from-uri',
				method: 'GET',
			};

			const result = normalizeLegacyRequest(requestObj);

			expect(result.url).toBe('https://api.example.com/from-uri');
			expect(result.method).toBe('GET');
		});

		it('should use url field when given an IRequestOptions object with url', () => {
			const requestObj: IRequestOptions = {
				url: 'https://api.example.com/from-url',
				method: 'DELETE',
			};

			const result = normalizeLegacyRequest(requestObj);

			expect(result.url).toBe('https://api.example.com/from-url');
			expect(result.method).toBe('DELETE');
		});

		it('should fall back to empty string when neither uri nor url is present', () => {
			const requestObj: IRequestOptions = {
				method: 'PATCH',
			};

			const result = normalizeLegacyRequest(requestObj);

			expect(result.url).toBe('');
		});

		it('should preserve method, headers, body, and qs from an IRequestOptions object', () => {
			const requestObj: IRequestOptions = {
				uri: 'https://api.example.com',
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: { update: true },
				qs: { version: '2' },
			};

			const result = normalizeLegacyRequest(requestObj);

			expect(result.method).toBe('PUT');
			expect(result.headers).toEqual({ 'Content-Type': 'application/json' });
			expect(result.body).toEqual({ update: true });
			expect(result.qs).toEqual({ version: '2' });
		});

		it('should fold the URL-encoded `form` slot into body (object form)', () => {
			const requestObj: IRequestOptions = {
				uri: 'https://api.example.com/token',
				method: 'POST',
				form: { grant_type: 'refresh_token', refresh_token: 'abc' },
			};

			const result = normalizeLegacyRequest(requestObj);

			expect(result.body).toEqual({ grant_type: 'refresh_token', refresh_token: 'abc' });
			expect(result.headers).toEqual({ 'content-type': 'application/x-www-form-urlencoded' });
		});

		it('keeps the headers of a `form` request and the content type it set', () => {
			const withHeaders = normalizeLegacyRequest('https://api.example.com/token', {
				method: 'POST',
				headers: { Accept: 'application/json' },
				form: { a: '1' },
			});
			const withContentType = normalizeLegacyRequest({
				uri: 'https://api.example.com/token',
				method: 'POST',
				headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' },
				form: { a: '1' },
			});

			expect(withHeaders.headers).toEqual({
				Accept: 'application/json',
				'content-type': 'application/x-www-form-urlencoded',
			});
			expect(withContentType.headers).toEqual({
				'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
			});
		});

		it('replaces a content type that is not the form type on a `form` request', () => {
			const result = normalizeLegacyRequest({
				uri: 'https://api.example.com/token',
				method: 'POST',
				headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
				form: { a: '1' },
			});

			expect(result.headers).toEqual({
				Accept: 'application/json',
				'content-type': 'application/x-www-form-urlencoded',
			});
		});

		it('adds no form content type when the request has a body or multipart data', () => {
			const withBody = normalizeLegacyRequest({
				uri: 'https://api.example.com',
				method: 'POST',
				body: { a: 1 },
				form: { b: 2 },
			});
			const multipart = normalizeLegacyRequest({
				uri: 'https://api.example.com',
				method: 'POST',
				formData: { file: 'binary-part' },
			});

			expect(withBody.headers).toBeUndefined();
			expect(multipart.headers).toBeUndefined();
		});

		it('adds the form content type whenever the `form` slot gives the body', () => {
			const result = normalizeLegacyRequest({
				uri: 'https://api.example.com',
				method: 'POST',
				body: null,
				form: { a: '1' },
			} as unknown as IRequestOptions);

			expect(result.body).toEqual({ a: '1' });
			expect(result.headers).toEqual({ 'content-type': 'application/x-www-form-urlencoded' });
		});

		it('should fold the multipart `formData` slot into body (string-uri form)', () => {
			const options: IRequestOptions = {
				method: 'POST',
				formData: { file: 'binary-part' },
			};

			const result = normalizeLegacyRequest('https://api.example.com/upload', options);

			expect(result.body).toEqual({ file: 'binary-part' });
		});

		it('should prefer body over formData and form when several slots are set', () => {
			const requestObj: IRequestOptions = {
				uri: 'https://api.example.com',
				method: 'POST',
				body: { fromBody: true },
				formData: { fromFormData: true },
				form: { fromForm: true },
			};

			const result = normalizeLegacyRequest(requestObj);

			expect(result.body).toEqual({ fromBody: true });
		});
	});

	// -----------------------------------------------------------------------
	// resolveEvalMockRequestUrl
	// -----------------------------------------------------------------------
	describe('resolveEvalMockRequestUrl', () => {
		it('should build a path-style S3 URL from service, path and query', () => {
			const result = resolveEvalMockRequestUrl(
				{
					method: 'GET',
					url: '',
					qs: {
						service: 's3',
						path: '/my-bucket/',
						query: { 'list-type': 2 },
						_region: 'eu-west-1',
					},
				},
				'aws',
			);

			expect(result.url).toBe('https://s3.eu-west-1.amazonaws.com/my-bucket/?list-type=2');
			expect(result.qs).toBeUndefined();
		});

		it('should take the region from the request when qs has none', () => {
			const result = resolveEvalMockRequestUrl(
				{
					method: 'POST',
					url: '',
					qs: { service: 'lambda', path: '/2015-03-31/functions/fn/invocations' },
					region: 'ap-southeast-2',
				} as IHttpRequestOptions,
				'awsAssumeRole',
			);

			expect(result.url).toBe(
				'https://lambda.ap-southeast-2.amazonaws.com/2015-03-31/functions/fn/invocations',
			);
		});

		it('should use the China domain for cn- regions', () => {
			const result = resolveEvalMockRequestUrl(
				{ method: 'GET', url: '', qs: { service: 'sqs', path: '/', _region: 'cn-north-1' } },
				'aws',
			);

			expect(result.url).toBe('https://sqs.cn-north-1.amazonaws.com.cn/');
		});

		it('should not mutate the original request', () => {
			const original: IHttpRequestOptions = {
				method: 'GET',
				url: '',
				qs: { service: 'my-bucket.s3', path: '', query: { location: '' } },
			};

			resolveEvalMockRequestUrl(original, 'aws');

			expect(original.url).toBe('');
			expect(original.qs).toEqual({ service: 'my-bucket.s3', path: '', query: { location: '' } });
		});

		it('should return a request that already has a URL unchanged', () => {
			const request: IHttpRequestOptions = {
				method: 'GET',
				url: 'https://custom.example.com/bucket',
				qs: { service: 's3' },
			};

			expect(resolveEvalMockRequestUrl(request, 'aws')).toBe(request);
		});

		it('should return the request unchanged when the service makes an invalid URL', () => {
			const request: IHttpRequestOptions = {
				method: 'GET',
				url: '',
				qs: { service: 'my bucket.s3', path: '/', _region: 'eu-west-1' },
			};

			expect(resolveEvalMockRequestUrl(request, 'aws')).toBe(request);
		});

		it('should return the request unchanged when the region makes an invalid URL', () => {
			const request: IHttpRequestOptions = {
				method: 'GET',
				url: '',
				qs: { service: 's3', path: '/my-bucket/', _region: 'EU (Ireland)' },
			};

			expect(resolveEvalMockRequestUrl(request, 'aws')).toBe(request);
		});
	});

	// -----------------------------------------------------------------------
	// callEvalMockHandler
	// -----------------------------------------------------------------------
	describe('callEvalMockHandler', () => {
		const node = mock<INode>();
		const requestOptions: IHttpRequestOptions = {
			url: 'https://api.example.com/test',
			method: 'GET',
		};

		const successResponse: EvalMockHttpResponse = {
			body: { data: 'mocked' },
			headers: { 'content-type': 'application/json' },
			statusCode: 200,
		};

		it('should return body when handler responds and returnFullResponse is false', async () => {
			const handler: EvalLlmMockHandler = vi.fn().mockResolvedValue(successResponse);

			const result = await callEvalMockHandler(handler, requestOptions, node);

			expect(result).toEqual({ data: 'mocked' });
		});

		const notFoundResponse: EvalMockHttpResponse = {
			body: { error: 'not found' },
			headers: { 'content-type': 'application/json' },
			statusCode: 404,
		};

		it('hands a 404 back as a full response when a legacy request set simple:false', async () => {
			const handler: EvalLlmMockHandler = vi.fn().mockResolvedValue(notFoundResponse);

			const result = await callEvalMockHandler(
				handler,
				normalizeLegacyRequest({
					uri: requestOptions.url,
					method: 'GET',
					simple: false,
					resolveWithFullResponse: true,
				}),
				node,
				true,
				'legacy',
			);

			expect(result).toMatchObject({
				statusCode: 404,
				statusMessage: 'Not Found',
				body: { error: 'not found' },
			});
		});

		it('hands a 404 body back when ignoreHttpStatusErrors is set without a full response', async () => {
			const handler: EvalLlmMockHandler = vi.fn().mockResolvedValue(notFoundResponse);

			const result = await callEvalMockHandler(
				handler,
				{ ...requestOptions, ignoreHttpStatusErrors: true },
				node,
			);

			expect(result).toEqual({ error: 'not found' });
		});

		it('honours the except list of an ignoreHttpStatusErrors config', async () => {
			const options: IHttpRequestOptions = {
				...requestOptions,
				ignoreHttpStatusErrors: { ignore: true, except: [404] },
			};
			const notFound: EvalLlmMockHandler = vi.fn().mockResolvedValue(notFoundResponse);
			const serverError: EvalLlmMockHandler = vi
				.fn()
				.mockResolvedValue({ ...notFoundResponse, statusCode: 500 });

			await expect(callEvalMockHandler(notFound, options, node)).rejects.toThrow(
				'Request failed with status code 404',
			);
			await expect(callEvalMockHandler(serverError, options, node, true)).resolves.toMatchObject({
				statusCode: 500,
			});
		});

		it('still throws for status >= 400 when ignoreHttpStatusErrors is false', async () => {
			const handler: EvalLlmMockHandler = vi.fn().mockResolvedValue(notFoundResponse);

			await expect(
				callEvalMockHandler(handler, { ...requestOptions, ignoreHttpStatusErrors: false }, node),
			).rejects.toThrow('Request failed with status code 404');
		});

		it('should return serialized response when returnFullResponse is true', async () => {
			const handler: EvalLlmMockHandler = vi.fn().mockResolvedValue(successResponse);

			const result = await callEvalMockHandler(handler, requestOptions, node, true);

			expect(result).toHaveProperty('body');
			expect(result).toHaveProperty('headers');
			expect(result).toHaveProperty('statusCode', 200);
			const typedResult = result as ReturnType<typeof serializeMockToHttpResponse>;
			// JSON Content-Type → body passes through parsed so HTTP Request nodes on
			// responseFormat: autodetect see parsed items rather than a raw Buffer.
			expect(typedResult.body).toEqual({ data: 'mocked' });
		});

		it('should return a Buffer body when the mock already handed over one', async () => {
			// If the mock producer decided the body is binary (mock-handler.ts
			// 'binary' type), we respect that and keep it as a Buffer even on
			// the default path — the node's autodetect handles raw bytes fine.
			const bufferResponse: EvalMockHttpResponse = {
				body: Buffer.from('raw bytes'),
				headers: { 'content-type': 'application/octet-stream' },
				statusCode: 200,
			};
			const handler: EvalLlmMockHandler = vi.fn().mockResolvedValue(bufferResponse);

			const result = await callEvalMockHandler(handler, requestOptions, node, true);

			const typedResult = result as ReturnType<typeof serializeMockToHttpResponse>;
			expect(Buffer.isBuffer(typedResult.body)).toBe(true);
			expect((typedResult.body as Buffer).toString()).toBe('raw bytes');
		});

		it('should return undefined when handler returns undefined', async () => {
			const handler: EvalLlmMockHandler = vi.fn().mockResolvedValue(undefined);

			const result = await callEvalMockHandler(handler, requestOptions, node);

			expect(result).toBeUndefined();
		});

		it('should throw axios-shaped error for status >= 400 with httpLibrary=axios', async () => {
			const errorResponse: EvalMockHttpResponse = {
				body: { error: 'Not Found' },
				headers: { 'content-type': 'application/json' },
				statusCode: 404,
			};
			const handler: EvalLlmMockHandler = vi.fn().mockResolvedValue(errorResponse);

			await expect(
				callEvalMockHandler(handler, requestOptions, node, false, 'axios'),
			).rejects.toThrow('Request failed with status code 404');
		});

		it('should throw legacy-shaped error for status >= 400 with httpLibrary=legacy', async () => {
			const errorResponse: EvalMockHttpResponse = {
				body: { error: 'Server Error' },
				headers: {},
				statusCode: 500,
			};
			const handler: EvalLlmMockHandler = vi.fn().mockResolvedValue(errorResponse);

			await expect(
				callEvalMockHandler(handler, requestOptions, node, false, 'legacy'),
			).rejects.toThrow('Request failed with status code 500');
		});

		it('should include isAxiosError=true on axios-shaped errors', async () => {
			const errorResponse: EvalMockHttpResponse = {
				body: { error: 'Bad Request' },
				headers: { 'x-error': 'true' },
				statusCode: 400,
			};
			const handler: EvalLlmMockHandler = vi.fn().mockResolvedValue(errorResponse);

			try {
				await callEvalMockHandler(handler, requestOptions, node, false, 'axios');
				expect.fail('Expected error to be thrown');
			} catch (error: unknown) {
				const err = error as Error & {
					isAxiosError: boolean;
					response: { status: number; data: unknown; headers: Record<string, string> };
				};
				expect(err.isAxiosError).toBe(true);
				expect(err.response.status).toBe(400);
				expect(err.response.data).toEqual({ error: 'Bad Request' });
				expect(err.response.headers).toEqual({ 'x-error': 'true' });
			}
		});

		it('should include statusCode and response.body on legacy-shaped errors', async () => {
			const errorResponse: EvalMockHttpResponse = {
				body: { error: 'Forbidden' },
				headers: { 'x-reason': 'denied' },
				statusCode: 403,
			};
			const handler: EvalLlmMockHandler = vi.fn().mockResolvedValue(errorResponse);

			try {
				await callEvalMockHandler(handler, requestOptions, node, false, 'legacy');
				expect.fail('Expected error to be thrown');
			} catch (error: unknown) {
				const err = error as Error & {
					statusCode: number;
					response: { statusCode: number; body: unknown; headers: Record<string, string> };
				};
				expect(err.statusCode).toBe(403);
				expect(err.response.statusCode).toBe(403);
				expect(err.response.body).toEqual({ error: 'Forbidden' });
				expect(err.response.headers).toEqual({ 'x-reason': 'denied' });
			}
		});

		it('should default to axios httpLibrary when not specified', async () => {
			const errorResponse: EvalMockHttpResponse = {
				body: { error: 'Unauthorized' },
				headers: {},
				statusCode: 401,
			};
			const handler: EvalLlmMockHandler = vi.fn().mockResolvedValue(errorResponse);

			try {
				await callEvalMockHandler(handler, requestOptions, node);
				expect.fail('Expected error to be thrown');
			} catch (error: unknown) {
				const err = error as Error & { isAxiosError: boolean };
				expect(err.isAxiosError).toBe(true);
			}
		});
	});
});
