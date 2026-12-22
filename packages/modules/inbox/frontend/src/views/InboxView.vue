<script lang="ts" setup>
import type { InboxItem } from '@n8n/api-types';
import { useDocumentTitle } from '@n8n/composables/useDocumentTitle';
import {
	N8nButton,
	N8nIconButton,
	N8nResizeWrapper,
	N8nText,
	useResizablePanel,
} from '@n8n/design-system';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { storeToRefs } from 'pinia';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter, type LocationQuery } from 'vue-router';

import InboxEmptyState from '../components/InboxEmptyState.vue';
import InboxList from '../components/InboxList.vue';
import InboxFilters from '../findings/InboxFilters.vue';
import InboxFindingDetail from '../findings/InboxFindingDetail.vue';
import InboxPreferencesDialog from '../findings/InboxPreferencesDialog.vue';
import {
	FINDING_QUERY,
	PROJECT_FILTER_QUERY,
	SOURCE_FILTER_QUERY,
	isFinding,
	openGroupOf,
	type InboxListEntry,
} from '../findings/inboxFindings';
import { useInboxFindingsPreview } from '../findings/useInboxFindingsPreview';
import { INBOX_VIEW, type InboxItemChange } from '../inbox.constants';
import { inboxItemLocation, isInboxRoute, selectionFromRoute } from '../inbox.routes';
import { useInboxStore } from '../inbox.store';
import WorkflowReviewDetail from '../reviews/WorkflowReviewDetail.vue';
import PromotionReviewDetail from '../promotions/PromotionReviewDetail.vue';
import SelfHealingResultDetail from '../self-healing/SelfHealingResultDetail.vue';

const store = useInboxStore();
const settingsStore = useSettingsStore();
const { activeTab, openCount, closedCount } = storeToRefs(store);
const preview = useInboxFindingsPreview();
const realSections = computed(() =>
	store.activeSectionKeys.map((key) => ({ key, ...store.lists[key] })),
);
const activeItems = computed(() => realSections.value.flatMap((section) => section.items));
// DESIGN PREVIEW: mock items join the first section of the tab, newest first, and both filters apply.
const sections = computed(() => {
	if (!preview.enabled) return realSections.value;
	const state = activeTab.value;
	const findings = preview.findings.value.filter((finding) => finding.state === state);
	const shown = (items: InboxListEntry[]) =>
		items.filter(preview.matches).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
	const mapped = realSections.value.map((section, index) => ({
		...section,
		items: shown(index === 0 ? [...findings, ...section.items] : section.items),
	}));
	if (state !== 'open' || !mapped[0]) return mapped;
	// The open tab splits its first section into "Needs you" and "For your info".
	const [first, ...rest] = mapped;
	const needs = {
		...first,
		group: 'needs' as const,
		items: first.items.filter((item) => openGroupOf(item) === 'needs'),
	};
	const info = {
		...first,
		group: 'info' as const,
		items: first.items.filter((item) => openGroupOf(item) === 'info'),
		hasMore: false,
		loadingMore: false,
		error: null,
		failedRequest: null,
		partial: false,
	};
	return [needs, info, ...rest];
});
const shownItems = computed(() => sections.value.flatMap((section) => section.items));
const filterOptions = computed(() =>
	preview.filterOptions([
		...preview.findings.value,
		...Object.values(store.lists).flatMap((list) => list.items),
	]),
);
const hasFilter = computed(() => !!preview.projectFilter.value || !!preview.sourceFilter.value);
const shownOpenCount = computed(() => {
	if (!preview.enabled) return openCount.value;
	const open = preview.findings.value.filter((finding) => finding.state === 'open').length;
	return (openCount.value ?? 0) + open;
});
const preferencesOpen = ref(false);
const selectedFinding = computed(() =>
	preview.findings.value.find(({ id }) => id === preview.selectedFindingId.value),
);
const route = useRoute();
const router = useRouter();
const i18n = useI18n();
const documentTitle = useDocumentTitle({ releaseChannel: settingsStore.settings.releaseChannel });
documentTitle.set(i18n.baseText('inbox.title'));

const contentRef = ref<HTMLElement | null>(null);
const sidebarResizer = useResizablePanel({
	container: contentRef,
	width: {
		localStorageKey: 'N8N_WORKFLOW_REVIEW_SIDEBAR_WIDTH',
		defaultSize: (size) => Math.min(Math.max(size * 0.25, 240), 400),
		minSize: 240,
		maxSize: (size) => Math.min(size * 0.5, 640),
		snap: true,
	},
});
const sidebarWidth = sidebarResizer.width;
const selection = computed(() => selectionFromRoute(route));
const selectedKey = computed(() => {
	if (selectedFinding.value) return `finding:${selectedFinding.value.id}`;
	return selection.value ? `${selection.value.type}:${selection.value.id}` : null;
});
const selectedListItem = computed(() =>
	Object.values(store.lists)
		.flatMap((list) => list.items)
		.find((item) => `${item.type}:${item.id}` === selectedKey.value),
);
const selectedReviewItem = computed(() =>
	selectedListItem.value?.type === 'workflow_review' ? selectedListItem.value : undefined,
);
const selectedPromotionItem = computed(() =>
	selectedListItem.value?.type === 'promotion_review' ? selectedListItem.value : undefined,
);
const detailTab = computed(() => (route.query.tab === 'changes' ? 'changes' : 'activity'));
let isMounted = false;

function isOnInbox() {
	return isInboxRoute(router.currentRoute.value);
}

function isActive() {
	return isMounted && isOnInbox();
}

function isSelectedReview(id: string) {
	const selected = selectionFromRoute(router.currentRoute.value);
	return selected?.type === 'workflow_review' && selected.id === id;
}

function isSelectedResult(id: string) {
	const selected = selectionFromRoute(router.currentRoute.value);
	return selected?.type === 'self_healing_result' && selected.id === id;
}

// Reset on entry. A layout-swap copy can unmount after the next view has mounted.
store.resetLists();
store.activeTab = route.query.state === 'closed' ? 'closed' : 'open';

watch(
	() => route.query.state,
	(state) => {
		if (isOnInbox()) void store.setActiveTab(state === 'closed' ? 'closed' : 'open');
	},
);
watch(
	[selection, () => store.disabledSources],
	([item, types]) => {
		if (item && types.includes(item.type)) onClearSelection();
	},
	{ immediate: true },
);

// Select the first item once per tab visit: on entry, and when the user switches tabs.
// An existing selection always stays. This includes a deep link and an item from the other tab.
// The value is the tab the selection is for, so a load of the previous tab does not use it up.
let autoSelectTab: 'open' | 'closed' | null = activeTab.value;
// A failed load does not count, so the first-item selection waits for a successful retry.
const activeTabLoaded = computed(
	() =>
		!store.backendEnabled ||
		(!store.loading &&
			!store.initialLoadFailed &&
			store.activeLists.every((list) => list.hasLoaded)),
);
watch(
	[activeTabLoaded, activeTab],
	([loaded, tab]) => {
		if (!loaded || autoSelectTab !== tab || !isOnInbox()) return;
		autoSelectTab = null;
		if (!selection.value && !selectedFinding.value && shownItems.value[0]) {
			onSelect(shownItems.value[0]);
		}
	},
	{ flush: 'post' },
);

function onSelect(item: InboxListEntry) {
	if (isFinding(item)) {
		const query: LocationQuery = { ...route.query, [FINDING_QUERY]: item.id };
		for (const key of ['projectId', 'workflowId', 'tab']) delete query[key];
		void router.replace({ name: INBOX_VIEW, query });
		return;
	}
	const location = inboxItemLocation(item, route);
	if (typeof location === 'object' && 'query' in location && location.query) {
		delete location.query[FINDING_QUERY];
	}
	void router.replace(location);
}
function onCloseFinding(id: string) {
	const items = shownItems.value;
	const index = items.findIndex((item) => isFinding(item) && item.id === id);
	preview.close(id);
	const next = items[index + 1] ?? items[index - 1];
	if (next) onSelect(next);
	else onClearSelection();
}
function onClearSelection() {
	if (!isOnInbox()) return;
	const query = { ...route.query };
	for (const key of ['projectId', 'workflowId', FINDING_QUERY]) delete query[key];
	void router.replace({ name: INBOX_VIEW, query });
}
function onUserClearSelection() {
	// An explicit clear also cancels a selection that still waits for the list or for a page.
	autoSelectTab = null;
	nextPageSelection++;
	onClearSelection();
}
function onActiveTabChange(tab: 'open' | 'closed') {
	autoSelectTab = tab;
	const query = { ...route.query };
	if (tab === 'closed') query.state = tab;
	else delete query.state;
	void router.replace({ query });
}
function onDetailTabChange(tab: 'activity' | 'changes') {
	if (!isOnInbox()) return;
	const query = { ...route.query };
	if (tab === 'changes') query.tab = tab;
	else delete query.tab;
	void router.replace({ query });
}
function nextItemAfter(change: InboxItemChange) {
	const items = activeItems.value;
	const index = items.findIndex(({ type, id }) => type === change.type && id === change.id);
	// A deep link can open an item that is not in the loaded rows.
	if (index === -1) return items[0];
	return items[index + 1] ?? items[index - 1];
}

function onItemChange(change: InboxItemChange) {
	if (!change.state && !isActive()) return;
	// Read the neighbor before the closed row leaves the list.
	const next = change.advance ? nextItemAfter(change) : undefined;
	// A successful decision still updates shared state after this view unmounts.
	store.reconcileItemChange(change);
	if (!isOnInbox()) return;
	// Closed can load before the decision commits, so it can miss the review.
	if (!change.state || (change.state === 'closed' && activeTab.value === 'closed')) {
		void store.fetchActiveTab();
	}
	const currentRoute = router.currentRoute.value;
	const selected = selectionFromRoute(currentRoute);
	const closesSelectedOpenItem =
		change.state === 'closed' &&
		activeTab.value !== 'closed' &&
		selected?.type === change.type &&
		selected.id === change.id;
	if (!closesSelectedOpenItem) return;
	if (!change.advance) {
		// The item keeps its selection and moves to the Closed tab.
		void router.replace({ query: { ...currentRoute.query, state: 'closed' } });
	} else if (store.lists.waiting.items.length === 0 && store.lists.waiting.hasMore) {
		onClearSelection();
		void selectFromNextWaitingPage(change, next);
	} else if (next) {
		onSelect(next);
	} else {
		onClearSelection();
	}
}

// Only the latest close selects from the next page. An explicit clear cancels it.
let nextPageSelection = 0;
// Assistant fixes arrive in Waiting, so its next page comes before a row in Authored.
async function selectFromNextWaitingPage(closed: InboxItemChange, fallback?: InboxItem) {
	const { waiting } = store.lists;
	const request = ++nextPageSelection;
	await waiting.loadMore();
	if (request !== nextPageSelection || !isActive() || activeTab.value !== 'open') return;
	// A selection the user made while the page loaded wins.
	const selected = selectionFromRoute(router.currentRoute.value);
	if (selected && (selected.type !== closed.type || selected.id !== closed.id)) return;
	const next = waiting.items[0] ?? fallback;
	if (next) onSelect(next);
}

watch(
	() => store.enabled,
	(enabled) => {
		if (!enabled && isMounted && isOnInbox()) void router.replace({ name: VIEWS.HOMEPAGE });
	},
);
onMounted(() => {
	isMounted = true;
	void store.refreshListAndSummary();
});
onBeforeUnmount(() => {
	isMounted = false;
});
</script>

<template>
	<div :class="$style.layout" data-test-id="inbox-view">
		<main ref="contentRef" :class="$style.content">
			<N8nResizeWrapper
				:class="$style.sidebarResizer"
				:style="{ width: `${sidebarWidth}px` }"
				:resizer="sidebarResizer"
				:supported-directions="['right']"
			>
				<InboxList
					:class="$style.sidebar"
					:sections="sections"
					:active-tab="activeTab"
					:selected-key="selectedKey"
					:open-count="shownOpenCount"
					:closed-count="closedCount"
					@select="onSelect"
					@clear="onUserClearSelection"
					@update:active-tab="onActiveTabChange"
					@load-more="(section) => store.lists[section].loadMore()"
					@retry="(section) => store.lists[section].retry()"
					@refresh-section="(section) => store.lists[section].fetchList()"
					@retry-active-tab="store.fetchActiveTab()"
				>
					<template v-if="preview.enabled" #title-actions>
						<N8nIconButton
							icon="settings"
							variant="ghost"
							size="small"
							:title="i18n.baseText('inbox.findings.preferences.open')"
							:aria-label="i18n.baseText('inbox.findings.preferences.open')"
							data-test-id="inbox-preferences-open"
							@click="preferencesOpen = true"
						/>
					</template>
					<template v-if="preview.enabled" #filters>
						<InboxFilters
							:projects="filterOptions.projects"
							:sources="filterOptions.sources"
							:project="preview.projectFilter.value"
							:source="preview.sourceFilter.value"
							@update:project="preview.setFilter(PROJECT_FILTER_QUERY, $event)"
							@update:source="preview.setFilter(SOURCE_FILTER_QUERY, $event)"
						/>
					</template>
					<template v-if="preview.enabled && hasFilter" #empty>
						<div :class="$style.filterEmpty" data-test-id="inbox-filter-empty">
							<N8nText size="small" color="text-light">{{
								i18n.baseText('inbox.findings.filter.empty')
							}}</N8nText>
							<N8nButton
								variant="ghost"
								size="small"
								:label="i18n.baseText('inbox.findings.filter.clear')"
								@click="preview.clearFilters"
							/>
						</div>
					</template>
				</InboxList>
			</N8nResizeWrapper>
			<div :class="$style.main">
				<InboxFindingDetail
					v-if="selectedFinding"
					:key="selectedFinding.id"
					:finding="selectedFinding"
					@close="onCloseFinding"
				/>
				<WorkflowReviewDetail
					v-else-if="
						selection?.type === 'workflow_review' && !store.disabledSources.includes(selection.type)
					"
					:review-id="selection.id"
					:list-item="selectedReviewItem"
					:tab="detailTab"
					:on-item-change="onItemChange"
					:is-active="isActive"
					:is-selected="isSelectedReview"
					@update:tab="onDetailTabChange"
				>
					<InboxEmptyState />
				</WorkflowReviewDetail>
				<PromotionReviewDetail
					v-else-if="selectedPromotionItem && !store.disabledSources.includes('promotion_review')"
					:item="selectedPromotionItem"
					:on-item-change="onItemChange"
				/>
				<SelfHealingResultDetail
					v-else-if="
						selection?.type === 'self_healing_result' &&
						!store.disabledSources.includes(selection.type)
					"
					:selection="selection"
					:tab="detailTab"
					:on-item-change="onItemChange"
					:is-selected="isSelectedResult"
					@update:tab="onDetailTabChange"
				/>
				<template v-else>
					<div :class="$style.columnTitle" />
					<div :class="$style.mainBody">
						<InboxEmptyState />
					</div>
				</template>
			</div>
		</main>
		<InboxPreferencesDialog v-if="preview.enabled" v-model:open="preferencesOpen" />
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/breakpoints';

.layout {
	display: flex;
	flex-direction: column;
	width: 100%;
	height: 100%;
	padding-inline: var(--spacing--md);
	box-sizing: border-box;
}

.content {
	--review-callout--max-width: 34rem;
	--review-activity--max-width: 45rem;
	/* Keep the existing Reviews tab alignment at every root font size. */
	--review-tab-bar--indicator-overhang: 15px;
	display: flex;
	width: 100%;
	min-height: 0;
	height: 100%;
	overflow: hidden;
}
.sidebarResizer {
	flex: 0 0 auto;
}
.main {
	display: flex;
	flex: 1;
	flex-direction: column;
	min-width: 0;
	min-height: 0;
	overflow: hidden;
	padding: 0 0 var(--spacing--md) var(--spacing--md);
}
.sidebar,
.main {
	padding-top: var(--spacing--lg);

	@include breakpoints.breakpoint('sm-and-down') {
		padding-top: var(--spacing--sm);
	}
}
.columnTitle {
	min-height: var(--spacing--2xl);
	padding-bottom: var(--spacing--sm);
}
.filterEmpty {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--spacing--2xs);
	padding: var(--spacing--xs) var(--spacing--2xs);
}
.mainBody {
	flex: 1;
	min-height: 0;
	overflow: auto;
}
</style>
