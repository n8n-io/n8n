import type {
	SelfHealingStatusDto,
	InboxCategory,
	InboxItem,
	InboxSourceType,
	InboxState,
	ListInboxResponse,
} from '@n8n/api-types';
import { ResponseError } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { defineStore } from 'pinia';
import { computed, reactive, ref } from 'vue';

import { SHOW_INBOX_FINDINGS_PREVIEW } from './findings/inboxFindings';
import { fetchInbox, fetchInboxSummary } from './inbox.api';
import { INBOX_PAGE_LIMIT, type InboxItemChange, type InboxSectionKey } from './inbox.constants';
import { toError } from './reviews/workflowReviews.utils';
import { fetchSelfHealingStatus } from './self-healing/selfHealingResults.api';

const sourceTypes: InboxSourceType[] = [
	'workflow_review',
	'self_healing_result',
	'promotion_review',
];

type ListState = {
	items: InboxItem[];
	nextCursor: string | null;
	hasMore: boolean;
	hasLoaded: boolean;
	loading: boolean;
	loadingMore: boolean;
	error: Error | null;
	failedRequest: 'list' | 'loadMore' | null;
	partial: boolean;
};

function isSourceType(value: unknown): value is InboxSourceType {
	return (
		value === 'workflow_review' || value === 'self_healing_result' || value === 'promotion_review'
	);
}

function disabledTypesFromError(error: unknown): InboxSourceType[] {
	const types = error instanceof ResponseError ? error.meta?.disabledSources : undefined;
	return Array.isArray(types) ? types.filter(isSourceType) : [];
}

export function createInboxListSlice(
	requestPage: (cursor?: string) => Promise<ListInboxResponse>,
	onDisabledSources: (types: InboxSourceType[]) => void,
	onPage?: (page: ListInboxResponse, append: boolean) => void,
) {
	const state = reactive<ListState>({
		items: [],
		nextCursor: null,
		hasMore: false,
		hasLoaded: false,
		loading: false,
		loadingMore: false,
		error: null,
		failedRequest: null,
		partial: false,
	});
	let requestSeq = 0;
	let pageRequest: Promise<void> | null = null;

	function applyResponse(page: ListInboxResponse, append: boolean) {
		onPage?.(page, append);
		onDisabledSources(page.disabledSources);
		state.hasLoaded = true;
		state.items = append ? [...state.items, ...page.data] : page.data;
		state.nextCursor = page.nextCursor;
		state.hasMore = page.hasMore;
		state.partial = page.partial;
	}

	async function fetchList() {
		const seq = ++requestSeq;
		pageRequest = null;
		state.items = [];
		state.nextCursor = null;
		state.hasMore = false;
		state.loading = true;
		state.loadingMore = false;
		state.error = null;
		state.failedRequest = null;
		try {
			const page = await requestPage();
			if (seq === requestSeq) applyResponse(page, false);
		} catch (error) {
			if (seq !== requestSeq) return;
			onDisabledSources(disabledTypesFromError(error));
			state.error = toError(error);
			state.failedRequest = 'list';
		} finally {
			if (seq === requestSeq) state.loading = false;
		}
	}

	async function loadPage(cursor: string) {
		const seq = ++requestSeq;
		state.loadingMore = true;
		state.error = null;
		state.failedRequest = null;
		try {
			const page = await requestPage(cursor);
			if (seq === requestSeq) applyResponse(page, true);
		} catch (error) {
			if (seq !== requestSeq) return;
			onDisabledSources(disabledTypesFromError(error));
			state.error = toError(error);
			state.failedRequest = 'loadMore';
		} finally {
			if (seq === requestSeq) state.loadingMore = false;
		}
	}

	async function loadMore() {
		// A second caller waits for the page that already loads.
		if (pageRequest) return await pageRequest;
		if (state.loading || !state.hasMore || !state.nextCursor) return;
		const request = loadPage(state.nextCursor);
		pageRequest = request;
		try {
			await request;
		} finally {
			if (pageRequest === request) pageRequest = null;
		}
	}

	function removeSources(types: InboxSourceType[]) {
		state.items = state.items.filter((item) => !types.includes(item.type));
	}

	function reset() {
		requestSeq++;
		pageRequest = null;
		state.items = [];
		state.hasLoaded = false;
		state.nextCursor = null;
		state.hasMore = false;
		state.loading = false;
		state.loadingMore = false;
		state.error = null;
		state.failedRequest = null;
		state.partial = false;
	}

	return Object.assign(state, {
		fetchList,
		loadMore,
		removeSources,
		reset,
		async retry() {
			if (state.failedRequest === 'loadMore') await loadMore();
			else await fetchList();
		},
	});
}

export type InboxEmptyKind =
	| 'reviews'
	| 'reviewsAndSelfHealing'
	| 'selfHealing'
	| 'selfHealingSetup';

export const useInboxStore = defineStore('inbox', () => {
	const rootStore = useRootStore();
	const settingsStore = useSettingsStore();
	const activeTab = ref<InboxState>('open');
	const openCount = ref<number | null>(null);
	const closedCount = ref<number | null>(null);
	const disabledSources = ref<InboxSourceType[]>([]);
	// The backend has at least one source. The design preview also shows the Inbox without one.
	const backendEnabled = computed(() => settingsStore.settings.inbox?.enabled === true);
	const enabled = computed(() => backendEnabled.value || SHOW_INBOX_FINDINGS_PREVIEW);
	let summaryRequestSeq = 0;
	// Unknown until loaded. A failed request keeps it unknown, so the Inbox shows no setup prompt.
	const selfHealingStatus = ref<SelfHealingStatusDto | null>(null);
	const selfHealingStatusLoading = ref(false);
	let selfHealingStatusRequestSeq = 0;
	// Self-healing decides the copy only when it is the one source that the Inbox shows.
	const showsSelfHealingEmptyState = computed(() => {
		const disabled = disabledSources.value;
		return (
			disabled.includes('workflow_review') &&
			disabled.includes('promotion_review') &&
			!disabled.includes('self_healing_result')
		);
	});

	function removeDisabledSources(types: InboxSourceType[]) {
		if (types.length === 0) return;
		disabledSources.value = [...new Set([...disabledSources.value, ...types])];
		for (const list of Object.values(lists)) list.removeSources(types);
	}

	function reconcileSources(page: ListInboxResponse, partialSourceSet: boolean) {
		if (partialSourceSet) {
			const returnedTypes = page.data.map((item) => item.type);
			disabledSources.value = disabledSources.value.filter(
				(type) => page.disabledSources.includes(type) || !returnedTypes.includes(type),
			);
			return;
		}
		const settings = settingsStore.settings.inbox;
		const knownTypes = new Set([
			...(settings?.availableTypes ?? []),
			...(settings?.failedTypes ?? []),
			...page.data.map((item) => item.type),
		]);
		disabledSources.value = sourceTypes.filter(
			(type) =>
				!knownTypes.has(type) ||
				page.disabledSources.includes(type) ||
				(disabledSources.value.includes(type) && page.failedSources.includes(type)),
		);
	}

	function requestPage(state: InboxState, category?: InboxCategory) {
		return async (cursor?: string) =>
			await fetchInbox(rootStore.restApiContext, {
				state,
				category,
				limit: INBOX_PAGE_LIMIT,
				cursor,
			});
	}
	const lists = {
		waiting: createInboxListSlice(
			requestPage('open', 'waiting'),
			removeDisabledSources,
			reconcileSources,
		),
		// Authored does not query Assistant results, so absence says nothing about that source.
		authored: createInboxListSlice(requestPage('open', 'authored'), removeDisabledSources, (page) =>
			reconcileSources(page, true),
		),
		closed: createInboxListSlice(requestPage('closed'), removeDisabledSources, reconcileSources),
	};
	const activeSectionKeys = computed<InboxSectionKey[]>(() =>
		activeTab.value === 'closed' ? ['closed'] : ['waiting', 'authored'],
	);
	const activeLists = computed(() => activeSectionKeys.value.map((key) => lists[key]));
	const hasItems = computed(() => activeLists.value.some((list) => list.items.length > 0));
	const loading = computed(() => activeLists.value.some((list) => list.loading));
	const initialLoadFailed = computed(() =>
		activeLists.value.some((list) => list.failedRequest === 'list'),
	);
	const partial = computed(() => activeLists.value.some((list) => list.partial));
	const isEmpty = computed(() =>
		activeLists.value.every(
			(list) =>
				list.hasLoaded &&
				!list.loading &&
				!list.error &&
				!list.partial &&
				!list.hasMore &&
				list.items.length === 0,
		),
	);

	async function fetchSummary() {
		if (!backendEnabled.value) return;
		const seq = ++summaryRequestSeq;
		try {
			const summary = await fetchInboxSummary(rootStore.restApiContext);
			if (seq !== summaryRequestSeq) return;
			removeDisabledSources(summary.disabledSources);
			openCount.value = summary.counts?.open ?? null;
			closedCount.value = summary.counts?.closed ?? null;
		} catch (error) {
			if (seq !== summaryRequestSeq) return;
			removeDisabledSources(disabledTypesFromError(error));
		}
	}

	async function loadSelfHealingStatus() {
		// Only the self-healing empty state reads the status.
		if (!backendEnabled.value || !showsSelfHealingEmptyState.value) return;
		const seq = ++selfHealingStatusRequestSeq;
		selfHealingStatusLoading.value = true;
		try {
			const status = await fetchSelfHealingStatus(rootStore.restApiContext);
			if (seq === selfHealingStatusRequestSeq) selfHealingStatus.value = status;
		} catch {
			if (seq === selfHealingStatusRequestSeq) selfHealingStatus.value = null;
		} finally {
			if (seq === selfHealingStatusRequestSeq) selfHealingStatusLoading.value = false;
		}
	}

	/** Picks the empty state copy. The setup prompt shows on the Open tab only. */
	const emptyKind = computed<InboxEmptyKind>(() => {
		if (!showsSelfHealingEmptyState.value) {
			return disabledSources.value.includes('self_healing_result')
				? 'reviews'
				: 'reviewsAndSelfHealing';
		}
		const status = selfHealingStatus.value;
		// No new investigation starts, so do not promise a fix.
		if (status?.enabled === false) return 'reviews';
		return activeTab.value === 'open' && status?.isReviewer === false && status.setupProjectId
			? 'selfHealingSetup'
			: 'selfHealing';
	});
	// The Open empty state waits for the status, so its copy does not change after it renders.
	const emptyKindPending = computed(
		() =>
			activeTab.value === 'open' &&
			showsSelfHealingEmptyState.value &&
			selfHealingStatusLoading.value,
	);

	async function fetchActiveTab() {
		if (!backendEnabled.value) return;
		await Promise.all(activeLists.value.map(async (list) => await list.fetchList()));
	}

	async function refreshListAndSummary() {
		// The first page syncs promotion reviews before the summary counts them.
		await Promise.all([fetchActiveTab().then(fetchSummary), loadSelfHealingStatus()]);
	}

	function reconcileItemChange(change: InboxItemChange) {
		let previousState: InboxState | undefined;
		for (const [key, list] of Object.entries(lists)) {
			const item = list.items.find((row) => row.type === change.type && row.id === change.id);
			if (!item) continue;
			previousState ??= item.state;
			if (change.state) item.state = change.state;
			if (change.updatedAt) item.updatedAt = change.updatedAt;
			if (item.type === 'workflow_review' && change.decision) item.decision = change.decision;
			if (item.state !== (key === 'closed' ? 'closed' : 'open')) {
				list.items = list.items.filter((row) => row !== item);
			}
		}
		if (change.state !== 'closed') return;
		// A late result can arrive after a summary that already counts it.
		// Count only a row that closes now. Without a row, ask the server.
		if (previousState === 'open') {
			if (openCount.value !== null) openCount.value = Math.max(0, openCount.value - 1);
			if (closedCount.value !== null) closedCount.value++;
		} else if (!previousState) {
			void fetchSummary();
		}
	}

	async function setActiveTab(tab: InboxState) {
		if (activeTab.value === tab) return;
		activeTab.value = tab;
		await fetchActiveTab();
	}

	function reset() {
		resetLists();
		openCount.value = null;
		closedCount.value = null;
	}

	function resetLists() {
		summaryRequestSeq++;
		selfHealingStatusRequestSeq++;
		selfHealingStatus.value = null;
		selfHealingStatusLoading.value = false;
		for (const list of Object.values(lists)) list.reset();
		const settings = settingsStore.settings.inbox;
		const available = [...(settings?.availableTypes ?? []), ...(settings?.failedTypes ?? [])];
		disabledSources.value = sourceTypes.filter((type) => !available.includes(type));
	}

	return {
		lists,
		activeTab,
		activeSectionKeys,
		activeLists,
		hasItems,
		loading,
		initialLoadFailed,
		partial,
		isEmpty,
		enabled,
		backendEnabled,
		openCount,
		closedCount,
		disabledSources,
		selfHealingStatus,
		emptyKind,
		emptyKindPending,
		fetchSummary,
		fetchActiveTab,
		refreshListAndSummary,
		reconcileItemChange,
		setActiveTab,
		resetLists,
		reset,
	};
});
