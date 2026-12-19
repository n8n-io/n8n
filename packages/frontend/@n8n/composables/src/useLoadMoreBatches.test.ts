import {
	joinRanges,
	MAX_RANGE_TAKE,
	useLoadMoreBatches,
	type BatchRange,
} from './useLoadMoreBatches';

/** The ranges that a refresh asks for */
async function refreshRanges(batches: ReturnType<typeof useLoadMoreBatches>) {
	const ranges: BatchRange[] = [];
	await batches.refresh(
		async (range) => {
			ranges.push(range);
			return await Promise.resolve(range);
		},
		() => {},
	);
	return ranges;
}

/** A refresh that waits until the test resolves it */
function pendingRefresh(batches: ReturnType<typeof useLoadMoreBatches>) {
	let resolve!: () => void;
	const commit = vi.fn();
	const done = batches.refresh(async () => await new Promise<void>((r) => (resolve = r)), commit);
	return { done, commit, resolve: () => resolve() };
}

describe('useLoadMoreBatches', () => {
	it('marks a failed batch until the next batch or refresh', async () => {
		const batches = useLoadMoreBatches(50);

		await expect(
			batches.loadMore(50, vi.fn().mockRejectedValue(new Error('offline')), vi.fn()),
		).rejects.toThrow('offline');
		expect(batches.loadMoreFailed.value).toBe(true);

		await batches.loadMore(50, vi.fn().mockResolvedValue([]), () => true);
		expect(batches.loadMoreFailed.value).toBe(false);
	});

	it('should fetch the batch that starts after the loaded rows', async () => {
		const batches = useLoadMoreBatches(50);
		const fetchBatch = vi.fn().mockResolvedValue(['row']);
		const append = vi.fn();

		await batches.loadMore(48, fetchBatch, append);

		expect(fetchBatch).toHaveBeenCalledWith({ skip: 48, take: 50 });
		expect(append).toHaveBeenCalledWith(['row']);
	});

	it('should refresh every loaded batch', async () => {
		const batches = useLoadMoreBatches(50);
		await batches.loadMore(50, vi.fn().mockResolvedValue([]), vi.fn());

		expect(await refreshRanges(batches)).toEqual([{ skip: 0, take: 100 }]);
	});

	it('should split a refresh into ranges that the server accepts', async () => {
		const batches = useLoadMoreBatches(50);
		const append = () => true;
		await batches.loadMore(50, vi.fn().mockResolvedValue([]), append);
		await batches.loadMore(100, vi.fn().mockResolvedValue([]), append);

		expect(await refreshRanges(batches)).toEqual([
			{ skip: 0, take: MAX_RANGE_TAKE },
			{ skip: 100, take: 50 },
		]);
	});

	it('should join the rows of the ranges in order, with the last count', async () => {
		const result = joinRanges([
			{ data: [0, 1], count: 10 },
			{ data: [2, 3], count: 12 },
		]);

		expect(result).toEqual({ data: [0, 1, 2, 3], count: 12 });
	});

	it('should start from the first batch after a reset', async () => {
		const batches = useLoadMoreBatches(50);
		await batches.loadMore(50, vi.fn().mockResolvedValue([]), vi.fn());

		batches.reset();

		expect(await refreshRanges(batches)).toEqual([{ skip: 0, take: 50 }]);
	});

	it('should not load more while a refresh is in progress', async () => {
		const batches = useLoadMoreBatches(50);
		const fetchBatch = vi.fn();

		const refresh = pendingRefresh(batches);
		await batches.loadMore(50, fetchBatch, vi.fn());
		expect(fetchBatch).not.toHaveBeenCalled();

		refresh.resolve();
		await refresh.done;
		await batches.loadMore(50, fetchBatch, vi.fn());
		expect(fetchBatch).toHaveBeenCalled();
	});

	it('should discard a batch when a refresh starts before the batch arrives', async () => {
		const batches = useLoadMoreBatches(50);
		let resolveBatch!: (rows: string[]) => void;
		const append = vi.fn();

		const loading = batches.loadMore(
			50,
			async () => await new Promise<string[]>((resolve) => (resolveBatch = resolve)),
			append,
		);
		void pendingRefresh(batches);
		resolveBatch(['row']);
		await loading;

		expect(append).not.toHaveBeenCalled();
		expect(batches.isLoadingMore.value).toBe(false);
	});

	it('should discard a batch when a reset happens before the batch arrives', async () => {
		const batches = useLoadMoreBatches(50);
		let resolveBatch!: (rows: string[]) => void;
		const append = vi.fn();

		const loading = batches.loadMore(
			50,
			async () => await new Promise<string[]>((resolve) => (resolveBatch = resolve)),
			append,
		);
		batches.reset();
		resolveBatch(['row']);
		await loading;

		expect(append).not.toHaveBeenCalled();
		expect(await refreshRanges(batches)).toEqual([{ skip: 0, take: 50 }]);
	});

	it('should drop the error of a batch that a refresh replaced', async () => {
		const batches = useLoadMoreBatches(50);
		let rejectBatch!: (error: Error) => void;

		const loading = batches.loadMore(
			50,
			async () => await new Promise<string[]>((_, reject) => (rejectBatch = reject)),
			vi.fn(),
		);
		void pendingRefresh(batches);
		rejectBatch(new Error('stale'));

		await expect(loading).resolves.toBeUndefined();
		expect(batches.isLoadingMore.value).toBe(false);
	});

	it('should pass on the error of a current batch', async () => {
		const batches = useLoadMoreBatches(50);

		await expect(
			batches.loadMore(50, async () => await Promise.reject(new Error('failed')), vi.fn()),
		).rejects.toThrow('failed');
	});

	it('should move past a batch that added no rows', async () => {
		const batches = useLoadMoreBatches(50);
		const fetchBatch = vi.fn(async () => ['row']);

		await batches.loadMore(50, fetchBatch, () => false);
		await batches.loadMore(50, fetchBatch, () => true);
		await batches.loadMore(60, fetchBatch, vi.fn());

		expect(fetchBatch).toHaveBeenNthCalledWith(1, { skip: 50, take: 50 });
		expect(fetchBatch).toHaveBeenNthCalledWith(2, { skip: 100, take: 50 });
		expect(fetchBatch).toHaveBeenNthCalledWith(3, { skip: 60, take: 50 });
	});

	it('should not skip rows when a row left the list after a batch that added none', async () => {
		const batches = useLoadMoreBatches(50);
		const fetchBatch = vi.fn(async () => ['row']);

		await batches.loadMore(50, fetchBatch, () => false);
		// A row moved to another folder, so the list has 49 rows now.
		await batches.loadMore(49, fetchBatch, vi.fn());

		expect(fetchBatch).toHaveBeenNthCalledWith(2, { skip: 49, take: 50 });
	});

	it('should load one batch at a time', async () => {
		const batches = useLoadMoreBatches(50);
		const fetchBatch = vi.fn(async () => await new Promise<string[]>(() => {}));

		void batches.loadMore(50, fetchBatch, vi.fn());
		void batches.loadMore(50, fetchBatch, vi.fn());

		expect(fetchBatch).toHaveBeenCalledTimes(1);
	});

	it('commits only the latest refresh', async () => {
		const batches = useLoadMoreBatches(50);
		const first = pendingRefresh(batches);
		const second = pendingRefresh(batches);

		second.resolve();
		expect(await second.done).toBe(true);
		first.resolve();
		expect(await first.done).toBe(false);

		expect(second.commit).toHaveBeenCalledOnce();
		expect(first.commit).not.toHaveBeenCalled();
	});

	it('commits no refresh that a reset or cancel replaced', async () => {
		const batches = useLoadMoreBatches(50);
		const reset = pendingRefresh(batches);
		batches.reset();
		reset.resolve();
		expect(await reset.done).toBe(false);

		const cancelled = pendingRefresh(batches);
		batches.cancel();
		cancelled.resolve();
		expect(await cancelled.done).toBe(false);

		expect(reset.commit).not.toHaveBeenCalled();
		expect(cancelled.commit).not.toHaveBeenCalled();
	});

	it('passes the pages in order and lets the commit check again after its own requests', async () => {
		const batches = useLoadMoreBatches(150);
		let isCurrentAfterCommit: boolean | undefined;

		await batches.refresh(
			async ({ skip }) => await Promise.resolve(skip),
			(pages, isCurrent) => {
				expect(pages).toEqual([0, 100]);
				batches.cancel();
				isCurrentAfterCommit = isCurrent();
			},
		);

		expect(isCurrentAfterCommit).toBe(false);
	});

	it('passes on the error of the current refresh and drops the error of a stale one', async () => {
		const batches = useLoadMoreBatches(50);
		await expect(
			batches.refresh(async () => await Promise.reject(new Error('failed')), vi.fn()),
		).rejects.toThrow('failed');

		let reject!: (error: Error) => void;
		const stale = batches.refresh(
			async () => await new Promise<never>((_, r) => (reject = r)),
			vi.fn(),
		);
		batches.cancel();
		reject(new Error('stale'));
		await expect(stale).resolves.toBe(false);
	});
});
