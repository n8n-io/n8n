import { McpToolListCache } from '../McpToolListCache';
import type { McpTool } from '../types';

const tools: McpTool[] = [{ name: 'search', inputSchema: { type: 'object' } }];

function makeCache(overrides: Partial<{ cacheTtl: number; cacheMaxSize: number }> = {}) {
	return new McpToolListCache({ cacheTtl: 300_000, cacheMaxSize: 500, ...overrides } as never);
}

describe('McpToolListCache', () => {
	let cache: McpToolListCache;

	afterEach(() => {
		cache?.shutdown();
		vi.useRealTimers();
	});

	it('fetches once for concurrent requests with the same key', async () => {
		cache = makeCache();
		let resolveFetch: (value: McpTool[]) => void = () => {};
		const fetch = vi.fn(
			async () =>
				await new Promise<McpTool[]>((resolve) => {
					resolveFetch = resolve;
				}),
		);

		const first = cache.getOrFetch('k', fetch);
		const second = cache.getOrFetch('k', fetch);
		resolveFetch(tools);

		expect(await first).toBe(tools);
		expect(await second).toBe(tools);
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it('fetches again after an entry was idle for longer than the TTL', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		cache = makeCache({ cacheTtl: 1_000 });
		const fetch = vi.fn(async () => tools);

		await cache.getOrFetch('k', fetch);
		vi.setSystemTime(Date.now() + 1_001);
		cache.evictStale();
		await cache.getOrFetch('k', fetch);

		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it('keeps an entry that was used within the TTL', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		cache = makeCache({ cacheTtl: 1_000 });
		const fetch = vi.fn(async () => tools);

		await cache.getOrFetch('k', fetch);
		vi.setSystemTime(Date.now() + 999);
		cache.evictStale();

		expect(cache.size).toBe(1);
	});

	it('removes the oldest entries when the size limit is reached', async () => {
		cache = makeCache({ cacheMaxSize: 2 });
		const fetch = vi.fn(async () => tools);

		await cache.getOrFetch('a', fetch);
		await cache.getOrFetch('b', fetch);
		await cache.getOrFetch('c', fetch);
		await cache.getOrFetch('b', fetch);
		await cache.getOrFetch('a', fetch);

		// "a" was removed to make room for "c", so only "a" is fetched again.
		expect(fetch).toHaveBeenCalledTimes(4);
	});

	it.each(['onExecutionCancellation', 'onExecutionFinish'] as const)(
		'does not store a list whose fetch ends after %s fired',
		async (hookName) => {
			cache = makeCache();
			let resolveFetch: (value: McpTool[]) => void = () => {};
			let endExecution: () => void = () => {};

			const pending = cache.getOrFetch(
				'k',
				async () =>
					await new Promise<McpTool[]>((resolve) => {
						resolveFetch = resolve;
					}),
				{ [hookName]: (handler: () => void) => (endExecution = handler) },
			);
			endExecution();
			resolveFetch(tools);

			expect(await pending).toBe(tools);
			expect(cache.size).toBe(0);
		},
	);

	it('does not let a handler of an ended execution remove a newer list under the same key', async () => {
		cache = makeCache({ cacheMaxSize: 1 });
		const fetch = vi.fn(async () => tools);
		let staleHandler: () => void = () => {};

		await cache.getOrFetch('k', fetch, {
			onExecutionFinish: (handler) => (staleHandler = handler),
		});
		// A second key pushes "k" out, then "k" is listed again under a new entry.
		await cache.getOrFetch('other', fetch);
		await cache.getOrFetch('k', fetch);
		staleHandler();
		await cache.getOrFetch('k', fetch);

		expect(fetch).toHaveBeenCalledTimes(3);
	});
});
