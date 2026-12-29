import type {
	ModelUsageCallSortKey,
	ModelUsageCallsResponse,
	ModelUsageRangeQueryDto,
	ModelUsageSummaryResponse,
} from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { defineStore } from 'pinia';
import { ref } from 'vue';

import { getModelUsageCalls, getModelUsageSummary } from './model-usage.api';
import { CALLS_PAGE_SIZES, DEFAULT_RANGE_DAYS } from './model-usage.constants';

const DAY_MS = 24 * 60 * 60 * 1000;

/** The page, the page size and the order of the calls table. */
export interface CallsPage {
	skip: number;
	take: number;
	sortBy: ModelUsageCallSortKey;
	sortOrder: 'asc' | 'desc';
}

/** The last `days` days, up to now. */
function lastDays(days: number): ModelUsageRangeQueryDto {
	const to = new Date();
	return { from: new Date(to.getTime() - days * DAY_MS).toISOString(), to: to.toISOString() };
}

export const useModelUsageStore = defineStore('modelUsage', () => {
	const rootStore = useRootStore();

	const rangeDays = ref<number>(DEFAULT_RANGE_DAYS);
	/** Set when the range loads, so every page of calls reads the same range. */
	const range = ref<ModelUsageRangeQueryDto>();
	const summary = ref<ModelUsageSummaryResponse>();
	const calls = ref<ModelUsageCallsResponse>({ count: 0, items: [] });
	const callsPage = ref<CallsPage>({
		skip: 0,
		take: CALLS_PAGE_SIZES[0],
		sortBy: 'finishedAt',
		sortOrder: 'desc',
	});
	const loading = ref(false);
	const callsLoading = ref(false);

	// Only the latest request of each kind may change the state: an older response can arrive
	// after a newer one when the range or the page changes quickly.
	let rangeRequest = 0;
	let callsRequest = 0;

	/**
	 * Loads the summary and the first page of calls of the last `days` days. The range changes
	 * only when its summary loads, so the page never shows two ranges. A calls page that fails
	 * empties the table and keeps the summary. Returns false when a newer range took its place, so
	 * its response was not applied.
	 */
	async function loadRange(days = rangeDays.value): Promise<boolean> {
		const request = ++rangeRequest;
		const pageRequest = ++callsRequest;
		const nextRange = lastDays(days);
		const page = { ...callsPage.value, skip: 0 };
		loading.value = true;
		callsLoading.value = true;
		const [summaryResult, callsResult] = await Promise.allSettled([
			getModelUsageSummary(rootStore.restApiContext, nextRange),
			getModelUsageCalls(rootStore.restApiContext, { ...nextRange, ...page }),
		]);
		const latestPage = pageRequest === callsRequest;
		if (latestPage) callsLoading.value = false;
		if (request !== rangeRequest) return false;
		loading.value = false;
		if (summaryResult.status === 'rejected') throw summaryResult.reason;

		rangeDays.value = days;
		range.value = nextRange;
		summary.value = summaryResult.value;
		if (!latestPage) return true;
		callsPage.value = page;
		if (callsResult.status === 'rejected') {
			calls.value = { count: 0, items: [] };
			throw callsResult.reason;
		}
		calls.value = callsResult.value;
		return true;
	}

	/**
	 * Loads a page of calls of the loaded range, with `change` merged into the current page. The
	 * page changes only when its calls load, so the table never shows a page without its rows. While
	 * a new range loads, it does nothing: the new range starts on its first page anyway.
	 */
	async function loadCalls(change: Partial<CallsPage> = {}) {
		if (!range.value || loading.value) return;
		const page = { ...callsPage.value, ...change };
		const request = ++callsRequest;
		callsLoading.value = true;
		try {
			const response = await getModelUsageCalls(rootStore.restApiContext, {
				...range.value,
				...page,
			});
			if (request !== callsRequest) return;
			callsPage.value = page;
			calls.value = response;
		} catch (error) {
			if (request === callsRequest) throw error;
		} finally {
			if (request === callsRequest) callsLoading.value = false;
		}
	}

	return {
		rangeDays,
		range,
		summary,
		calls,
		callsPage,
		loading,
		callsLoading,
		loadRange,
		loadCalls,
	};
});
