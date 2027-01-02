import { ref } from 'vue';

export interface BatchRange {
	skip: number;
	take: number;
}

/** The most rows that one list request may ask for. The workflows endpoint caps `take` at 100. */
export const MAX_RANGE_TAKE = 100;

/** Joins the rows of ranges in order. The count comes from the last range. */
export function joinRanges<T>(pages: Array<{ data: T[]; count: number }>): {
	data: T[];
	count: number;
} {
	return { data: pages.flatMap((page) => page.data), count: pages.at(-1)?.count ?? 0 };
}

/**
 * Keeps count of the batches that a scroll-to-load-more list has loaded, and makes sure that
 * only the latest request changes the list.
 *
 * A refresh loads every batch again, so the list keeps its length and scroll position. It splits
 * the rows into ranges that the server accepts. A refresh, a reset or `cancel` makes every
 * request that started before it stale: the list ignores its rows and its error.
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

	/** Makes the requests in progress stale, so their rows and errors are ignored */
	function cancel() {
		generation++;
	}

	/** Starts again from the first batch, for example after the sort or a filter changes */
	function reset() {
		batchCount.value = 1;
		emptyBatch = null;
		loadMoreFailed.value = false;
		cancel();
	}

	/** The ranges of the loaded batches, each at most `MAX_RANGE_TAKE` rows */
	function loadedRanges(): BatchRange[] {
		const total = batchSize * batchCount.value;
		const ranges: BatchRange[] = [];
		for (let skip = 0; skip < total; skip += MAX_RANGE_TAKE) {
			ranges.push({ skip, take: Math.min(MAX_RANGE_TAKE, total - skip) });
		}
		return ranges;
	}

	/**
	 * Fetches every loaded batch again and gives the pages, in order, to `commit`. A newer
	 * refresh, a reset or `cancel` makes this refresh stale: it then calls no `commit` and drops
	 * its error. `commit` gets `isCurrent`, so it can check again after its own requests.
	 * Returns whether the refresh was still current at the end.
	 */
	async function refresh<P>(
		fetchRange: (range: BatchRange) => Promise<P>,
		commit: (pages: P[], isCurrent: () => boolean) => void | Promise<void>,
	): Promise<boolean> {
		cancel();
		const startedAt = generation;
		const isCurrent = () => startedAt === generation;
		refreshesInProgress++;
		emptyBatch = null;
		loadMoreFailed.value = false;
		try {
			const pages = await Promise.all(loadedRanges().map(fetchRange));
			if (!isCurrent()) return false;
			await commit(pages, isCurrent);
			return isCurrent();
		} catch (error) {
			if (!isCurrent()) return false;
			throw error;
		} finally {
			refreshesInProgress--;
		}
	}

	/**
	 * Fetches the batch after the loaded rows and gives it to `append`, unless the request became
	 * stale meanwhile. The batch starts at `loadedCount`, so a row that was removed from the list
	 * does not make the batch skip a row.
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

	return { batchCount, isLoadingMore, loadMoreFailed, cancel, reset, refresh, loadMore };
}
