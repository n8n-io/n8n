import { effectScope } from 'vue';

import { useRemoteSearch } from './useRemoteSearch';
import type { RemoteSearchOptions } from './useRemoteSearch';

type Deferred<T> = {
	promise: Promise<T>;
	resolve: (value: T) => void;
	reject: (error: unknown) => void;
};

function deferred<T>(): Deferred<T> {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

function setup(options: RemoteSearchOptions<string>) {
	const scope = effectScope();
	const search = scope.run(() => useRemoteSearch(options))!;
	return { scope, ...search };
}

describe('useRemoteSearch', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		sessionStorage.removeItem('N8N_DEBOUNCE_MULTIPLIER');
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		sessionStorage.removeItem('N8N_DEBOUNCE_MULTIPLIER');
	});

	it('loads all items with an empty query and clears loading after the request', async () => {
		const request = deferred<string[]>();
		const fetch = vi.fn().mockReturnValue(request.promise);
		const { results, loading, load } = setup({ fetch });

		const done = load();

		expect(fetch).toHaveBeenCalledWith('');
		expect(loading.value).toBe(true);

		request.resolve(['a', 'b']);
		await done;

		expect(results.value).toEqual(['a', 'b']);
		expect(loading.value).toBe(false);
	});

	it('sends one request for the last term after the debounce time', async () => {
		const fetch = vi.fn().mockResolvedValue(['abc']);
		const { results, loading, search } = setup({ fetch });

		search('a');
		search('ab');
		search('abc');

		expect(loading.value).toBe(true);
		await vi.advanceTimersByTimeAsync(299);
		expect(fetch).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(1);

		expect(fetch).toHaveBeenCalledTimes(1);
		expect(fetch).toHaveBeenCalledWith('abc');
		expect(results.value).toEqual(['abc']);
		expect(loading.value).toBe(false);
	});

	it('drops a load response that arrives while a new search waits for the debounce', async () => {
		const initial = deferred<string[]>();
		const fetch = vi.fn().mockReturnValueOnce(initial.promise).mockResolvedValueOnce(['x']);
		const { results, loading, load, search } = setup({ fetch });

		const done = load();
		search('x');
		initial.resolve(['all']);
		await done;

		expect(results.value).toEqual([]);
		expect(loading.value).toBe(true);

		await vi.advanceTimersByTimeAsync(300);

		expect(results.value).toEqual(['x']);
	});

	it('load cancels a pending search so the search cannot replace its result', async () => {
		const fetch = vi.fn().mockImplementation(async (query: string) => [`${query}-item`]);
		const { results, load, search } = setup({ fetch });

		search('abc');
		await load('');
		await vi.advanceTimersByTimeAsync(300);

		expect(fetch).toHaveBeenCalledTimes(1);
		expect(fetch).toHaveBeenCalledWith('');
		expect(results.value).toEqual(['-item']);
	});

	it('keeps the newer result when the older request resolves last', async () => {
		const older = deferred<string[]>();
		const newer = deferred<string[]>();
		const fetch = vi.fn().mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
		const { results, load } = setup({ fetch });

		const olderDone = load('a');
		const newerDone = load('ab');
		newer.resolve(['ab']);
		await newerDone;
		older.resolve(['a']);
		await olderDone;

		expect(results.value).toEqual(['ab']);
	});

	it('stays loading while a newer request is in flight after an older one settles', async () => {
		const older = deferred<string[]>();
		const newer = deferred<string[]>();
		const fetch = vi.fn().mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
		const { loading, load } = setup({ fetch });

		const olderDone = load('a');
		void load('ab');
		older.resolve(['a']);
		await olderDone;

		expect(loading.value).toBe(true);
	});

	it('reports a failed latest request, keeps the previous results and resolves', async () => {
		const error = new Error('boom');
		const onError = vi.fn();
		const fetch = vi.fn().mockResolvedValueOnce(['a']).mockRejectedValueOnce(error);
		const { results, loading, load } = setup({ fetch, onError });
		await load();

		await expect(load('b')).resolves.toBeUndefined();

		expect(onError).toHaveBeenCalledTimes(1);
		expect(onError).toHaveBeenCalledWith(error);
		expect(results.value).toEqual(['a']);
		expect(loading.value).toBe(false);
	});

	it('does not report a failed stale request', async () => {
		const older = deferred<string[]>();
		const onError = vi.fn();
		const fetch = vi.fn().mockReturnValueOnce(older.promise).mockResolvedValueOnce(['ab']);
		const { load } = setup({ fetch, onError });

		const olderDone = load('a');
		await load('ab');
		older.reject(new Error('late'));
		await olderDone;

		expect(onError).not.toHaveBeenCalled();
	});

	it('searches the same term again after a failure', async () => {
		const fetch = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(['a']);
		const { results, search } = setup({ fetch, onError: vi.fn() });

		search('a');
		await vi.advanceTimersByTimeAsync(300);
		search('a');
		await vi.advanceTimersByTimeAsync(300);

		expect(fetch).toHaveBeenCalledTimes(2);
		expect(fetch).toHaveBeenNthCalledWith(2, 'a');
		expect(results.value).toEqual(['a']);
	});

	it('cancel stops a pending search and clears loading', async () => {
		const fetch = vi.fn().mockResolvedValue(['a']);
		const { loading, search, cancel } = setup({ fetch });

		search('a');
		cancel();
		await vi.advanceTimersByTimeAsync(300);

		expect(fetch).not.toHaveBeenCalled();
		expect(loading.value).toBe(false);
	});

	it('cancel ignores the result of a request in flight', async () => {
		const request = deferred<string[]>();
		const fetch = vi.fn().mockReturnValue(request.promise);
		const { results, load, cancel } = setup({ fetch });

		const done = load();
		cancel();
		request.resolve(['a']);
		await done;

		expect(results.value).toEqual([]);
	});

	it('cancel ignores the failure of a request in flight', async () => {
		const request = deferred<string[]>();
		const onError = vi.fn();
		const fetch = vi.fn().mockReturnValue(request.promise);
		const { loading, load, cancel } = setup({ fetch, onError });

		const done = load();
		cancel();
		expect(loading.value).toBe(false);
		request.reject(new Error('late'));
		await done;

		expect(onError).not.toHaveBeenCalled();
	});

	it('stopping the scope stops a pending search and clears loading', async () => {
		const fetch = vi.fn().mockResolvedValue(['a']);
		const { scope, loading, search } = setup({ fetch });

		search('a');
		scope.stop();
		await vi.advanceTimersByTimeAsync(300);

		expect(fetch).not.toHaveBeenCalled();
		expect(loading.value).toBe(false);
	});

	it('stopping the scope ignores the result and failure of requests in flight', async () => {
		const success = deferred<string[]>();
		const failure = deferred<string[]>();
		const onError = vi.fn();
		const fetch = vi.fn().mockReturnValueOnce(success.promise).mockReturnValueOnce(failure.promise);
		const first = setup({ fetch, onError });
		const second = setup({ fetch, onError });

		const firstDone = first.load();
		const secondDone = second.load();
		first.scope.stop();
		second.scope.stop();
		success.resolve(['a']);
		failure.reject(new Error('late'));
		await Promise.all([firstDone, secondDone]);

		expect(first.results.value).toEqual([]);
		expect(onError).not.toHaveBeenCalled();
	});

	it('load does not fetch after the scope stops and resolves', async () => {
		const fetch = vi.fn().mockResolvedValue(['a']);
		const { scope, load } = setup({ fetch });

		scope.stop();

		await expect(load()).resolves.toBeUndefined();
		expect(fetch).not.toHaveBeenCalled();
	});

	it('search does not fetch after the scope stops and does not set loading', async () => {
		const fetch = vi.fn().mockResolvedValue(['a']);
		const { scope, loading, search } = setup({ fetch });

		scope.stop();
		search('a');

		expect(loading.value).toBe(false);
		await vi.advanceTimersByTimeAsync(300);
		expect(fetch).not.toHaveBeenCalled();
		expect(loading.value).toBe(false);
	});

	it('uses a custom debounce time', async () => {
		const fetch = vi.fn().mockResolvedValue([]);
		const { search } = setup({ fetch, debounceTime: 1000 });

		search('a');
		await vi.advanceTimersByTimeAsync(999);
		expect(fetch).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(1);
		expect(fetch).toHaveBeenCalledWith('a');
	});
});
