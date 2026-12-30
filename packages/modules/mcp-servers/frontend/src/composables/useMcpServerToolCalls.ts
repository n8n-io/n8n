import {
	MCP_SERVER_TOOL_CALLS_DEFAULT_LIMIT,
	type McpServerToolCallSortBy,
	type McpServerToolCallSortDirection,
	type McpServerToolCallsResponse,
	type McpServerToolCallStatus,
	type McpServerUrlTarget,
} from '@n8n/api-types';
import { useLatestFetch } from '@n8n/composables/useLatestFetch';
import { useToast } from '@n8n/composables/useToast';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, onScopeDispose, ref, toValue, watch, type MaybeRefOrGetter } from 'vue';

import { listMcpServerToolCalls } from '../mcp-servers.api';

/** Refresh cadence when auto-refresh is enabled, matching the Executions list. */
const AUTO_REFRESH_INTERVAL_MS = 4000;

export interface McpServerToolCallFilterState {
	toolName: string;
	userId: string;
	status: 'all' | McpServerToolCallStatus;
	target: 'all' | McpServerUrlTarget;
	/** Local datetime-local input value (`YYYY-MM-DDTHH:mm`), or empty. */
	startDate: string;
	/** Local datetime-local input value (`YYYY-MM-DDTHH:mm`), or empty. */
	endDate: string;
}

export function defaultToolCallFilters(): McpServerToolCallFilterState {
	return {
		toolName: 'all',
		userId: 'all',
		status: 'all',
		target: 'all',
		startDate: '',
		endDate: '',
	};
}

function toIsoDate(localValue: string, { endOfMinute = false } = {}): string | undefined {
	if (!localValue) return undefined;
	const parsed = new Date(localValue);
	if (Number.isNaN(parsed.getTime())) return undefined;
	// `datetime-local` values without seconds default to `:00.000`; include the full end minute.
	if (endOfMinute && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(localValue)) {
		parsed.setSeconds(59, 999);
	}
	return parsed.toISOString();
}

export function useMcpServerToolCalls(
	projectId: MaybeRefOrGetter<string>,
	serverId: MaybeRefOrGetter<string>,
) {
	const rootStore = useRootStore();
	const toast = useToast();
	const i18n = useI18n();
	const latestFetch = useLatestFetch();

	const data = ref<McpServerToolCallsResponse | null>(null);
	const loading = ref(false);
	const loadFailed = ref(false);

	const filters = ref<McpServerToolCallFilterState>(defaultToolCallFilters());
	const sortBy = ref<McpServerToolCallSortBy>('startedAt');
	const sortDirection = ref<McpServerToolCallSortDirection>('desc');
	const page = ref(0);
	const itemsPerPage = ref(MCP_SERVER_TOOL_CALLS_DEFAULT_LIMIT);
	const autoRefresh = ref(false);

	let refreshTimer: ReturnType<typeof setInterval> | null = null;
	/** Counts in-flight loads, including silent polls, so auto-refresh ticks do not overlap. */
	let activeRequests = 0;

	const popoverFilterCount = computed(() => {
		const f = filters.value;
		return [
			f.toolName !== 'all',
			f.userId !== 'all',
			f.status !== 'all',
			Boolean(f.startDate),
			Boolean(f.endDate),
		].filter(Boolean).length;
	});

	const hasActiveFilters = computed(
		() => filters.value.target !== 'all' || popoverFilterCount.value > 0,
	);

	async function load({ silent = false } = {}) {
		const isLatest = latestFetch.next();
		activeRequests++;
		if (!silent) loading.value = true;
		loadFailed.value = false;
		try {
			const f = filters.value;
			const response = await listMcpServerToolCalls(
				rootStore.restApiContext,
				toValue(projectId),
				toValue(serverId),
				{
					toolName: f.toolName === 'all' ? undefined : f.toolName,
					userId: f.userId === 'all' ? undefined : f.userId,
					status: f.status === 'all' ? undefined : f.status,
					target: f.target === 'all' ? undefined : f.target,
					startedAfter: toIsoDate(f.startDate),
					startedBefore: toIsoDate(f.endDate, { endOfMinute: true }),
					sortBy: sortBy.value,
					sortDirection: sortDirection.value,
					limit: itemsPerPage.value,
					offset: page.value * itemsPerPage.value,
				},
			);
			if (isLatest()) data.value = response;
		} catch (error) {
			if (isLatest()) {
				loadFailed.value = true;
				if (!silent) toast.showError(error, i18n.baseText('mcpServers.logs.load.error'));
			}
		} finally {
			activeRequests = Math.max(0, activeRequests - 1);
			if (isLatest()) loading.value = false;
		}
	}

	function setFilters(next: McpServerToolCallFilterState) {
		filters.value = { ...next };
		page.value = 0;
		void load();
	}

	function resetPopoverFilters() {
		setFilters({ ...defaultToolCallFilters(), target: filters.value.target });
	}

	function resetFilters() {
		setFilters(defaultToolCallFilters());
	}

	function setSort(field: McpServerToolCallSortBy, direction: McpServerToolCallSortDirection) {
		sortBy.value = field;
		sortDirection.value = direction;
		page.value = 0;
		void load();
	}

	function setPage(nextPage: number, nextItemsPerPage: number) {
		const sizeChanged = nextItemsPerPage !== itemsPerPage.value;
		itemsPerPage.value = nextItemsPerPage;
		page.value = sizeChanged ? 0 : nextPage;
		void load();
	}

	function stopAutoRefresh() {
		if (refreshTimer !== null) {
			clearInterval(refreshTimer);
			refreshTimer = null;
		}
	}

	watch(autoRefresh, (enabled) => {
		stopAutoRefresh();
		if (enabled) {
			refreshTimer = setInterval(() => {
				if (activeRequests === 0) void load({ silent: true });
			}, AUTO_REFRESH_INTERVAL_MS);
		}
	});

	watch(
		[() => toValue(projectId), () => toValue(serverId)],
		() => {
			data.value = null;
			filters.value = defaultToolCallFilters();
			sortBy.value = 'startedAt';
			sortDirection.value = 'desc';
			page.value = 0;
			void load();
		},
		{ immediate: true },
	);

	onScopeDispose(stopAutoRefresh);

	return {
		data,
		loading,
		loadFailed,
		filters,
		popoverFilterCount,
		hasActiveFilters,
		sortBy,
		sortDirection,
		page,
		itemsPerPage,
		autoRefresh,
		load,
		setFilters,
		resetPopoverFilters,
		resetFilters,
		setSort,
		setPage,
	};
}
