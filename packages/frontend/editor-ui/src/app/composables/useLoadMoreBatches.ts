import { ref } from 'vue';

export interface BatchRange {
	skip: number;
	take: number;
}

/**
 * Keeps count of the batches that a scroll-to-load-more list has loaded.
 *
 * A refresh loads every batch again in one request, so the list keeps its length and scroll
 * position. A refresh also cancels a load-more that is in progress, because the rows can change.
 */
export function useLoadMoreBatches(batchSize: number) {
	const batchCount = ref(1);
	const isLoadingMore = ref(false);
	let refreshesInProgress = 0;
	let generation = 0;
	// The start of the last batch that added no rows. The next batch starts after it.
	let emptyBatchSkip: number | null = null;

	/** Starts again from the first batch, for example after the sort or a filter changes */
	function reset() {
		batchCount.value = 1;
		emptyBatchSkip = null;
		// The rows of a load-more in progress belong to the old query.
		generation++;
	}

	/** Call before a refresh request. Call `endRefresh` when the request is done */
	function startRefresh(): BatchRange {
		refreshesInProgress++;
		generation++;
		emptyBatchSkip = null;
		return { skip: 0, take: batchSize * batchCount.value };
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
			emptyBatchSkip !== null && emptyBatchSkip >= loadedCount
				? emptyBatchSkip + batchSize
				: loadedCount;
		isLoadingMore.value = true;
		try {
			let result: T;
			try {
				result = await fetchBatch({ skip, take: batchSize });
			} catch (error) {
				if (startedAt !== generation) return;
				throw error;
			}
			if (startedAt !== generation) return;
			emptyBatchSkip = append(result) ? null : skip;
			batchCount.value++;
		} finally {
			isLoadingMore.value = false;
		}
	}

	return { batchCount, isLoadingMore, reset, startRefresh, endRefresh, loadMore };
}
