import type { SerializedCursor } from '@n8n/api-types';
import { compareExecutionListItems } from '@n8n/api-types';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useToast } from '@n8n/composables/useToast';
import { useI18n } from '@n8n/i18n';
import { ResponseError } from '@n8n/rest-api-client';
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

	function mergePage(
		results: ExecutionSummaryWithScopes[],
		page: PageToLoad,
		removedIds: string[],
	) {
		const current: ExecutionsById = page === 'first' ? {} : { ...currentExecutionsById.value };
		const completed: ExecutionsById = page === 'first' ? {} : { ...completedExecutionsById.value };

		for (const id of removedIds) {
			delete current[id];
			delete completed[id];
		}

		for (const execution of results) {
			if (isCurrentExecution(execution)) {
				delete completed[execution.id];
				current[execution.id] = execution;
			} else {
				delete current[execution.id];
				completed[execution.id] = execution;
			}
		}

		currentExecutionsById.value = current;
		completedExecutionsById.value = completed;
	}

	function matchesFilter(execution: ExecutionSummaryWithScopes) {
		const { status, startedAfter, startedBefore } = searchFilter.value;
		if (status && !status.includes(execution.status)) return false;
		if (!startedAfter && !startedBefore) return true;
		if (!execution.startedAt) return false;

		const startedAt = new Date(execution.startedAt).getTime();
		return (
			(!startedAfter || startedAt >= Date.parse(startedAfter)) &&
			(!startedBefore || startedAt <= Date.parse(startedBefore))
		);
	}

	async function fetchUpdatedRow(row: ExecutionSummaryWithScopes) {
		try {
			const execution = await executionsStore.fetchExecution(row.id);
			if (!execution) return null;
			return {
				...row,
				status: execution.status,
				finished: execution.finished,
				startedAt: execution.startedAt ? new Date(execution.startedAt) : null,
				stoppedAt: execution.stoppedAt ? new Date(execution.stoppedAt) : undefined,
				retrySuccessId: execution.retrySuccessId,
			};
		} catch (error) {
			if (error instanceof ResponseError && [403, 404].includes(error.httpStatusCode ?? 0)) {
				return null;
			}
			// Keep the last known state so the next poll can try again.
			return undefined;
		}
	}

	async function applyPage(
		results: ExecutionSummaryWithScopes[],
		page: PageToLoad,
		isStale: () => boolean,
	) {
		const rowsById = new Map(results.map((row) => [row.id, row]));
		const selected = previewExecution.value;
		const missing = new Map<string, ExecutionSummaryWithScopes>();

		// A run can finish below the first page. Check previously loaded rows that can
		// still change, including waiting runs, which are paginated with completed runs.
		if (page === 'refresh') {
			for (const row of [
				...Object.values(currentExecutionsById.value),
				...Object.values(completedExecutionsById.value),
			]) {
				if ((isCurrentExecution(row) || row.status === 'waiting') && !rowsById.has(row.id)) {
					missing.set(row.id, row);
				}
			}
		}

		if (
			page !== 'more' &&
			selected &&
			(isCurrentExecution(selected) || selected.status === 'waiting') &&
			!rowsById.has(selected.id) &&
			!missing.has(selected.id)
		) {
			missing.set(selected.id, selected);
		}

		const updatedRows = await Promise.all(
			[...missing.values()].map(async (row) => ({ row, updated: await fetchUpdatedRow(row) })),
		);
		if (isStale()) return;

		const removedIds: string[] = [];
		for (const { row, updated } of updatedRows) {
			if (updated === undefined) continue;

			const { id } = row;
			const cached = currentExecutionsById.value[id] ?? completedExecutionsById.value[id];
			// A page loaded while the lookup was in flight can already have updated this row.
			if (page === 'refresh' && cached === row) {
				if (updated && matchesFilter(updated)) {
					rowsById.set(id, updated);
				} else {
					removedIds.push(id);
				}
			}

			if (updated && selected?.id === id && previewExecution.value === selected) {
				previewExecution.value = updated;
				if ((page === 'first' || !cached) && Object.keys(searchFilter.value).length === 0) {
					rowsById.set(id, updated);
				}
			}
		}

		mergePage([...rowsById.values()], page, removedIds);

		const preview = previewExecution.value;
		const row = preview && rowsById.get(preview.id);
		if (row) previewExecution.value = row;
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

			await applyPage(data.results, page, isStale);
			if (isStale()) return;

			if (page !== 'refresh' || loadedPages <= 1) nextCursor.value = data.nextCursor;
			if (page === 'first') loadedPages = 1;
			if (page === 'more') loadedPages += 1;
			error.value = null;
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
		// A refresh keeps loaded completed rows, so remove the deleted row here.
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
