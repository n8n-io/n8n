// The Node and jsdom profiles must use the same time zone and network policy.
process.env.TZ = 'UTC';

// Node provides fetch separately from jsdom XHR. Install the fallback before
// tests stub fetch, so vi.unstubAllGlobals() restores the guard, not the network.
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
	const url = new URL(
		typeof input === 'object' && 'url' in input ? input.url : String(input),
		globalThis.location?.href,
	);
	if (
		['http:', 'https:'].includes(url.protocol) &&
		!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
	) {
		throw new Error('Mock fetch in unit tests. Blocked request to ' + url.origin);
	}
	return await originalFetch(input, init);
};

export {};
