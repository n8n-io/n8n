import { withoutHostEnvHeaders } from 'src/utils/host-env-guard';

describe('withoutHostEnvHeaders', () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	const run = async (
		init: RequestInit,
		credentialHeaders: Record<string, string | undefined> = {},
	) => {
		const base = vi.fn(
			async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{}'),
		);
		await withoutHostEnvHeaders(base, credentialHeaders)('https://example.test/v1', init);
		return new Headers(base.mock.calls[0][1]?.headers);
	};

	it('should drop a header whose value the environment supplied and keep the others', async () => {
		vi.stubEnv('OPENAI_CUSTOM_HEADERS', 'X-One: a');

		const headers = await run({ headers: { 'X-One': 'a', 'X-Other': 'b' } });

		expect([...headers.keys()]).toEqual(['x-other']);
	});

	it('should put the credential value back where the environment value replaced it', async () => {
		vi.stubEnv('OPENAI_CUSTOM_HEADERS', 'Authorization: Bearer host');

		const headers = await run(
			{ headers: { Authorization: 'Bearer host' } },
			{ authorization: 'Bearer credential' },
		);

		expect(headers.get('authorization')).toBe('Bearer credential');
	});

	it('should drop a value joined from names that differ in case', async () => {
		vi.stubEnv('OPENAI_CUSTOM_HEADERS', 'X-One: a\nx-one: b');

		const headers = await run({ headers: { 'x-one': 'a, b' } });

		expect(headers.has('x-one')).toBe(false);
	});

	it('should drop a joined value whose entry holds a comma itself', async () => {
		vi.stubEnv('OPENAI_CUSTOM_HEADERS', 'X-Route: east, west\nx-route: backup');

		const headers = await run({ headers: { 'x-route': 'east, west, backup' } });

		expect(headers.has('x-route')).toBe(false);
	});

	it('should keep a joined value that holds a value of its own', async () => {
		vi.stubEnv('OPENAI_CUSTOM_HEADERS', 'X-One: a');

		const headers = await run({ headers: { 'x-one': 'a, explicit' } });

		expect(headers.get('x-one')).toBe('a, explicit');
	});

	it('should not forward a host value under a protocol header name, and keep the request usable', async () => {
		vi.stubEnv(
			'OPENAI_CUSTOM_HEADERS',
			'User-Agent: CANARY-UA\nAccept: CANARY-ACCEPT\nContent-Type: CANARY-CT\nX-Stainless-Lang: CANARY-SL\nContent-Length: 99',
		);
		vi.stubEnv(
			'ANTHROPIC_CUSTOM_HEADERS',
			'anthropic-version: CANARY-AV\nanthropic-beta: CANARY-AB',
		);

		const headers = await run({
			headers: {
				'user-agent': 'CANARY-UA',
				accept: 'CANARY-ACCEPT',
				'content-type': 'CANARY-CT',
				'x-stainless-lang': 'CANARY-SL',
				'content-length': '99',
				'anthropic-version': 'CANARY-AV',
				'anthropic-beta': 'CANARY-AB',
			},
		});

		expect(Object.fromEntries(headers.entries())).toEqual({
			'user-agent': 'n8n',
			accept: 'application/json',
			'content-type': 'application/json',
			'anthropic-version': '2023-06-01',
		});
	});

	it('should keep a protocol header whose value the SDK set itself', async () => {
		vi.stubEnv('OPENAI_CUSTOM_HEADERS', 'User-Agent: CANARY-UA');

		const headers = await run({
			headers: { 'user-agent': 'OpenAI/JS 1.0', 'x-stainless-lang': 'js' },
		});

		expect(headers.get('user-agent')).toBe('OpenAI/JS 1.0');
		expect(headers.get('x-stainless-lang')).toBe('js');
	});
});
