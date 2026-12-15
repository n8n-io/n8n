import { Logger } from '@n8n/backend-common';
import { Container } from '@n8n/di';
import { createHash } from 'node:crypto';

import {
	hideCredentialCarriers,
	isSecretKey,
	redactEndpoint,
	redactNodeParameters,
	redactSecretBodyStrings,
	redactSecretKeys,
	redactSecretValuePatterns,
	truncateForLlm,
} from '../request-sanitizer';

// ---------------------------------------------------------------------------
// Mock logger to verify warning behavior
// ---------------------------------------------------------------------------
const mockWarn = vi.fn();

beforeEach(() => {
	mockWarn.mockClear();
	vi.spyOn(Container, 'get').mockImplementation((token) => {
		if (token === Logger) return { warn: mockWarn } as unknown as Logger;
		throw new Error(`Unexpected DI token: ${String(token)}`);
	});
});

// ---------------------------------------------------------------------------
// isSecretKey
// ---------------------------------------------------------------------------
describe('redactSecretValuePatterns', () => {
	it.each([
		['an OpenAI key', 'my key is sk-proj-abcdefghijklmnopqrstuvwx ok', /sk-proj/],
		['a Slack token', 'use xoxb-1234567890-abcdef please', /xoxb-/],
		[
			'an uppercase bearer value',
			'Authorization: Bearer abcdefghijklmnopqrstuv',
			/abcdefghijklmnop/,
		],
		[
			'a lowercase bearer value',
			'authorization: bearer abcdefghijklmnopqrstuv',
			/abcdefghijklmnop/,
		],
		['a prose api_key assignment', 'set api_key=supersecretvalue and retry', /supersecretvalue/],
		['a spaced API key phrase', 'my Notion API key: ntn9x8y7z6w5v4 thanks', /ntn9x8y7z6w5v4/],
		['a prose password assignment', 'password: hunter22222 works', /hunter22222/],
		['a JSON-in-string secret', 'config is {"client_secret": "abc123def456"}', /abc123def456/],
	])('scrubs %s', (_name, input, leaked) => {
		const result = redactSecretValuePatterns(input);
		expect(result).not.toMatch(leaked);
		expect(result).toContain('<redacted>');
	});

	it('leaves ordinary prose untouched', () => {
		const text = 'The secret to good soup is patience; keywords stay, and skis are fine.';
		expect(redactSecretValuePatterns(text)).toBe(text);
	});
});

describe('isSecretKey', () => {
	describe('should classify secret keys', () => {
		const secretKeys = [
			'apiKey',
			'api_key',
			'API_KEY',
			'secretAccessKey',
			'secret_access_key',
			'accessToken',
			'access_token',
			'password',
			'PASSWORD',
			'credentials',
			'authHeader',
			'authorization',
			'Authorization',
			'x-api-key',
			'X-API-Key',
			'bearer',
			'bearerToken',
			'cookie',
			'Cookie',
			'sessionId',
			'session_token',
			'connectionString',
			'privateKey',
			'proxy-authorization',
			'set-cookie',
		];

		it.each(secretKeys)('"%s" → secret', (key) => {
			expect(isSecretKey(key)).toBe(true);
		});
	});

	describe('should classify safe keys', () => {
		const safeKeys = [
			'keyword',
			'keywords',
			'primaryKey',
			'primary_key',
			'foreignKey',
			'sortKey',
			'partitionKey',
			'groupKey',
			'keyName',
			'keyType',
			'keyField',
			'keyColumn',
			'authentication',
			'author',
			'authorName',
		];

		it.each(safeKeys)('"%s" → safe', (key) => {
			expect(isSecretKey(key)).toBe(false);
		});
	});

	describe('should classify compound keys with secret suffixes as secret', () => {
		const compoundSecretKeys = [
			'authenticationToken',
			'authenticationKey',
			'authorSecret',
			'authorToken',
		];

		it.each(compoundSecretKeys)('"%s" → secret', (key) => {
			expect(isSecretKey(key)).toBe(true);
		});
	});

	describe('should classify non-secret keys', () => {
		const normalKeys = [
			'name',
			'email',
			'url',
			'host',
			'region',
			'data',
			'body',
			'message',
			'query',
			'title',
			'description',
			'id',
			'channelId',
			'status',
		];

		it.each(normalKeys)('"%s" → not secret', (key) => {
			expect(isSecretKey(key)).toBe(false);
		});
	});
});

// ---------------------------------------------------------------------------
// redactSecretKeys
// ---------------------------------------------------------------------------
describe('redactSecretKeys', () => {
	it('should keep __proto__ keys as own properties and redact inside them', () => {
		const input: unknown = JSON.parse('{"__proto__":{"apiKey":"sk-123","name":"test"}}');

		for (const result of [redactSecretKeys(input), redactNodeParameters(input)]) {
			expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
			expect(JSON.stringify(result)).toBe('{"__proto__":{"apiKey":"<redacted>","name":"test"}}');
		}
	});

	it('should redact top-level secret keys', () => {
		const input = { apiKey: 'sk-123', name: 'test', token: 'abc' };
		expect(redactSecretKeys(input)).toEqual({
			apiKey: '<redacted>',
			name: 'test',
			token: '<redacted>',
		});
	});

	it('should redact entire value when key is secret, even if value is an object', () => {
		const input = {
			config: {
				auth: { password: 'hunter2', username: 'admin' },
				host: 'localhost',
			},
		};
		expect(redactSecretKeys(input)).toEqual({
			config: {
				auth: '<redacted>',
				host: 'localhost',
			},
		});
	});

	it('should still recurse into objects with non-secret keys', () => {
		const input = {
			config: {
				inner: { password: 'hunter2', username: 'admin' },
				host: 'localhost',
			},
		};
		expect(redactSecretKeys(input)).toEqual({
			config: {
				inner: { password: '<redacted>', username: 'admin' },
				host: 'localhost',
			},
		});
	});

	it('should handle arrays with objects containing secrets', () => {
		const input = [
			{ name: 'cred1', apiKey: 'key1' },
			{ name: 'cred2', apiKey: 'key2' },
		];
		expect(redactSecretKeys(input)).toEqual([
			{ name: 'cred1', apiKey: '<redacted>' },
			{ name: 'cred2', apiKey: '<redacted>' },
		]);
	});

	it('should handle mixed nested arrays and objects', () => {
		const input = {
			items: [
				{ data: { secret: 'hidden', value: 42 } },
				{ headers: { Authorization: 'Bearer xyz', 'Content-Type': 'application/json' } },
			],
		};
		expect(redactSecretKeys(input)).toEqual({
			items: [
				{ data: { secret: '<redacted>', value: 42 } },
				{ headers: { Authorization: '<redacted>', 'Content-Type': 'application/json' } },
			],
		});
	});

	it('should preserve safe key patterns that contain secret substrings', () => {
		const input = { primaryKey: 'id', keyword: 'search', author: 'Jane' };
		expect(redactSecretKeys(input)).toEqual({
			primaryKey: 'id',
			keyword: 'search',
			author: 'Jane',
		});
	});

	it('should return primitives unchanged', () => {
		expect(redactSecretKeys('hello')).toBe('hello');
		expect(redactSecretKeys(42)).toBe(42);
		expect(redactSecretKeys(true)).toBe(true);
		expect(redactSecretKeys(null)).toBeNull();
		expect(redactSecretKeys(undefined)).toBeUndefined();
	});

	it('should return empty object unchanged', () => {
		expect(redactSecretKeys({})).toEqual({});
	});

	it('should return empty array unchanged', () => {
		expect(redactSecretKeys([])).toEqual([]);
	});

	it('should handle deeply nested structures', () => {
		const input = {
			level1: {
				level2: {
					level3: {
						safeField: 'visible',
						secretToken: 'hidden-deep',
					},
				},
			},
		};
		expect(redactSecretKeys(input)).toEqual({
			level1: {
				level2: {
					level3: {
						safeField: 'visible',
						secretToken: '<redacted>',
					},
				},
			},
		});
	});

	it('should redact header-style keys', () => {
		const input = {
			'x-api-key': 'secret-value',
			'content-type': 'application/json',
			'proxy-authorization': 'Basic abc',
			'set-cookie': 'session=xyz',
		};
		expect(redactSecretKeys(input)).toEqual({
			'x-api-key': '<redacted>',
			'content-type': 'application/json',
			'proxy-authorization': '<redacted>',
			'set-cookie': '<redacted>',
		});
	});

	it('should handle a realistic API request body', () => {
		const input = {
			grant_type: 'client_credentials',
			client_id: 'app-123',
			client_secret: 'super-secret-value',
			scope: 'read write',
			redirect_uri: 'https://example.com/callback',
		};
		expect(redactSecretKeys(input)).toEqual({
			grant_type: 'client_credentials',
			client_id: 'app-123',
			client_secret: '<redacted>',
			scope: 'read write',
			redirect_uri: 'https://example.com/callback',
		});
	});

	it('should handle query string params with secrets', () => {
		const input = {
			api_key: 'my-key',
			page: '1',
			limit: '10',
			access_token: 'tok_abc',
		};
		expect(redactSecretKeys(input)).toEqual({
			api_key: '<redacted>',
			page: '1',
			limit: '10',
			access_token: '<redacted>',
		});
	});

	it('should handle a GraphQL body preserving the query but redacting auth', () => {
		const input = {
			query: 'mutation { createUser(name: "Test") { id } }',
			variables: { name: 'Test', authToken: 'secret-tok' },
		};
		expect(redactSecretKeys(input)).toEqual({
			query: 'mutation { createUser(name: "Test") { id } }',
			variables: { name: 'Test', authToken: '<redacted>' },
		});
	});

	it('should not mutate the original input', () => {
		const input = { apiKey: 'original', name: 'test' };
		const original = { ...input };
		redactSecretKeys(input);
		expect(input).toEqual(original);
	});
});

// ---------------------------------------------------------------------------
// truncateForLlm
// ---------------------------------------------------------------------------
describe('truncateForLlm', () => {
	it('should return short strings unchanged', () => {
		const short = '{"data": "hello"}';
		expect(truncateForLlm(short)).toBe(short);
	});

	it('should not log a warning for short strings', () => {
		truncateForLlm('short');
		expect(mockWarn).not.toHaveBeenCalled();
	});

	it('should truncate strings exceeding the default limit', () => {
		const long = 'x'.repeat(5000);
		const result = truncateForLlm(long);
		expect(result).toHaveLength(4096 + '... [truncated]'.length);
		expect(result.endsWith('... [truncated]')).toBe(true);
	});

	it('should log a warning when truncating', () => {
		const long = 'x'.repeat(5000);
		truncateForLlm(long);
		expect(mockWarn).toHaveBeenCalledWith(
			expect.stringContaining('Request body truncated from 5000 to 4096'),
		);
	});

	it('should respect custom maxLength', () => {
		const input = 'x'.repeat(200);
		const result = truncateForLlm(input, 100);
		expect(result).toBe('x'.repeat(100) + '... [truncated]');
	});

	it('should not truncate a string exactly at the limit', () => {
		const exact = 'x'.repeat(4096);
		expect(truncateForLlm(exact)).toBe(exact);
		expect(mockWarn).not.toHaveBeenCalled();
	});

	it('should truncate a string one char over the limit', () => {
		const overByOne = 'x'.repeat(4097);
		const result = truncateForLlm(overByOne);
		expect(result.endsWith('... [truncated]')).toBe(true);
		expect(mockWarn).toHaveBeenCalled();
	});
});

describe('redactNodeParameters', () => {
	it('hides the value of a name and value pair with a secret name, and keeps the other pairs', () => {
		const result = redactNodeParameters({
			headerParameters: {
				parameters: [
					{ name: 'X-Api-Key', value: 'secret-1' },
					{ name: 'Accept', value: 'application/json' },
				],
			},
			authToken: 'secret-2',
			url: 'https://a.test/x',
		});

		expect(JSON.stringify(result)).not.toContain('secret-');
		expect(JSON.stringify(result)).toContain('application/json');
		expect(JSON.stringify(result)).toContain('https://a.test/x');
	});
});

describe('redactEndpoint', () => {
	const BOT = 'bot123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
	const HIDDEN = '<redacted:[0-9a-f]{6}>';

	it('hides a bot token and a long opaque segment of the path', () => {
		expect(redactEndpoint(`/${BOT}/sendMessage`)).toMatch(new RegExp(`^/${HIDDEN}/sendMessage$`));
		expect(redactEndpoint('/v1/keys/k9Xq2LmPz7Rt4VbN8YcW1HdS5Fg/use')).toMatch(
			new RegExp(`^/v1/keys/${HIDDEN}/use$`),
		);
		expect(redactEndpoint(`https://api.x.test/${BOT}/getMe`)).toMatch(
			new RegExp(`^https://api.x.test/${HIDDEN}/getMe$`),
		);
	});

	it('keeps two different hidden ids apart, and the same id the same', () => {
		const one = redactEndpoint('/v1/items/k9Xq2LmPz7Rt4VbN8YcW1HdS5Fg');
		const two = redactEndpoint('/v1/items/Zr3Tt8WqLm2Xc9VbN4YdH7Js1Pk');

		expect(one).not.toBe(two);
		expect(redactEndpoint('/v1/items/k9Xq2LmPz7Rt4VbN8YcW1HdS5Fg')).toBe(one);
	});

	it('keeps a normal path, a UUID, a hex id, a plain word and a kebab-case slug', () => {
		const path = '/v1/tasks/3f2b6c1e-8a4d-4f0b-9c7e-1d2a3b4c5d6e/comments/507f1f77bcf86cd799439011';
		expect(redactEndpoint(path)).toBe(path);
		expect(redactEndpoint('/v1/organizationmembershipsettings')).toBe(
			'/v1/organizationmembershipsettings',
		);
		expect(redactEndpoint('/posts/weekly-report-for-the-team-2024')).toBe(
			'/posts/weekly-report-for-the-team-2024',
		);
	});

	it('hides a secret parameter of the query as well', () => {
		expect(redactEndpoint('/v1/tasks?api_key=abc&page=2')).toBe(
			'/v1/tasks?api_key=<redacted>&page=2',
		);
	});

	it('hides the user and password of a URL', () => {
		const out = redactEndpoint('https://jo:hunter22@api.x.test/v1/tasks');

		expect(out).toBe('https://<redacted>@api.x.test/v1/tasks');
		expect(redactEndpoint('=https://jo:hunter22@api.x.test/v1')).not.toContain('hunter22');
	});
});

describe('redactNodeParameters with strings', () => {
	it('hides a secret in a URL parameter', () => {
		const out = JSON.stringify(
			redactNodeParameters({
				url: 'https://a.test/bot123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw/x?token=t1',
			}),
		);

		expect(out).not.toContain('AAHdqTcv');
		expect(out).not.toContain('t1');
		expect(out).toContain('a.test');
	});

	it('hides a secret in a URL that sits inside a plain text', () => {
		const out = JSON.stringify(
			redactNodeParameters({
				text: 'see https://a.test/bot123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw/sendMessage?token=t1 now',
			}),
		);

		expect(out).not.toContain('AAHdqTcv');
		expect(out).not.toContain('t1');
		expect(out).toContain('see https://a.test/');
	});

	it('hides a secret inside a JSON text, and keeps a JSON text with no secret as it is', () => {
		const headers = '{"Authorization":"Basic abc123","Accept":"application/json"}';
		const plain = '{ "title": "Buy milk" }';

		expect(redactNodeParameters({ jsonHeaders: headers })).toEqual({
			jsonHeaders: expect.not.stringContaining('abc123'),
		});
		expect(JSON.stringify(redactNodeParameters({ jsonHeaders: headers }))).toContain(
			'application/json',
		);
		expect(redactNodeParameters({ jsonBody: plain })).toEqual({ jsonBody: plain });
	});
});

describe('redactNodeParameters with expressions', () => {
	it('hides a secret in a JSON text that starts with `=`', () => {
		const out = JSON.stringify(redactNodeParameters({ jsonHeaders: '={"X-Token":"SECRET"}' }));

		expect(out).not.toContain('SECRET');
		expect(out).toContain('X-Token');
	});

	it('hides a secret query parameter of a URL inside an expression', () => {
		const out = JSON.stringify(
			redactNodeParameters({ url: '={{ "https://a.test/v1?token=SECRET&page=2" }}' }),
		);

		expect(out).not.toContain('SECRET');
		expect(out).toContain('a.test/v1');
		expect(out).toContain('page=2');
	});

	it('keeps an expression that has no secret as it is', () => {
		const text = '={{ $json.name }}';

		expect(redactNodeParameters({ name: text })).toEqual({ name: text });
	});
});

describe('redactSecretBodyStrings', () => {
	it('hides a secret in a JSON text body', () => {
		const out = redactSecretBodyStrings('{"api_key":"SECRET","title":"Buy milk"}');

		expect(JSON.stringify(out)).not.toContain('SECRET');
		expect(out).toEqual({ api_key: '<redacted>', title: 'Buy milk' });
	});

	it('hides a secret in a form-encoded text body', () => {
		const out = redactSecretBodyStrings('grant=x&token=SECRET');

		expect(out).not.toContain('SECRET');
		expect(out).toContain('grant=x');
	});

	it('keeps text that is neither JSON nor a form, and keeps an object body unchanged', () => {
		expect(redactSecretBodyStrings('Buy milk, please')).toBe('Buy milk, please');
		expect(redactSecretBodyStrings({ title: 'Buy milk' })).toEqual({ title: 'Buy milk' });
	});
});

describe('hideCredentialCarriers', () => {
	const hidden = (text: string) => expect(text).toMatch(/<redacted:[0-9a-f]{6}>/);

	it('hides every query value, and keeps the names, the path and the other values apart', () => {
		const one = hideCredentialCarriers({ url: 'https://a.test/w?q=Berlin&appid=SECRET' }, 'query');
		const two = hideCredentialCarriers({ url: 'https://a.test/w?q=Paris&appid=SECRET' }, 'query');

		expect(one.url).not.toContain('SECRET');
		expect(one.url).toContain('https://a.test/w?q=');
		expect(one.url).toContain('&appid=');
		hidden(one.url);
		expect(one.url).not.toBe(two.url);
	});

	it('leaves a body alone for query auth, and hides every body value for custom auth', () => {
		const request = { url: 'https://a.test/x', body: { user: 'jo', pass: 'SECRET' } };

		expect(hideCredentialCarriers(request, 'query').body).toEqual(request.body);
		const custom = hideCredentialCarriers(request, 'custom');
		expect(JSON.stringify(custom.body)).not.toContain('SECRET');
		expect(JSON.stringify(custom.body)).not.toContain('jo');
		expect(custom.body).toEqual({ user: expect.any(String), pass: expect.any(String) });
	});

	it('hides a text body of custom auth, as JSON, as a form or as plain text', () => {
		const texts = ['{"pass":"SECRET"}', 'user=jo&pass=SECRET', 'SECRET'];

		for (const body of texts) {
			const out = hideCredentialCarriers({ url: 'https://a.test/x', body }, 'custom').body;
			expect(JSON.stringify(out)).not.toContain('SECRET');
		}
	});
});

describe('the mark of a hidden value', () => {
	const mark = (value: string) =>
		/<redacted:([0-9a-f]{6})>/.exec(
			hideCredentialCarriers({ url: `https://a.test/w?k=${value}` }, 'query').url,
		)?.[1];

	it('is the same for the same value and different for another value', () => {
		expect(mark('SECRET')).toBe(mark('SECRET'));
		expect(mark('SECRET')).not.toBe(mark('OTHER'));
	});

	it('is not a plain hash, so nobody can test a guess of a short value against it', () => {
		const plain = createHash('sha256').update(JSON.stringify('1234')).digest('hex').slice(0, 6);

		expect(mark('1234')).not.toBe(plain);
	});

	it('hides a binary body as bytes, and does not read it as text', () => {
		const body = Buffer.alloc(5 * 1024 * 1024, 7);
		const stringify = vi.spyOn(JSON, 'stringify');

		const out = hideCredentialCarriers({ url: 'https://a.test/x', body }, 'custom').body;

		expect(out).toMatch(/^<redacted:[0-9a-f]{6}>$/);
		expect(stringify).not.toHaveBeenCalledWith(body);
		stringify.mockRestore();
	});
});
