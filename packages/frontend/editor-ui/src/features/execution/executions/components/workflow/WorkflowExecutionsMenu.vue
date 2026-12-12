<script setup lang="ts">
import { getDebounceTime } from '@n8n/composables/useDebounce';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import {
	N8nButton,
	N8nDropdownMenu,
	N8nIcon,
	N8nIconButton,
	N8nSpinner,
	N8nText,
	N8nTooltip,
	N8nVisuallyHidden,
	type DropdownMenuItemProps,
	type IconColor,
	type IconName,
} from '@n8n/design-system';
import { DEBOUNCE_TIME } from '@n8n/frontend-constants/durations';
import { useI18n } from '@n8n/i18n';
import type { PermissionsRecord } from '@n8n/permissions';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { useEventListener, useIntersectionObserver } from '@vueuse/core';
import type { AnnotationVote, ExecutionStatus } from 'n8n-workflow';
import { computed, onMounted, ref, useCssModule, useId, useTemplateRef, watch } from 'vue';
import { useToast } from '@n8n/composables/useToast';

import { createWorkflowDocumentId } from '@/app/stores/workflowDocument.store';
import { useWorkflowExecutionStateStore } from '@/app/stores/workflowExecutionState.store';
import ExecutionsTime from '@/features/execution/executions/components/ExecutionsTime.vue';
import {
	useExecutionHelpers,
	type IExecutionUIData,
} from '@/features/execution/executions/composables/useExecutionHelpers';
import { useWorkflowExecutionsList } from '@/features/execution/executions/composables/useWorkflowExecutionsList';
import { useExecutionsStore } from '@/features/execution/executions/executions.store';
import type {
	ExecutionRetryMode,
	ExecutionSummaryWithScopes,
} from '@/features/execution/executions/executions.types';
import ExecutionPreviewDialog from './ExecutionPreviewDialog.vue';
import { parseExecutionsSearch, type StatusSearchOption } from './workflowExecutionsSearch';

const POLLING_INTERVAL_MS = 4000;
const SHOW_MORE_ITEM_ID = 'show-more';

const STATUS_ICONS: Record<
	Exclude<ExecutionStatus, 'running'>,
	{ icon: IconName; color?: IconColor }
> = {
	crashed: { icon: 'circle-x', color: 'danger' },
	error: { icon: 'circle-x', color: 'danger' },
	waiting: { icon: 'hourglass' },
	success: { icon: 'circle-check', color: 'success' },
	new: { icon: 'circle' },
	unknown: { icon: 'circle-help' },
	canceled: { icon: 'ban' },
};

type ExecutionItemData = {
	execution: ExecutionSummaryWithScopes;
	ui: IExecutionUIData;
	statusIcon?: { icon: IconName; color?: IconColor };
	retriable: boolean;
};

const props = defineProps<{
	workflowId: string;
	workflowPermissions: PermissionsRecord['workflow'];
	executionPermissions: PermissionsRecord['execution'];
}>();

const $style = useCssModule();
const i18n = useI18n();
const telemetry = useTelemetry();
const executionHelpers = useExecutionHelpers();
const list = useWorkflowExecutionsList(() => props.workflowId);
const executionsStore = useExecutionsStore();
const toast = useToast();
const retryDisabledReasonId = useId();
const retryDisabledReason = computed(() => i18n.baseText('workflowExecutionsMenu.retryDisabled'));

const isOpen = ref(false);
const hasExecutions = ref(false);
const hasNoSearchMatch = ref(false);
const showMoreSentinel = useTemplateRef<HTMLElement>('showMoreSentinel');

const executions = computed(() => {
	const completed = list.completedExecutions.value;
	return [
		...list.currentExecutions.value,
		...completed.filter((execution) => execution.status === 'waiting'),
		...completed.filter((execution) => execution.status !== 'waiting'),
	];
});

const items = computed<Array<DropdownMenuItemProps<string, ExecutionItemData>>>(() => {
	if (hasNoSearchMatch.value) return [];

	return [
		...executions.value.map((execution) => {
			const ui = executionHelpers.getUIDetails(execution);
			return {
				id: execution.id,
				label: ui.startTime,
				data: {
					execution,
					ui,
					statusIcon: execution.status === 'running' ? undefined : STATUS_ICONS[execution.status],
					retriable: executionHelpers.isExecutionRetriable(execution),
				},
				testId: 'workflow-executions-menu-item',
				class: $style.item,
				// Selecting a row opens the preview dialog, which takes the focus.
				suppressCloseAutoFocus: true,
			};
		}),
		...(list.hasMore.value
			? [
					{
						id: SHOW_MORE_ITEM_ID,
						label: i18n.baseText('workflowExecutionsMenu.showMore'),
						keepOpen: true,
						divided: true,
						testId: 'workflow-executions-menu-show-more',
						class: $style.item,
					},
				]
			: []),
	];
});

const emptyText = computed(() =>
	list.error.value
		? i18n.baseText('workflowExecutionsMenu.loadError')
		: i18n.baseText('workflowExecutionsMenu.empty'),
);

const retryItems = computed<Array<DropdownMenuItemProps<ExecutionRetryMode>>>(() => [
	{
		id: 'current-workflow',
		label: i18n.baseText('executionsList.retryWithCurrentVersion'),
	},
	{
		id: 'original-workflow',
		label: i18n.baseText('executionsList.retryWithOriginalVersion'),
	},
]);

const statusSearchOptions = computed<StatusSearchOption[]>(() => [
	{
		statuses: ['success'],
		terms: [i18n.baseText('executionsList.succeeded'), i18n.baseText('executionsList.success')],
	},
	{ statuses: ['error', 'crashed'], terms: [i18n.baseText('executionsList.error')] },
	{ statuses: ['running'], terms: [i18n.baseText('executionsList.running')] },
	{ statuses: ['waiting'], terms: [i18n.baseText('executionsList.waiting')] },
	{ statuses: ['new'], terms: [i18n.baseText('executionsList.new')] },
	{ statuses: ['canceled'], terms: [i18n.baseText('executionsList.canceled')] },
]);

watch([() => executions.value.length, list.isLoading], ([count, isLoading]) => {
	if (isLoading) return;
	if (count > 0) {
		hasExecutions.value = true;
		return;
	}
	if (Object.keys(list.filter.value).length > 0) return;
	hasExecutions.value = false;
	if (isOpen.value) onOpenChange(false);
});

onMounted(() => {
	void list.load();
});

useEventListener(window, 'focus', () => {
	if (!isOpen.value) void list.refresh();
});

const executionState = computed(() =>
	useWorkflowExecutionStateStore(createWorkflowDocumentId(props.workflowId)),
);

watch(
	() => executionState.value.activeExecutionId,
	(activeExecutionId) => {
		if (activeExecutionId !== null) void list.refresh();
	},
);

useIntersectionObserver(showMoreSentinel, ([entry]) => {
	if (entry?.isIntersecting) void list.loadMore();
});

function onOpenChange(open: boolean) {
	isOpen.value = open;

	if (!open) {
		// The preview dialog keeps polling, so its running execution updates.
		if (!isPreviewOpen.value) list.stopPolling();
		return;
	}

	telemetry.track(TELEMETRY_EVENT.WORKFLOW.USER_OPENED_WORKFLOW_EXECUTIONS_MENU, {
		workflow_id: props.workflowId,
		execution_count: executions.value.length,
	});
	void list.refresh();
	list.startPolling(POLLING_INTERVAL_MS);
}

function onSearch(term: string) {
	const filter = parseExecutionsSearch(term, {
		statusOptions: statusSearchOptions.value,
		dateKeywords: {
			today: i18n.baseText('userActivity.today'),
			yesterday: i18n.baseText('userActivity.yesterday'),
		},
	});

	hasNoSearchMatch.value = filter === undefined;
	if (filter) void list.setFilter(filter);
}

const { previewExecution } = list;
const isPreviewOpen = computed({
	get: () => previewExecution.value !== undefined,
	set: (open) => {
		if (!open) closePreview();
	},
});

function openPreview(execution: ExecutionSummaryWithScopes) {
	previewExecution.value = execution;
	list.startPolling(POLLING_INTERVAL_MS);
}

function closePreview() {
	previewExecution.value = undefined;
	if (!isOpen.value) list.stopPolling();
}

function onSelect(itemId: string) {
	if (itemId === SHOW_MORE_ITEM_ID) {
		void list.loadMore();
		return;
	}
	const execution = executions.value.find((row) => row.id === itemId);
	if (execution) openPreview(execution);
}

async function onRetry(executionId: string, mode: ExecutionRetryMode) {
	await list.retry(executionId, mode);
}

async function onPreviewRetry(mode: ExecutionRetryMode) {
	if (!previewExecution.value) return;
	await list.retry(previewExecution.value.id, mode);
}

async function onPreviewDelete() {
	if (!previewExecution.value) return;
	if (await list.remove(previewExecution.value.id)) closePreview();
}

async function onPreviewStop() {
	if (!previewExecution.value) return;
	await list.stop(previewExecution.value.id);
}

async function onPreviewVote(vote: AnnotationVote | null) {
	const id = previewExecution.value?.id;
	if (!id) return;
	try {
		const updated = await executionsStore.annotateExecution(id, { vote });
		list.updateAnnotation(updated);
		if (previewExecution.value?.id === id) void list.refresh();
	} catch (e) {
		if (previewExecution.value?.id === id) {
			toast.showError(e, i18n.baseText('executionAnnotationView.vote.error'));
		}
	}
}
</script>

<template>
	<div :class="$style.root">
		<N8nDropdownMenu
			v-if="hasExecutions"
			:model-value="isOpen"
			:items="items"
			:loading="list.isLoading.value && items.length === 0"
			:empty-text="emptyText"
			:search-placeholder="i18n.baseText('workflowExecutionsMenu.searchPlaceholder')"
			:search-debounce="getDebounceTime(DEBOUNCE_TIME.INPUT.SEARCH)"
			placement="bottom-end"
			max-height="400px"
			width="320px"
			:extra-popper-class="$style.menu"
			searchable
			content-test-id="workflow-executions-menu"
			@update:model-value="onOpenChange"
			@search="onSearch"
			@select="onSelect"
		>
			<template #trigger>
				<N8nButton
					variant="ghost"
					data-test-id="workflow-executions-menu-button"
					data-attr="workflow-executions-menu-button"
				>
					<template #icon>
						<N8nIcon icon="flag-hole" size="medium" />
					</template>
					{{ i18n.baseText('workflowExecutionsMenu.button') }}
				</N8nButton>
			</template>
			<template #item-leading="{ item, ui }">
				<N8nSpinner
					v-if="item.data?.execution.status === 'running'"
					:class="ui.class"
					size="small"
					:aria-label="item.data.ui.label"
					role="img"
					data-test-execution-status="running"
					data-test-id="workflow-executions-menu-item-status"
				/>
				<span
					v-else-if="item.data?.statusIcon"
					:class="[ui.class, $style.status]"
					:aria-label="item.data.ui.label"
					role="img"
					:data-test-execution-status="item.data.execution.status"
					data-test-id="workflow-executions-menu-item-status"
				>
					<N8nIcon :icon="item.data.statusIcon.icon" :color="item.data.statusIcon.color" />
				</span>
			</template>
			<template #item-label="{ item, ui }">
				<span v-if="item.data" :class="[ui.class, $style.label]">
					<N8nText color="text-dark" data-test-id="workflow-executions-menu-item-time">
						{{ item.data.ui.startTime }}
					</N8nText>
					<N8nText
						:class="$style.runTime"
						color="text-light"
						data-test-id="workflow-executions-menu-item-run-time"
					>
						<ExecutionsTime
							v-if="item.data.execution.status === 'running'"
							:start-time="item.data.execution.startedAt ?? item.data.execution.createdAt"
						/>
						<template v-else>{{ item.data.ui.runningTime }}</template>
					</N8nText>
				</span>
				<span v-else ref="showMoreSentinel" :class="ui.class">{{ item.label }}</span>
			</template>
			<template #item-trailing="{ item, ui }">
				<span
					v-if="item.data?.retriable"
					:class="ui.class"
					@click.stop
					@pointerdown.stop
					@pointerup.stop
					@keydown.stop
				>
					<N8nDropdownMenu
						v-if="workflowPermissions.execute"
						:items="retryItems"
						placement="bottom-end"
						width="auto"
						@select="onRetry(item.data.execution.id, $event)"
					>
						<template #trigger>
							<N8nIconButton
								icon="redo-2"
								variant="ghost"
								size="xsmall"
								icon-size="small"
								:aria-label="i18n.baseText('workflowExecutionsMenu.retry')"
								data-test-id="workflow-executions-menu-retry"
								data-attr="workflow-executions-menu-retry"
							/>
						</template>
					</N8nDropdownMenu>
					<N8nTooltip v-else as-child :content="retryDisabledReason">
						<N8nIconButton
							icon="redo-2"
							variant="ghost"
							size="xsmall"
							icon-size="small"
							disabled
							focusable-when-disabled
							:aria-label="i18n.baseText('workflowExecutionsMenu.retry')"
							:aria-describedby="retryDisabledReasonId"
							data-test-id="workflow-executions-menu-retry"
							data-attr="workflow-executions-menu-retry"
						/>
					</N8nTooltip>
				</span>
			</template>
		</N8nDropdownMenu>
		<N8nVisuallyHidden
			v-if="hasExecutions && !workflowPermissions.execute"
			:id="retryDisabledReasonId"
		>
			{{ retryDisabledReason }}
		</N8nVisuallyHidden>
		<ExecutionPreviewDialog
			v-model:open="isPreviewOpen"
			:execution="previewExecution"
			:workflow-permissions="workflowPermissions"
			:execution-permissions="executionPermissions"
			@retry="onPreviewRetry"
			@delete="onPreviewDelete"
			@stop="onPreviewStop"
			@vote="onPreviewVote"
		/>
	</div>
</template>

<style lang="scss" module>
/* Holds the menu and its dialog without adding a box to the header layout. */
.root {
	display: contents;
}

.menu {
	width: var(--n8n--dropdown-menu-width);
}

.status {
	display: inline-flex;
}

.item {
	height: var(--spacing--xl);
}

.runTime {
	font-variant-numeric: tabular-nums;
}

.label {
	display: flex;
	align-items: baseline;
	gap: var(--spacing--2xs);
	min-width: 0;
	white-space: nowrap;
}
</style>
