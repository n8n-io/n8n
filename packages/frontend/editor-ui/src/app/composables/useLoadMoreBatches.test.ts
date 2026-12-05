import { fetchRanges, MAX_RANGE_TAKE, useLoadMoreBatches } from './useLoadMoreBatches';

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

		expect(batches.startRefresh()).toEqual([{ skip: 0, take: 100 }]);
	});

	it('should split a refresh into ranges that the server accepts', async () => {
		const batches = useLoadMoreBatches(50);
		const append = () => true;
		await batches.loadMore(50, vi.fn().mockResolvedValue([]), append);
		await batches.loadMore(100, vi.fn().mockResolvedValue([]), append);

		expect(batches.startRefresh()).toEqual([
			{ skip: 0, take: MAX_RANGE_TAKE },
			{ skip: 100, take: 50 },
		]);
	});

	it('should join the rows of the ranges in order, with the last count', async () => {
		const result = await fetchRanges(
			[
				{ skip: 0, take: 2 },
				{ skip: 2, take: 2 },
			],
			async ({ skip }) => ({ data: [skip, skip + 1], count: 10 + skip }),
		);

		expect(result).toEqual({ data: [0, 1, 2, 3], count: 12 });
	});

	it('should start from the first batch after a reset', async () => {
		const batches = useLoadMoreBatches(50);
		await batches.loadMore(50, vi.fn().mockResolvedValue([]), vi.fn());

		batches.reset();

		expect(batches.startRefresh()).toEqual([{ skip: 0, take: 50 }]);
	});

	it('should not load more while a refresh is in progress', async () => {
		const batches = useLoadMoreBatches(50);
		const fetchBatch = vi.fn();

		batches.startRefresh();
		await batches.loadMore(50, fetchBatch, vi.fn());
		expect(fetchBatch).not.toHaveBeenCalled();

		batches.endRefresh();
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
		batches.startRefresh();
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
		expect(batches.startRefresh()).toEqual([{ skip: 0, take: 50 }]);
	});

	it('should drop the error of a batch that a refresh replaced', async () => {
		const batches = useLoadMoreBatches(50);
		let rejectBatch!: (error: Error) => void;

		const loading = batches.loadMore(
			50,
			async () => await new Promise<string[]>((_, reject) => (rejectBatch = reject)),
			vi.fn(),
		);
		batches.startRefresh();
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
});
