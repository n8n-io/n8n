import type { Mock } from 'vitest';

type WiredFetch = typeof fetch;
type ClientOptions = {
	fetch?: WiredFetch;
	configuration?: { fetch?: WiredFetch };
	clientOptions?: { fetch?: WiredFetch };
};

/**
 * Checks that the `fetch` a client constructor received is the guarded, bounded one: it hands the
 * request to the bounded `aiClientFetch`, and drops a header the host environment supplied while
 * keeping the others. Nodes wrap that fetch, so the constructor no longer receives it directly.
 */
export async function expectFetchReachesBoundedFetch(
	constructorMock: unknown,
	boundedFetch: unknown,
): Promise<void> {
	const calls = (constructorMock as Mock).mock.calls as Array<[ClientOptions]>;
	const options = calls[calls.length - 1][0];
	const wired = options.configuration?.fetch ?? options.clientOptions?.fetch ?? options.fetch;

	expect(wired).toBeInstanceOf(Function);
	const delegate = boundedFetch as Mock;
	delegate.mockClear();

	vi.stubEnv('OPENAI_CUSTOM_HEADERS', 'X-Host-Header: host-value');
	vi.stubEnv('ANTHROPIC_CUSTOM_HEADERS', 'X-Host-Header: host-value');
	try {
		await wired!('https://example.test/v1', {
			headers: { 'X-Host-Header': 'host-value', 'X-Test': '1' },
		});
	} finally {
		vi.unstubAllEnvs();
	}

	expect(delegate).toHaveBeenCalledTimes(1);
	const sent = new Headers(delegate.mock.calls[0][1]?.headers);
	expect(sent.has('x-host-header')).toBe(false);
	expect(sent.get('x-test')).toBe('1');
}
