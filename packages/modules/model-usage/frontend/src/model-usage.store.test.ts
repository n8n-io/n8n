import type { ModelUsageCallsResponse, ModelUsageSummaryResponse } from '@n8n/api-types';

import { getModelUsageCalls, getModelUsageSummary } from './model-usage.api';
import { useModelUsageStore } from './model-usage.store';

vi.mock('./model-usage.api', () => ({
	getModelUsageSummary: vi.fn(),
	getModelUsageCalls: vi.fn(),
}));

const NOW = new Date('2026-12-17T12:00:00.000Z');

const summary = (calls: number): ModelUsageSummaryResponse => ({
	totals: {
		calls,
		unpricedCalls: 0,
		inputTokens: 0,
		outputTokens: 0,
		cacheReadTokens: 0,
		costUsd: 0,
	},
	daily: [],
	top: { workflow: [], agent: [], user: [], credential: [], model: [] },
});

const page = (count: number): ModelUsageCallsResponse => ({ count, items: [] });

/** A promise that the test settles itself, to answer requests in any order. */
function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

describe('useModelUsageStore', () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(NOW);
		vi.mocked(getModelUsageSummary).mockReset().mockResolvedValue(summary(3));
		vi.mocked(getModelUsageCalls).mockReset().mockResolvedValue(page(3));
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('loads the summary and the first page of the last days, for the same range', async () => {
		const store = useModelUsageStore();

		await store.loadRange(7);

		const range = { from: '2026-12-10T12:00:00.000Z', to: '2026-12-17T12:00:00.000Z' };
		expect(getModelUsageSummary).toHaveBeenCalledWith(expect.anything(), range);
		expect(getModelUsageCalls).toHaveBeenCalledWith(expect.anything(), {
			...range,
			skip: 0,
			take: 25,
			sortBy: 'finishedAt',
			sortOrder: 'desc',
		});
		expect(store.rangeDays).toBe(7);
		expect(store.summary?.totals.calls).toBe(3);
		expect(store.calls.count).toBe(3);
		expect(store.loading).toBe(false);
		expect(store.callsLoading).toBe(false);
	});

	it('reads later pages of the loaded range, so new calls do not move the rows', async () => {
		const store = useModelUsageStore();
		await store.loadRange(7);
		vi.setSystemTime(new Date('2026-12-17T12:05:00.000Z'));

		await store.loadCalls({ skip: 25, sortBy: 'estimatedCostUsd' });

		expect(getModelUsageCalls).toHaveBeenLastCalledWith(expect.anything(), {
			from: '2026-12-10T12:00:00.000Z',
			to: '2026-12-17T12:00:00.000Z',
			skip: 25,
			take: 25,
			sortBy: 'estimatedCostUsd',
			sortOrder: 'desc',
		});
	});

	it('starts a new range on its first page, with the same order', async () => {
		const store = useModelUsageStore();
		await store.loadRange(7);
		await store.loadCalls({ skip: 50, sortBy: 'durationMs' });

		await store.loadRange(30);

		expect(getModelUsageCalls).toHaveBeenLastCalledWith(
			expect.anything(),
			expect.objectContaining({ skip: 0, sortBy: 'durationMs' }),
		);
		expect(store.callsPage.skip).toBe(0);
	});

	it('keeps the newer range when an older one answers later', async () => {
		const store = useModelUsageStore();
		const older = deferred<ModelUsageSummaryResponse>();
		vi.mocked(getModelUsageSummary)
			.mockReturnValueOnce(older.promise)
			.mockResolvedValueOnce(summary(30));

		const first = store.loadRange(7);
		await store.loadRange(30);
		older.resolve(summary(7));
		await first;

		expect(store.rangeDays).toBe(30);
		expect(store.summary?.totals.calls).toBe(30);
	});

	it('does nothing for a page of calls while a new range loads', async () => {
		const store = useModelUsageStore();
		await store.loadRange(7);
		const newer = deferred<ModelUsageSummaryResponse>();
		vi.mocked(getModelUsageSummary).mockReturnValueOnce(newer.promise);
		vi.mocked(getModelUsageCalls).mockClear();

		const loading = store.loadRange(30);
		await store.loadCalls({ skip: 25 });
		newer.resolve(summary(30));
		await loading;

		// Only the first page of the new range, which `loadRange` asked for.
		expect(getModelUsageCalls).toHaveBeenCalledTimes(1);
		expect(getModelUsageCalls).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ skip: 0, from: '2026-11-17T12:00:00.000Z' }),
		);
		expect(store.callsPage.skip).toBe(0);
	});

	it('keeps the shown page and its calls when the next page fails', async () => {
		const store = useModelUsageStore();
		await store.loadRange(7);
		vi.mocked(getModelUsageCalls).mockRejectedValueOnce(new Error('down'));

		await expect(store.loadCalls({ skip: 25, sortBy: 'durationMs' })).rejects.toThrow('down');

		expect(store.callsPage).toMatchObject({ skip: 0, sortBy: 'finishedAt' });
		expect(store.calls.count).toBe(3);
	});

	it('does nothing for a page of calls before a range is loaded', async () => {
		await useModelUsageStore().loadCalls({ skip: 25 });

		expect(getModelUsageCalls).not.toHaveBeenCalled();
	});

	it('keeps the shown range when its summary fails', async () => {
		const store = useModelUsageStore();
		await store.loadRange(7);
		vi.mocked(getModelUsageSummary).mockRejectedValueOnce(new Error('down'));

		await expect(store.loadRange(30)).rejects.toThrow('down');

		expect(store.rangeDays).toBe(7);
		expect(store.summary?.totals.calls).toBe(3);
		expect(store.loading).toBe(false);
	});

	it('empties the table and keeps the summary when the first page fails', async () => {
		const store = useModelUsageStore();
		vi.mocked(getModelUsageCalls).mockRejectedValueOnce(new Error('down'));

		await expect(store.loadRange(7)).rejects.toThrow('down');

		expect(store.summary?.totals.calls).toBe(3);
		expect(store.calls).toEqual({ count: 0, items: [] });
	});
});
