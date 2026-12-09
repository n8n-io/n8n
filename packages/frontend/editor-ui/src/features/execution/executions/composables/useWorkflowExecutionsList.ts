import type { SerializedCursor } from '@n8n/api-types';
import { compareExecutionListItems } from '@n8n/api-types';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useToast } from '@n8n/composables/useToast';
import { useI18n } from '@n8n/i18n';
import { tryOnScopeDispose, useEventListener } from '@vueuse/core';
import type { ExecutionStatus } from 'n8n-workflow';
import { computed, readonly, ref, shallowRef, toValue, watch, type MaybeRefOrGetter } from 'vue';

import { useExecutionsStore } from '@/features/execution/executions/executions.store';
import type {
	ExecutionRetryMode,
	ExecutionSummaryWithScopes,
	ExecutionsQueryFilter,
} from '@/features/execution/executions/executions.types';
import { executionRetryMessage } from '@/features/execution/executions/executions.utils';

const CURRENT_EXECUTION_STATUSES: readonly ExecutionStatus[] = ['new', 'running'];

type PageToLoad = 'first' | 'more' | 'refresh';

export type WorkflowExecutionsListFilter = Pick<
	ExecutionsQueryFilter,
	'status' | 'startedAfter' | 'startedBefore'
>;

function normalizeFilter(filter: WorkflowExecutionsListFilter): WorkflowExecutionsListFilter {
	return {
		...(filter.status?.length ? { status: [...filter.status] } : {}),
		...(filter.startedAfter ? { startedAfter: filter.startedAfter } : {}),
		...(filter.startedBefore ? { startedBefore: filter.startedBefore } : {}),
	};
}

type ExecutionsById = Record<string, ExecutionSummaryWithScopes>;

function isCurrentExecution(execution: ExecutionSummaryWithScopes) {
	return CURRENT_EXECUTION_STATUSES.includes(execution.status);
}

function withoutKey(record: ExecutionsById, key: string): ExecutionsById {
	const { [key]: _, ...rest } = record;
	return rest;
}

export function useWorkflowExecutionsList(workflowId: MaybeRefOrGetter<string>) {
	const executionsStore = useExecutionsStore();
	const toast = useToast();
	const i18n = useI18n();
	const telemetry = useTelemetry();

	const currentExecutionsById = shallowRef<ExecutionsById>({});
	const completedExecutionsById = shallowRef<ExecutionsById>({});
	const nextCursor = ref<SerializedCursor | null>(null);
	const hasMore = computed(() => nextCursor.value !== null);
	const isLoading = ref(false);
	const isLoadingMore = ref(false);
	const error = shallowRef<unknown>(null);
	const searchFilter = ref<WorkflowExecutionsListFilter>({});
	const previewExecution = shallowRef<ExecutionSummaryWithScopes>();

	let loadedPages = 0;
	let hasSettledFirstPage = false;
	let filterGeneration = 0;
	let latestFirstPageRequest = 0;
	let pollingIntervalMs: number | null = null;
	let pollingTimer: ReturnType<typeof setTimeout> | undefined;

	const filter = computed<ExecutionsQueryFilter>(() => ({
		workflowId: toValue(workflowId),
		...searchFilter.value,
	}));

	const currentExecutions = computed(() =>
		Object.values(currentExecutionsById.value).sort(compareExecutionListItems),
	);
	const completedExecutions = computed(() =>
		Object.values(completedExecutionsById.value).sort(compareExecutionListItems),
	);

	function clearRows() {
		currentExecutionsById.value = {};
		completedExecutionsById.value = {};
	}

	function resetPagination() {
		filterGeneration += 1;
		isLoading.value = false;
		isLoadingMore.value = false;
		nextCursor.value = null;
		error.value = null;
		loadedPages = 0;
		hasSettledFirstPage = false;
	}

	/**
	 * Without a status filter, the backend puts every current row on the first page,
	 * so a refresh rebuilds them all. With a status filter, current rows are paged like
	 * the others, so keep the rows that sort after the first page until a later page reloads them.
	 */
	function currentRowsBelowFirstPage(
		results: ExecutionSummaryWithScopes[],
		nextCursor: SerializedCursor | null,
	): ExecutionsById {
		const lastRow = [...results].sort(compareExecutionListItems).at(-1);
		if (!searchFilter.value.status?.length || nextCursor === null || !lastRow) return {};

		return Object.fromEntries(
			Object.entries(currentExecutionsById.value).filter(
				([, execution]) => compareExecutionListItems(execution, lastRow) > 0,
			),
		);
	}

	function mergePage(
		{
			results,
			nextCursor,
		}: { results: ExecutionSummaryWithScopes[]; nextCursor: SerializedCursor | null },
		page: PageToLoad,
	) {
		let current =
			page === 'more'
				? currentExecutionsById.value
				: page === 'refresh'
					? currentRowsBelowFirstPage(results, nextCursor)
					: {};
		let completed = page === 'first' ? {} : completedExecutionsById.value;

		for (const execution of results) {
			if (isCurrentExecution(execution)) {
				completed = withoutKey(completed, execution.id);
				current = { ...current, [execution.id]: execution };
			} else {
				current = withoutKey(current, execution.id);
				completed = { ...completed, [execution.id]: execution };
			}
		}

		currentExecutionsById.value = current;
		completedExecutionsById.value = completed;
	}

	async function syncPreview(
		results: ExecutionSummaryWithScopes[],
		page: PageToLoad,
		isStale: () => boolean,
	) {
		const selected = previewExecution.value;
		if (!selected) return;

		const row = results.find(({ id }) => id === selected.id);
		if (row) {
			previewExecution.value = row;
			return;
		}

		if (page === 'more' || (!isCurrentExecution(selected) && selected.status !== 'waiting')) return;

		// A run can leave the first page when it finishes or no longer matches the filter.
		const execution = await executionsStore.fetchExecution(selected.id).catch(() => undefined);
		if (!execution || isStale() || previewExecution.value !== selected) return;

		const updated = {
			...selected,
			status: execution.status,
			finished: execution.finished,
			stoppedAt: execution.stoppedAt ? new Date(execution.stoppedAt) : undefined,
			retrySuccessId: execution.retrySuccessId,
		};
		previewExecution.value = updated;
		if (Object.keys(searchFilter.value).length === 0) {
			mergePage({ results: [updated], nextCursor: null }, 'more');
		} else if (searchFilter.value.status && !searchFilter.value.status.includes(updated.status)) {
			currentExecutionsById.value = withoutKey(currentExecutionsById.value, updated.id);
			completedExecutionsById.value = withoutKey(completedExecutionsById.value, updated.id);
		}
	}

	function updateAnnotation({ id, annotation }: ExecutionSummaryWithScopes) {
		const completed = completedExecutionsById.value[id];
		if (completed) {
			completedExecutionsById.value = {
				...completedExecutionsById.value,
				[id]: { ...completed, annotation },
			};
		}
		const selected = previewExecution.value;
		if (selected?.id === id) previewExecution.value = { ...selected, annotation };
	}

	async function loadPage(requestedPage: PageToLoad) {
		const page = requestedPage === 'refresh' && loadedPages === 0 ? 'first' : requestedPage;
		const cursor = page === 'more' ? nextCursor.value : null;
		if (page === 'more' && (!cursor || isLoadingMore.value)) return;

		const requestGeneration = filterGeneration;
		const firstPageRequest = page === 'more' ? undefined : ++latestFirstPageRequest;
		const isStale = () =>
			requestGeneration !== filterGeneration ||
			(firstPageRequest !== undefined && firstPageRequest !== latestFirstPageRequest);
		const loadingFlag = page === 'more' ? isLoadingMore : isLoading;
		if (page === 'more' || !hasSettledFirstPage) loadingFlag.value = true;

		try {
			const data = await executionsStore.fetchExecutionsPage(filter.value, cursor ?? undefined);
			if (isStale()) return;

			mergePage(data, page);

			if (page !== 'refresh' || loadedPages <= 1) nextCursor.value = data.nextCursor;
			if (page === 'first') loadedPages = 1;
			if (page === 'more') loadedPages += 1;
			error.value = null;
			await syncPreview(data.results, page, isStale);
		} catch (e) {
			if (isStale()) return;
			if (page === 'first') clearRows();
			error.value = e;
		} finally {
			if (!isStale()) {
				loadingFlag.value = false;
				if (page !== 'more') hasSettledFirstPage = true;
			}
		}
	}

	async function load() {
		await loadPage('first');
	}

	async function loadMore() {
		await loadPage('more');
	}

	async function refresh() {
		await loadPage('refresh');
	}

	async function setFilter(nextFilter: WorkflowExecutionsListFilter = {}) {
		const normalized = normalizeFilter(nextFilter);
		if (JSON.stringify(normalized) === JSON.stringify(searchFilter.value)) return;

		searchFilter.value = normalized;
		resetPagination();
		await load();
	}

	watch(
		() => toValue(workflowId),
		async () => {
			previewExecution.value = undefined;
			resetPagination();
			clearRows();
			await load();
		},
	);

	function clearPollingTimer() {
		if (pollingTimer === undefined) return;
		clearTimeout(pollingTimer);
		pollingTimer = undefined;
	}

	function schedulePoll() {
		clearPollingTimer();
		if (pollingIntervalMs === null || document.visibilityState === 'hidden') return;

		pollingTimer = setTimeout(async () => {
			pollingTimer = undefined;
			await refresh();
			schedulePoll();
		}, pollingIntervalMs);
	}

	function startPolling(intervalMs: number) {
		pollingIntervalMs = intervalMs;
		schedulePoll();
	}

	function stopPolling() {
		pollingIntervalMs = null;
		clearPollingTimer();
	}

	useEventListener(document, 'visibilitychange', () => {
		if (document.visibilityState === 'hidden') {
			clearPollingTimer();
		} else if (pollingIntervalMs !== null) {
			void refresh();
			schedulePoll();
		}
	});

	tryOnScopeDispose(() => {
		filterGeneration += 1;
		previewExecution.value = undefined;
		stopPolling();
	});

	/** Retries an execution, then refreshes the list. Returns `true` when the retry request succeeds. */
	async function retry(executionId: string, mode: ExecutionRetryMode): Promise<boolean> {
		const loadWorkflow = mode === 'current-workflow';
		toast.showMessage({
			title: i18n.baseText('executionDetails.runningMessage'),
			type: 'info',
			duration: 2000,
		});

		let succeeded = false;
		try {
			const retriedExecution = await executionsStore.retryExecution(executionId, loadWorkflow);
			const retryMessage = executionRetryMessage(retriedExecution.status);
			if (retryMessage) toast.showMessage(retryMessage);
			succeeded = true;
		} catch (e) {
			toast.showError(e, i18n.baseText('executionsList.showError.retryExecution.title'));
		}

		telemetry.track('User clicked retry execution button', {
			workflow_id: toValue(workflowId),
			execution_id: executionId,
			retry_type: loadWorkflow ? 'current' : 'original',
		});

		await refresh();
		return succeeded;
	}

	/** Stops a running execution, then refreshes the list. Returns `true` on success. */
	async function stop(executionId: string): Promise<boolean> {
		try {
			await executionsStore.stopCurrentExecution(executionId);
			toast.showMessage({
				title: i18n.baseText('executionsList.showMessage.stopExecution.title'),
				message: i18n.baseText('executionsList.showMessage.stopExecution.message', {
					interpolate: { activeExecutionId: executionId },
				}),
				type: 'success',
			});
		} catch (e) {
			toast.showError(e, i18n.baseText('executionsList.showError.stopExecution.title'));
			return false;
		}
		await refresh();
		return true;
	}

	/** Deletes an execution and drops it from the list, then refreshes. Returns `true` on success. */
	async function remove(executionId: string): Promise<boolean> {
		try {
			await executionsStore.deleteExecutions({ ids: [executionId] });
		} catch (e) {
			toast.showError(e, i18n.baseText('executionsList.showError.handleDeleteSelected.title'));
			return false;
		}
		// A refresh merges pages and never drops rows, so remove the row here.
		currentExecutionsById.value = withoutKey(currentExecutionsById.value, executionId);
		completedExecutionsById.value = withoutKey(completedExecutionsById.value, executionId);
		toast.showMessage({
			title: i18n.baseText('executionsList.showMessage.handleDeleteSelected.title'),
			type: 'success',
		});
		await refresh();
		return true;
	}

	return {
		currentExecutions,
		completedExecutions,
		previewExecution,
		updateAnnotation,
		nextCursor: readonly(nextCursor),
		hasMore,
		isLoading: readonly(isLoading),
		isLoadingMore: readonly(isLoadingMore),
		error: readonly(error),
		filter: readonly(searchFilter),
		load,
		loadMore,
		refresh,
		setFilter,
		startPolling,
		stopPolling,
		retry,
		stop,
		remove,
	};
}
