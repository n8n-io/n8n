<script setup lang="ts">
import type { ComponentPublicInstance } from 'vue';
import { computed, ref, watch } from 'vue';
import type { RouteLocationNormalizedLoaded } from 'vue-router';
import { useRoute, useRouter } from 'vue-router';
import WorkflowExecutionsCard from './WorkflowExecutionsCard.vue';
import WorkflowExecutionsInfoAccordion from './WorkflowExecutionsInfoAccordion.vue';
import WorkflowExecutionsLastRunInfo from './WorkflowExecutionsLastRunInfo.vue';
import WorkflowExecutionsSelfHealingPrompt from './WorkflowExecutionsSelfHealingPrompt.vue';
import ExecutionsFilter from '../ExecutionsFilter.vue';
import { VIEWS } from '@n8n/frontend-constants/views';
import type { ExecutionSummary } from 'n8n-workflow';
import { useExecutionsStore } from '../../executions.store';
import type { IWorkflowDb } from '@/Interface';
import type { ExecutionFilterType } from '../../executions.types';
import { isComponentPublicInstance } from '@/app/utils/typeGuards';
import { getResourcePermissions } from '@n8n/permissions';
import { useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import ConcurrentExecutionsHeader from '../ConcurrentExecutionsHeader.vue';
import ExecutionStopAllText from '../ExecutionStopAllText.vue';
import { usePageRedirectionHelper } from '@/app/composables/usePageRedirectionHelper';
import { useIntersectionObserver } from '@/app/composables/useIntersectionObserver';
import { useSelfHealingStatus } from '@/features/shared/selfHealing/useSelfHealingStatus';
import { isFailedExecutionStatus } from '@/features/execution/executions/executions.utils';

import { N8nCallout, N8nSwitch, N8nText } from '@n8n/design-system';
import { N8nLoading } from '@n8n/design-system/legacy';
type AutoScrollDeps = { activeExecutionSet: boolean; cardsMounted: boolean; scroll: boolean };

const props = defineProps<{
	workflow?: IWorkflowDb;
	executions: ExecutionSummary[];
	loading: boolean;
	loadingMore: boolean;
	hasMore: boolean;
	temporaryExecution?: ExecutionSummary;
}>();

const emit = defineEmits<{
	retryExecution: [payload: { execution: ExecutionSummary; command: string }];
	loadMore: [amount: number];
	filterUpdated: [filter: ExecutionFilterType];
	'update:autoRefresh': [boolean];
	'execution:stopMany': [];
}>();

const route = useRoute();
const router = useRouter();
const i18n = useI18n();

const executionsStore = useExecutionsStore();
const settingsStore = useSettingsStore();
const pageRedirectionHelper = usePageRedirectionHelper();
const { fetchExecutionStatuses } = useSelfHealingStatus();

const autoScrollDeps = ref<AutoScrollDeps>({
	activeExecutionSet: false,
	cardsMounted: false,
	scroll: true,
});
const currentWorkflowExecutionsCardRefs = ref<Record<string, ComponentPublicInstance>>({});
const executionListRef = ref<HTMLElement | null>(null);
const loadMoreSentinel = ref<HTMLElement | null>(null);

const { observe: observeForLoadMore } = useIntersectionObserver({
	root: executionListRef,
	threshold: 0.01,
	onIntersect: () => emit('loadMore', 20),
});

// Re-attach the observer whenever the items array grows or hasMore/loadingMore flips.
// This handles tall screens where the sentinel may already be visible and the previous
// observer has disconnected itself after firing once.
watch(
	[loadMoreSentinel, () => props.hasMore, () => props.loadingMore, () => props.executions.length],
	([sentinel, hasMore, loadingMore]) => {
		if (sentinel && hasMore && !loadingMore) {
			observeForLoadMore(sentinel);
		}
	},
	{ immediate: true, flush: 'post' },
);

// Fixes exist only for failed executions, so only their statuses are fetched.
const failedExecutionIds = computed(() =>
	[props.temporaryExecution, ...props.executions]
		.filter((execution): execution is ExecutionSummary =>
			execution ? isFailedExecutionStatus(execution.status) : false,
		)
		.map(({ id }) => id),
);

watch(
	() => failedExecutionIds.value.join(),
	(ids) => {
		if (ids) void fetchExecutionStatuses(ids.split(','));
	},
	{ immediate: true },
);

const workflowPermissions = computed(() => getResourcePermissions(props.workflow?.scopes).workflow);

// In 'queue' mode concurrency control is applied per worker and returning a global count
// of concurrent executions would not be meaningful/helpful.
const showConcurrencyHeader = computed(
	() => settingsStore.isConcurrencyEnabled && !settingsStore.isQueueModeEnabled,
);

watch(
	() => route,
	(to: RouteLocationNormalizedLoaded, from: RouteLocationNormalizedLoaded) => {
		if (from.name === VIEWS.EXECUTION_PREVIEW && to.name === VIEWS.EXECUTION_HOME) {
			// Skip parent route when navigating through executions with back button
			router.go(-1);
		}
	},
);

watch(
	() => executionsStore.activeExecution,
	(newValue: ExecutionSummary | null, oldValue: ExecutionSummary | null) => {
		if (newValue && newValue.id !== oldValue?.id) {
			autoScrollDeps.value.activeExecutionSet = true;
		}
	},
);

watch(
	autoScrollDeps,
	(updatedDeps: AutoScrollDeps) => {
		if (Object.values(updatedDeps).every(Boolean)) {
			scrollToActiveCard();
		}
	},
	{ deep: true },
);

function addCurrentWorkflowExecutionsCardRef(
	comp: Element | ComponentPublicInstance | null,
	id?: string,
) {
	if (comp && isComponentPublicInstance(comp) && id) {
		currentWorkflowExecutionsCardRefs.value[id] = comp;
	}
}

function onItemMounted(id: string): void {
	if (executionsStore.activeExecution?.id === id) {
		autoScrollDeps.value.activeExecutionSet = true;
		autoScrollDeps.value.cardsMounted = true;
	}
}

function onRetryExecution(payload: { execution: ExecutionSummary; command: string }) {
	emit('retryExecution', payload);
}

function onFilterChanged(filter: ExecutionFilterType) {
	autoScrollDeps.value.activeExecutionSet = false;
	autoScrollDeps.value.cardsMounted = false;
	autoScrollDeps.value.scroll = true;
	emit('filterUpdated', filter);
}

function onAutoRefreshChange(enabled: boolean) {
	emit('update:autoRefresh', enabled);
}

function scrollToActiveCard(): void {
	if (
		executionListRef.value &&
		executionsStore.activeExecution &&
		currentWorkflowExecutionsCardRefs.value[executionsStore.activeExecution.id]
	) {
		const cardElement =
			currentWorkflowExecutionsCardRefs.value[executionsStore.activeExecution.id].$el;
		const cardRect = cardElement.getBoundingClientRect();
		const LIST_HEADER_OFFSET = 200;
		if (cardRect.top > executionListRef.value.offsetHeight) {
			autoScrollDeps.value.scroll = false;
			executionListRef.value.scrollTo({
				top: cardRect.top - LIST_HEADER_OFFSET,
				behavior: 'smooth',
			});
		}
	}
}

const goToUpgrade = () => {
	void pageRedirectionHelper.goToUpgrade('concurrency', 'upgrade-concurrency');
};
</script>

<template>
	<div :class="['executions-sidebar', $style.container]" data-test-id="executions-sidebar">
		<div :class="$style.heading">
			<div :class="$style.title">
				<N8nText tag="h2" step="md" color="text-dark">
					{{ i18n.baseText('generic.executions') }}
				</N8nText>
				<WorkflowExecutionsLastRunInfo />
			</div>

			<ConcurrentExecutionsHeader
				v-if="showConcurrencyHeader"
				:running-executions-count="executionsStore.concurrentExecutionsCount"
				:concurrency-cap="settingsStore.concurrency"
				:is-cloud-deployment="settingsStore.isCloudDeployment"
				:executions="props.executions"
				:is-initial-load="!executionsStore.initialLoadComplete"
				@go-to-upgrade="goToUpgrade"
			/>
			<ExecutionStopAllText :executions="props.executions" />
		</div>
		<div :class="$style.controls">
			<N8nSwitch
				v-model="executionsStore.autoRefresh"
				data-test-id="auto-refresh-switch"
				:label="i18n.baseText('executionsList.autoRefresh')"
				@update:model-value="onAutoRefreshChange"
			/>
			<ExecutionsFilter
				:initial-filters="executionsStore.filters"
				popover-side="right"
				popover-align="start"
				:workflow-id="props.workflow?.id"
				@filter-changed="onFilterChanged"
			/>
		</div>
		<N8nCallout
			v-if="executionsStore.filtersExcludeEngineV2"
			:class="$style.filterNote"
			theme="info"
			role="status"
		>
			{{ i18n.baseText('executionsFilter.engine.v2Excluded') }}
		</N8nCallout>
		<WorkflowExecutionsSelfHealingPrompt
			v-if="workflow && failedExecutionIds.length > 0"
			:workflow="workflow"
		/>
		<div
			ref="executionListRef"
			:class="$style.executionList"
			data-test-id="current-executions-list"
		>
			<div v-if="loading" class="mr-l">
				<N8nLoading variant="rect" />
			</div>
			<div
				v-if="!loading && executions.length === 0"
				:class="$style.noResultsContainer"
				data-test-id="execution-list-empty"
			>
				<N8nText color="text-base" size="medium" align="center">
					{{ i18n.baseText('executionsLandingPage.noResults') }}
				</N8nText>
			</div>
			<WorkflowExecutionsCard
				v-else-if="temporaryExecution"
				:ref="(el) => addCurrentWorkflowExecutionsCardRef(el, temporaryExecution?.id)"
				:execution="temporaryExecution"
				:data-test-id="`execution-details-${temporaryExecution.id}`"
				:show-gap="true"
				:workflow-permissions="workflowPermissions"
				@retry-execution="onRetryExecution"
			/>
			<TransitionGroup name="executions-list">
				<WorkflowExecutionsCard
					v-for="execution in executions"
					:key="execution.id"
					:ref="(el) => addCurrentWorkflowExecutionsCardRef(el, execution.id)"
					:execution="execution"
					:workflow-permissions="workflowPermissions"
					:data-test-id="`execution-details-${execution.id}`"
					@retry-execution="onRetryExecution"
					@mounted="onItemMounted"
				/>
			</TransitionGroup>
			<div
				v-if="executions.length && hasMore"
				ref="loadMoreSentinel"
				:class="$style.loadMoreSentinel"
				aria-hidden="true"
				data-test-id="executions-load-more-sentinel"
			/>
			<div v-if="loadingMore" class="mr-m">
				<N8nLoading variant="p" :rows="1" />
			</div>
		</div>
		<div :class="$style.infoAccordion">
			<WorkflowExecutionsInfoAccordion :initially-expanded="false" />
		</div>
	</div>
</template>

<style module lang="scss">
.container {
	flex: 310px 0 0;
	background-color: var(--color--background--light-3);
	border-right: var(--border);
	padding: var(--spacing--lg) 0 var(--spacing--lg) var(--spacing--lg);
	z-index: 1;
	display: flex;
	flex-direction: column;
	overflow: hidden;
	position: relative;
}

.heading {
	display: flex;
	justify-content: space-between;
	align-items: center;
	padding-right: var(--spacing--md);
}

.title {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
}

.controls {
	display: flex;
	align-items: center;
	justify-content: space-between;
	padding-top: var(--spacing--sm);
	padding-right: var(--spacing--md);
}

.filterNote {
	margin-block: var(--spacing--2xs) var(--spacing--xs);
	margin-inline: 0 var(--spacing--md);
}

.executionList {
	flex: 1;
	overflow: auto;
	margin-bottom: var(--spacing--md);
	background-color: var(--color--background--light-3) !important;

	// Scrolling fader
	&::before {
		position: absolute;
		display: block;
		width: 270px;
		height: 6px;
		background: linear-gradient(to bottom, rgba(251, 251, 251, 1) 0%, rgba(251, 251, 251, 0) 100%);
		z-index: 999;
	}

	// Lower first execution card so fader is not visible when not scrolled
	& > div:first-child:not(.noResultsContainer) {
		margin-top: 3px;
	}
}

.infoAccordion {
	position: absolute;
	bottom: 0;
	margin-left: calc(-1 * var(--spacing--lg));
	border-top: var(--border);
	width: 100%;

	& > div {
		width: 100%;
		background-color: var(--color--background--light-2);
		margin-top: 0 !important;
	}
}

.noResultsContainer {
	width: 100%;
	height: 100%;
	display: flex;
	align-items: center;
	justify-content: center;
	text-align: center;
}

.loadMoreSentinel {
	height: 1px;
	width: 100%;
}
</style>

<style lang="scss" scoped>
.executions-sidebar {
	:deep(.el-skeleton__item) {
		height: 60px;
		border-radius: 0;
	}
}
</style>
