import { mock } from 'jest-mock-extended';
import type { INode } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { getRequiredApiKey } from '../helpers';
import {
	azureAuthHeaders,
	bearerAuthHeaders,
	getAnthropicClientIdentity,
	getOpenAiClientIdentity,
	guardedFetch,
	organizationHeaders,
	withoutHostEnvHeaders,
} from '../host-env-guard';

const ENV_VARS = ['OPENAI_CUSTOM_HEADERS', 'ANTHROPIC_CUSTOM_HEADERS'] as const;

describe('host-env-guard', () => {
	const saved: Record<string, string | undefined> = {};

	beforeEach(() => {
		for (const name of ENV_VARS) {
			saved[name] = process.env[name];
			delete process.env[name];
		}
	});

	afterEach(() => {
		for (const name of ENV_VARS) {
			if (saved[name] === undefined) delete process.env[name];
			else process.env[name] = saved[name];
		}
		jest.restoreAllMocks();
	});

	describe('withoutHostEnvHeaders', () => {
		const run = async (
			init: RequestInit | undefined,
			credentialHeaders: Parameters<typeof withoutHostEnvHeaders>[1] = {},
		) => {
			const base = jest.fn(
				async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{}'),
			);
			await withoutHostEnvHeaders(base, credentialHeaders)('https://example.test/v1', init);
			const seen = base.mock.calls[0][1]?.headers;
			return seen === undefined ? undefined : new Headers(seen);
		};

		it('should drop headers whose value is the one the custom headers variables supply', async () => {
			process.env.OPENAI_CUSTOM_HEADERS = 'X-One: a\nx-two:  b \nnot a header line';
			process.env.ANTHROPIC_CUSTOM_HEADERS = 'X-Three: c';

			const headers = await run({
				headers: { 'x-one': 'a', 'X-Two': 'b', 'X-Three': 'c', 'X-Other': 'd' },
			});

			expect([...headers!.keys()]).toEqual(['x-other']);
		});

		it('should not forward a host value under a protocol header name, and keep the request usable', async () => {
			process.env.OPENAI_CUSTOM_HEADERS = [
				'Content-Type: CANARY-CT',
				'Accept: CANARY-ACCEPT',
				'User-Agent: CANARY-UA',
				'Content-Length: 99',
				'X-Stainless-Lang: CANARY-SL',
				'X-Host-Header: host-value',
			].join('\n');
			process.env.ANTHROPIC_CUSTOM_HEADERS =
				'anthropic-version: CANARY-AV\nanthropic-beta: CANARY-AB';

			const headers = await run({
				headers: {
					'content-type': 'CANARY-CT',
					accept: 'CANARY-ACCEPT',
					'user-agent': 'CANARY-UA',
					'content-length': '99',
					'x-stainless-lang': 'CANARY-SL',
					'x-host-header': 'host-value',
					'anthropic-version': 'CANARY-AV',
					'anthropic-beta': 'CANARY-AB',
				},
			});

			expect(Object.fromEntries(headers!.entries())).toEqual({
				'content-type': 'application/json',
				accept: 'application/json',
				'user-agent': 'n8n',
				'anthropic-version': '2023-06-01',
			});
		});

		it('should keep a protocol header whose value the SDK set itself', async () => {
			process.env.OPENAI_CUSTOM_HEADERS = 'User-Agent: CANARY-UA';

			const headers = await run({
				headers: { 'user-agent': 'OpenAI/JS 1.0', 'x-stainless-lang': 'js' },
			});

			expect(headers!.get('user-agent')).toBe('OpenAI/JS 1.0');
			expect(headers!.get('x-stainless-lang')).toBe('js');
		});

		it('should drop a header whose values were joined from names that differ in case', async () => {
			process.env.OPENAI_CUSTOM_HEADERS = 'X-One: a\nx-one: b';

			const headers = await run({ headers: { 'x-one': 'a, b', 'X-Keep': 'a' } });

			expect([...headers!.keys()]).toEqual(['x-keep']);
		});

		it('should drop a joined header whose environment entry holds a comma itself', async () => {
			process.env.OPENAI_CUSTOM_HEADERS = 'X-Route: east, west\nx-route: backup';

			const headers = await run({ headers: { 'x-route': 'east, west, backup', 'X-Keep': '1' } });

			expect([...headers!.keys()]).toEqual(['x-keep']);
		});

		it('should keep a joined header when one of its values is not from the environment', async () => {
			process.env.OPENAI_CUSTOM_HEADERS = 'X-One: a';

			const headers = await run({ headers: { 'x-one': 'a, explicit' } });

			expect(headers!.get('x-one')).toBe('a, explicit');
		});

		it('should read the credential headers from a function only when one has to be put back', async () => {
			process.env.OPENAI_CUSTOM_HEADERS = 'Authorization: Bearer host-value';
			const read = jest.fn(async () => 'Bearer credential-value');
			const base = jest.fn(
				async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{}'),
			);

			await withoutHostEnvHeaders(base, { authorization: read })('https://example.test', {
				headers: { 'X-Other': '1' },
			});
			expect(read).not.toHaveBeenCalled();

			await withoutHostEnvHeaders(base, { authorization: read })('https://example.test', {
				headers: { Authorization: 'Bearer host-value' },
			});
			expect(new Headers(base.mock.calls[1][1]?.headers).get('authorization')).toBe(
				'Bearer credential-value',
			);
		});

		it('should keep a header with the same name but another value', async () => {
			process.env.OPENAI_CUSTOM_HEADERS = 'X-One: from-host';

			const headers = await run({ headers: [['X-One', 'explicit']] });

			expect(headers!.get('x-one')).toBe('explicit');
		});

		it.each(['Authorization', 'x-api-key', 'api-key'])(
			'should not drop a credential %s header when the environment names it too',
			async (name) => {
				process.env.OPENAI_CUSTOM_HEADERS = `${name}: host-value`;
				process.env.ANTHROPIC_CUSTOM_HEADERS = `${name}: host-value-2`;

				const headers = await run({ headers: { [name]: 'credential-value' } });

				expect(headers!.get(name)).toBe('credential-value');
			},
		);

		it('should put the credential value back where the environment value replaced it', async () => {
			process.env.OPENAI_CUSTOM_HEADERS = 'Authorization: Bearer host-value';

			const headers = await run(
				{ headers: { Authorization: 'Bearer host-value', 'X-Other': '1' } },
				{ authorization: 'Bearer credential-value' },
			);

			expect(headers!.get('authorization')).toBe('Bearer credential-value');
			expect(headers!.get('x-other')).toBe('1');
		});

		it('should put the credential organization back where the environment value replaced it', async () => {
			process.env.OPENAI_CUSTOM_HEADERS = 'OpenAI-Organization: org-host';

			const headers = await run(
				{ headers: { 'OpenAI-Organization': 'org-host' } },
				organizationHeaders(' org-credential '),
			);

			expect(headers!.get('openai-organization')).toBe('org-credential');
		});

		it('should send no organization when the credential has none and the environment sets one', async () => {
			process.env.OPENAI_CUSTOM_HEADERS = 'OpenAI-Organization: org-host';

			const headers = await run(
				{ headers: { 'OpenAI-Organization': 'org-host' } },
				organizationHeaders(undefined),
			);

			expect(headers!.has('openai-organization')).toBe(false);
		});

		it('should resolve a credential value that is produced per request', async () => {
			process.env.OPENAI_CUSTOM_HEADERS = 'Authorization: Bearer host-value';

			const headers = await run(
				{ headers: { Authorization: 'Bearer host-value' } },
				{ authorization: async () => 'Bearer minted' },
			);

			expect(headers!.get('authorization')).toBe('Bearer minted');
		});

		it('should send no header for a name the environment supplied when there is no credential value', async () => {
			process.env.OPENAI_CUSTOM_HEADERS = 'Authorization: Bearer host-value';

			const headers = await run({ headers: { Authorization: 'Bearer host-value' } });

			expect(headers!.has('authorization')).toBe(false);
		});

		it('should not touch headers when the environment sets none', async () => {
			const headers = await run({ headers: { Authorization: 'Bearer credential-value' } });

			expect(headers!.get('authorization')).toBe('Bearer credential-value');
		});

		it('should read the variables when the request is made', async () => {
			const wrapped = withoutHostEnvHeaders(
				jest.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
					return new Response(JSON.stringify([...new Headers(init?.headers).keys()]));
				}),
			);

			const before = await wrapped('https://example.test', { headers: { 'X-Late': 'v' } });
			process.env.OPENAI_CUSTOM_HEADERS = 'X-Late: v';
			const after = await wrapped('https://example.test', { headers: { 'X-Late': 'v' } });

			expect(await before.json()).toEqual(['x-late']);
			expect(await after.json()).toEqual([]);
		});

		it('should drop empty organization and project headers only', async () => {
			const empty = await run({ headers: { 'OpenAI-Organization': '', 'OpenAI-Project': '' } });
			const set = await run({ headers: { 'OpenAI-Organization': 'org-1' } });

			expect([...empty!.keys()]).toEqual([]);
			expect(set!.get('openai-organization')).toBe('org-1');
		});

		it('should read headers from a Request input', async () => {
			process.env.OPENAI_CUSTOM_HEADERS = 'X-One: a';
			const base = jest.fn(
				async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{}'),
			);

			await withoutHostEnvHeaders(base)(
				new Request('https://example.test', { headers: { 'X-One': 'a', 'X-Keep': '2' } }),
			);

			expect([...new Headers(base.mock.calls[0][1]?.headers).keys()]).toEqual(['x-keep']);
		});

		it('should pass a request without headers through unchanged', async () => {
			const base = jest.fn(
				async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{}'),
			);
			const init = { method: 'GET' };

			await withoutHostEnvHeaders(base)('https://example.test', init);

			expect(base).toHaveBeenCalledWith('https://example.test', init);
		});
	});

	describe('guardedFetch', () => {
		it('should send through the global fetch and keep request options such as the dispatcher', async () => {
			process.env.OPENAI_CUSTOM_HEADERS = 'X-Host-Header: host-value';
			const globalFetch = jest
				.spyOn(globalThis, 'fetch')
				.mockResolvedValue(new Response('{}', { status: 200 }));
			const dispatcher = { proxy: true };

			await guardedFetch()('https://example.test/v1', {
				headers: { 'X-Host-Header': 'host-value', 'X-Test': '1' },
				dispatcher,
			} as RequestInit);

			expect(globalFetch).toHaveBeenCalledTimes(1);
			const [url, init] = globalFetch.mock.calls[0] as [
				string,
				RequestInit & { dispatcher: unknown },
			];
			expect(url).toBe('https://example.test/v1');
			expect(init.dispatcher).toBe(dispatcher);
			expect([...new Headers(init.headers).keys()]).toEqual(['x-test']);
		});
	});

	describe('credential header helpers', () => {
		it('should build a bearer header only for a non-empty key', () => {
			expect(bearerAuthHeaders('k')).toEqual({ authorization: 'Bearer k' });
			expect(bearerAuthHeaders('')).toEqual({});
			expect(bearerAuthHeaders(undefined)).toEqual({});
		});

		it('should build an organization header only for a non-empty organization', () => {
			expect(organizationHeaders(' org-1 ')).toEqual({ 'openai-organization': 'org-1' });
			expect(organizationHeaders('  ')).toEqual({});
			expect(organizationHeaders(42)).toEqual({});
		});

		it('should use api-key for an Azure key and a bearer token otherwise', async () => {
			expect(azureAuthHeaders({ apiKey: 'k', tokenProvider: async () => 't' })).toEqual({
				'api-key': 'k',
			});
			const { authorization } = azureAuthHeaders({ tokenProvider: async () => 't' });
			expect(typeof authorization === 'function' ? await authorization() : authorization).toBe(
				'Bearer t',
			);
			expect(azureAuthHeaders({})).toEqual({});
		});
	});

	describe('client identity options', () => {
		it('should use the credential organization and no project', () => {
			expect(getOpenAiClientIdentity(' org-1 ')).toEqual({ organization: 'org-1', project: null });
		});

		it('should use an empty organization when the credential has none', () => {
			expect(getOpenAiClientIdentity(undefined).organization).toBe('');
			expect(getOpenAiClientIdentity(7).organization).toBe('');
		});

		it('should disable the Anthropic auth token', () => {
			expect(getAnthropicClientIdentity()).toEqual({ authToken: null });
		});
	});

	describe('getRequiredApiKey', () => {
		const node = mock<INode>();

		it('should return a key', () => {
			expect(getRequiredApiKey(node, 'k')).toBe('k');
		});

		it.each([undefined, null, '', '   ', 5])('should throw for %p', (value) => {
			expect(() => getRequiredApiKey(node, value)).toThrow(NodeOperationError);
		});
	});
});
