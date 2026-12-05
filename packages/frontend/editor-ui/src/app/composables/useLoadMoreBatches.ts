import { ref } from 'vue';

export interface BatchRange {
	skip: number;
	take: number;
}

/** The most rows that one list request may ask for. The workflows endpoint caps `take` at 100. */
export const MAX_RANGE_TAKE = 100;

/** Fetches each range and joins the rows in order. The count comes from the last response. */
export async function fetchRanges<T>(
	ranges: BatchRange[],
	fetchRange: (range: BatchRange) => Promise<{ data: T[]; count: number }>,
): Promise<{ data: T[]; count: number }> {
	const pages = await Promise.all(ranges.map(fetchRange));
	return { data: pages.flatMap((page) => page.data), count: pages.at(-1)?.count ?? 0 };
}

/**
 * Keeps count of the batches that a scroll-to-load-more list has loaded.
 *
 * A refresh loads every batch again, so the list keeps its length and scroll position. It splits
 * the rows into ranges that the server accepts. A refresh also cancels a load-more that is in progress, because the rows can change.
 */
export function useLoadMoreBatches(batchSize: number) {
	const batchCount = ref(1);
	const isLoadingMore = ref(false);
	/** The last batch failed. The list then waits for the user before it loads more */
	const loadMoreFailed = ref(false);
	let refreshesInProgress = 0;
	let generation = 0;
	// The last batch that added no rows, and the loaded count then. The next batch starts after it
	// while the list still has that count; a removed or added row makes the marker stale.
	let emptyBatch: { skip: number; loadedCount: number } | null = null;

	/** Starts again from the first batch, for example after the sort or a filter changes */
	function reset() {
		batchCount.value = 1;
		emptyBatch = null;
		loadMoreFailed.value = false;
		// The rows of a load-more in progress belong to the old query.
		generation++;
	}

	/**
	 * Call before a refresh. It gives the ranges to fetch, each at most `MAX_RANGE_TAKE` rows.
	 * Call `endRefresh` when the requests are done.
	 */
	function startRefresh(): BatchRange[] {
		refreshesInProgress++;
		generation++;
		emptyBatch = null;
		loadMoreFailed.value = false;
		const total = batchSize * batchCount.value;
		const ranges: BatchRange[] = [];
		for (let skip = 0; skip < total; skip += MAX_RANGE_TAKE) {
			ranges.push({ skip, take: Math.min(MAX_RANGE_TAKE, total - skip) });
		}
		return ranges;
	}

	function endRefresh() {
		refreshesInProgress = Math.max(0, refreshesInProgress - 1);
	}

	/**
	 * Fetches the batch after the loaded rows and gives it to `append`, unless a refresh started
	 * meanwhile. The batch starts at `loadedCount`, so a row that was removed from the list does
	 * not make the batch skip a row. An error from a request that a refresh or a reset replaced
	 * is dropped, because the user no longer waits for those rows.
	 *
	 * `append` returns whether the batch added rows. A batch can hold only rows that the list has
	 * already, for example after rows moved between batches. The next batch then starts after that
	 * batch, so the list does not request the same range again.
	 */
	async function loadMore<T>(
		loadedCount: number,
		fetchBatch: (range: BatchRange) => Promise<T>,
		append: (result: T) => boolean,
	) {
		if (isLoadingMore.value || refreshesInProgress > 0) return;

		const startedAt = generation;
		const skip =
			emptyBatch !== null && emptyBatch.loadedCount === loadedCount
				? emptyBatch.skip + batchSize
				: loadedCount;
		isLoadingMore.value = true;
		loadMoreFailed.value = false;
		try {
			let result: T;
			try {
				result = await fetchBatch({ skip, take: batchSize });
			} catch (error) {
				if (startedAt !== generation) return;
				loadMoreFailed.value = true;
				throw error;
			}
			if (startedAt !== generation) return;
			emptyBatch = append(result) ? null : { skip, loadedCount };
			batchCount.value++;
		} finally {
			isLoadingMore.value = false;
		}
	}

	return { batchCount, isLoadingMore, loadMoreFailed, reset, startRefresh, endRefresh, loadMore };
}
