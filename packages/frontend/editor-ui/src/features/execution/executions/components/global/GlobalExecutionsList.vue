<script lang="ts" setup>
import { useMessage } from '@/app/composables/useMessage';
import { usePageRedirectionHelper } from '@/app/composables/usePageRedirectionHelper';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useToast } from '@n8n/composables/useToast';
import { EnterpriseEditionFeature, MODAL_CONFIRM } from '@/app/constants';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { getWorkflow } from '@/app/api/workflows';
import { deriveHomeProject } from '@/app/stores/workflowDocument.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useInstanceAiReady } from '@/features/ai/instanceAi/composables/useInstanceAiAvailability';
import {
	resolveWorkflowThreadProjectId,
	useInstanceAiHandoff,
} from '@/features/ai/instanceAi/composables/useInstanceAiHandoff';
import { EXECUTION_FAILED_HANDOFF_MESSAGE } from '@/features/ai/instanceAi/constants';
import type { IWorkflowDb } from '@/Interface';
import { useI18n } from '@n8n/i18n';
import type { PermissionsRecord } from '@n8n/permissions';
import { getResourcePermissions } from '@n8n/permissions';
import { useIntersectionObserver } from '@vueuse/core';
import type { ExecutionSummary } from 'n8n-workflow';
import { computed, provide, ref, useTemplateRef, watch, type ComponentPublicInstance } from 'vue';
import { ResourceListToolbarTargetKey } from '@/app/components/layouts/resourceListToolbar';
import { useExecutionsStore } from '../../executions.store';
import type { ExecutionFilterType, ExecutionSummaryWithScopes } from '../../executions.types';
import { executionRetryMessage } from '../../executions.utils';
import ConcurrentExecutionsHeader from '../ConcurrentExecutionsHeader.vue';
import ExecutionsFilter from '../ExecutionsFilter.vue';
import ExecutionStopAllText from '../ExecutionStopAllText.vue';
import ExecutionsSelfHealingButton from './ExecutionsSelfHealingButton.vue';
import GlobalExecutionsListItem from './GlobalExecutionsListItem.vue';

import {
	N8nButton,
	N8nCheckbox,
	N8nSelectedItemsInfo,
	N8nSwitch,
	N8nTableBase,
} from '@n8n/design-system';
import { ElSkeletonItem } from 'element-plus';

const props = withDefaults(
	defineProps<{
		executions: ExecutionSummaryWithScopes[];
		filters: ExecutionFilterType;
		total?: number;
		concurrentTotal?: number;
	}>(),
	{
		total: 0,
		concurrentTotal: 0,
	},
);

const emit = defineEmits<{
	'update:filters': [value: ExecutionFilterType];
	'execution:stop': [];
}>();

const i18n = useI18n();
const telemetry = useTelemetry();
const rootStore = useRootStore();
const workflowsListStore = useWorkflowsListStore();
const executionsStore = useExecutionsStore();
const settingsStore = useSettingsStore();
const pageRedirectionHelper = usePageRedirectionHelper();
const assistantReady = useInstanceAiReady();
const { startThread, showOpenFailed } = useInstanceAiHandoff();

// The page header in the default slot gives a place in its row for the list controls.
const toolbarTarget = ref<HTMLElement | null>(null);
provide(ResourceListToolbarTargetKey, (element) => {
	toolbarTarget.value = element;
});

const autoRefresh = computed({
	get: () => executionsStore.autoRefresh,
	set: (value: boolean) => {
		executionsStore.autoRefresh = value;
	},
});

const allVisibleSelected = ref(false);
const allExistingSelected = ref(false);
const selectedItems = ref<Record<string, boolean>>({});
const isInitialLoad = ref(true);

const message = useMessage();
const toast = useToast();

const selectedCount = computed(() => {
	if (allExistingSelected.value) {
		return props.total;
	}

	return Object.keys(selectedItems.value).length;
});

// Offer to extend the selection beyond the loaded rows only when more executions exist.
// `total` can be an estimate on large instances, so the cursor-based `hasMoreExecutions` decides.
const showSelectAllExisting = computed(
	() =>
		allVisibleSelected.value &&
		!allExistingSelected.value &&
		props.total > 0 &&
		executionsStore.hasMoreExecutions,
);

const workflows = computed<IWorkflowDb[]>(() => {
	return [
		{
			id: 'all',
			name: i18n.baseText('executionsList.allWorkflows'),
		} as IWorkflowDb,
		...workflowsListStore.allWorkflows,
	];
});

const isAnnotationEnabled = computed(
	() => settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.AdvancedExecutionFilters],
);

// In 'queue' mode concurrency control is applied per worker and returning a global count
// of concurrent executions would not be meaningful/helpful.
const showConcurrencyHeader = computed(
	() => settingsStore.isConcurrencyEnabled && !settingsStore.isQueueModeEnabled,
);

watch(
	() => props.executions,
	() => {
		if (props.executions.length === 0) {
			handleClearSelection();
		}
		adjustSelectionAfterMoreItemsLoaded();
	},
);

watch(
	() => executionsStore.loading,
	(isLoading, wasLoading) => {
		if (wasLoading && !isLoading) {
			isInitialLoad.value = false;
		}
	},
);

function handleSelectAllExisting() {
	allExistingSelected.value = true;
	allVisibleSelected.value = true;
	selectAllVisibleExecutions();
}

function handleCheckAllVisibleChange() {
	allVisibleSelected.value = !allVisibleSelected.value;
	if (!allVisibleSelected.value) {
		allExistingSelected.value = false;
		selectedItems.value = {};
	} else {
		selectAllVisibleExecutions();
	}
}

function toggleSelectExecution(execution: ExecutionSummary) {
	const executionId = execution.id;
	if (selectedItems.value[executionId]) {
		const { [executionId]: removedSelectedItem, ...rest } = selectedItems.value;
		selectedItems.value = rest;
	} else {
		selectedItems.value = {
			...selectedItems.value,
			[executionId]: true,
		};
	}
	allVisibleSelected.value = Object.keys(selectedItems.value).length === props.executions.length;
	allExistingSelected.value = Object.keys(selectedItems.value).length === props.total;
}

async function handleDeleteSelected() {
	// Prepend the message with a note about annotations if the feature is enabled
	const confirmationText = [
		isAnnotationEnabled.value && i18n.baseText('executionsList.confirmMessage.annotationsNote'),
		i18n.baseText('executionsList.confirmMessage.message', {
			interpolate: { count: selectedCount.value.toString() },
		}),
		allExistingSelected.value &&
			executionsStore.hasMoreExecutions &&
			i18n.baseText('executionsList.confirmMessage.includesNotLoaded'),
	]
		.filter(Boolean)
		.join(' ');

	const deleteExecutions = await message.confirm(
		confirmationText,
		i18n.baseText('executionsList.confirmMessage.headline'),
		{
			type: 'warning',
			confirmButtonText: i18n.baseText('executionsList.confirmMessage.confirmButtonText'),
			cancelButtonText: i18n.baseText('executionsList.confirmMessage.cancelButtonText'),
		},
	);

	if (deleteExecutions !== MODAL_CONFIRM) {
		return;
	}

	try {
		await executionsStore.deleteExecutions({
			filters: executionsStore.executionsFilters,
			...(allExistingSelected.value
				? { deleteBefore: new Date() }
				: {
						ids: Object.keys(selectedItems.value),
					}),
		});
	} catch (error) {
		toast.showError(error, i18n.baseText('executionsList.showError.handleDeleteSelected.title'));
		return;
	}

	toast.showMessage({
		title: i18n.baseText('executionsList.showMessage.handleDeleteSelected.title'),
		type: 'success',
	});

	handleClearSelection();
}

function handleClearSelection() {
	allVisibleSelected.value = false;
	allExistingSelected.value = false;
	selectedItems.value = {};
}

async function onFilterChanged(filters: ExecutionFilterType) {
	emit('update:filters', filters);
	handleClearSelection();
}

function getExecutionWorkflowName(execution: ExecutionSummary): string {
	return (
		getWorkflowName(execution.workflowId ?? '') ?? i18n.baseText('executionsList.unsavedWorkflow')
	);
}

function getExecutionWorkflowPermissions(
	execution: ExecutionSummaryWithScopes,
): PermissionsRecord['workflow'] {
	return getResourcePermissions(execution.scopes).workflow;
}

function getExecutionPermissions(
	execution: ExecutionSummaryWithScopes,
): PermissionsRecord['execution'] {
	return getResourcePermissions(execution.scopes).execution;
}

function getWorkflowName(workflowId: string): string | undefined {
	return workflows.value.find((data: IWorkflowDb) => data.id === workflowId)?.name;
}

const loadMoreRef = useTemplateRef<ComponentPublicInstance>('loadMoreButton');
useIntersectionObserver(loadMoreRef, ([entry]) => {
	if (!entry?.isIntersecting) return;
	// A viewport taller than one page keeps the anchor in view, so without this the
	// observer would chain a page for every response that lands.
	if (executionsStore.loading) return;
	void loadMore();
});

async function loadMore() {
	if (executionsStore.filters.status === 'running') {
		return;
	}

	try {
		await executionsStore.loadMoreExecutions();
	} catch (error) {
		toast.showError(error, i18n.baseText('executionsList.showError.loadMore.title'));
	}
}

function selectAllVisibleExecutions() {
	props.executions.forEach((execution: ExecutionSummary) => {
		selectedItems.value[execution.id] = true;
	});
}

function adjustSelectionAfterMoreItemsLoaded() {
	if (allExistingSelected.value) {
		allVisibleSelected.value = true;
		selectAllVisibleExecutions();
		return;
	}
	// Newly loaded rows are not selected, so the header checkbox must not stay ticked.
	allVisibleSelected.value =
		props.executions.length > 0 &&
		props.executions.every((execution) => selectedItems.value[execution.id]);
}

async function retrySavedExecution(execution: ExecutionSummary) {
	await retryExecution(execution, true);
}

async function retryOriginalExecution(execution: ExecutionSummary) {
	await retryExecution(execution, false);
}

async function retryExecution(execution: ExecutionSummary, loadWorkflow?: boolean) {
	try {
		const retriedExecution = await executionsStore.retryExecution(execution.id, loadWorkflow);
		const retryMessage = executionRetryMessage(retriedExecution.status);

		if (retryMessage) {
			toast.showMessage(retryMessage);
		}
	} catch (error) {
		toast.showError(error, i18n.baseText('executionsList.showError.retryExecution.title'));
	}

	telemetry.track('User clicked retry execution button', {
		workflow_id: '',
		execution_id: execution.id,
		retry_type: loadWorkflow ? 'current' : 'original',
	});
}

async function fixWithAssistant(execution: ExecutionSummary) {
	const { workflowId, workflowName, id: executionId } = execution;
	telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.USER_CLICKED_FIX_WITH_ASSISTANT, {
		source: 'executions_list',
		workflow_id: workflowId,
		execution_id: executionId,
	});
	// Like the editor hand-off, the conversation belongs to a project of the workflow.
	// The list cache has no archived workflows, and it is empty until the first load ends.
	const workflow =
		workflowsListStore.getWorkflowById(workflowId) ??
		(await getWorkflow(rootStore.restApiContext, workflowId).catch(() => undefined));
	const projectId =
		workflow &&
		resolveWorkflowThreadProjectId({
			homeProject: deriveHomeProject(workflow),
			sharedWithProjects: workflow.sharedWithProjects,
		});
	if (!projectId) {
		showOpenFailed();
		return;
	}
	await startThread(
		projectId,
		EXECUTION_FAILED_HANDOFF_MESSAGE,
		{ kind: 'prefill', prefillType: 'handoff_execution_error' },
		{ source: 'executions_list', origin: 'internal', sourceContext: { workflowId, executionId } },
		[{ type: 'workflow', id: workflowId, name: workflowName, executionId }],
	);
}

async function stopExecution(execution: ExecutionSummary) {
	try {
		await executionsStore.stopCurrentExecution(execution.id);

		toast.showMessage({
			title: i18n.baseText('executionsList.showMessage.stopExecution.title'),
			message: i18n.baseText('executionsList.showMessage.stopExecution.message', {
				interpolate: { activeExecutionId: execution.id },
			}),
			type: 'success',
		});

		emit('execution:stop');
	} catch (error) {
		toast.showError(error, i18n.baseText('executionsList.showError.stopExecution.title'));
	}
}

async function deleteExecution(execution: ExecutionSummary) {
	const hasAnnotation =
		!!execution.annotation && (execution.annotation.vote || execution.annotation.tags.length > 0);

	// Show a confirmation dialog if the execution has an annotation
	if (hasAnnotation) {
		const deleteConfirmed = await message.confirm(
			i18n.baseText('executionsList.confirmMessage.annotatedExecutionMessage'),
			i18n.baseText('executionDetails.confirmMessage.headline'),
			{
				type: 'warning',
				confirmButtonText: i18n.baseText('executionDetails.confirmMessage.confirmButtonText'),
				cancelButtonText: '',
			},
		);

		if (deleteConfirmed !== MODAL_CONFIRM) {
			return;
		}
	}

	try {
		await executionsStore.deleteExecutions({ ids: [execution.id] });

		if (allVisibleSelected.value) {
			const { [execution.id]: _, ...rest } = selectedItems.value;
			selectedItems.value = rest;
		}
	} catch (error) {
		toast.showError(error, i18n.baseText('executionsList.showError.handleDeleteSelected.title'));
	}
}

async function onAutoRefreshToggle(value: boolean) {
	if (value) {
		await executionsStore.startAutoRefreshInterval();
	} else {
		executionsStore.stopAutoRefreshInterval();
	}
}

const goToUpgrade = () => {
	void pageRedirectionHelper.goToUpgrade('concurrency', 'upgrade-concurrency');
};
</script>

<template>
	<div :class="$style.execListWrapper">
		<slot />
		<!-- The page header hosts these controls in its row, like the list pages. -->
		<Teleport :to="toolbarTarget" :disabled="!toolbarTarget">
			<div
				:class="[$style.execListHeaderControls, { [$style.inPageHeader]: toolbarTarget }]"
				data-test-id="execution-list-controls"
			>
				<ConcurrentExecutionsHeader
					v-if="showConcurrencyHeader"
					:running-executions-count="concurrentTotal"
					:concurrency-cap="settingsStore.concurrency"
					:is-cloud-deployment="settingsStore.isCloudDeployment"
					:executions="props.executions"
					:is-initial-load="!executionsStore.initialLoadComplete"
					@go-to-upgrade="goToUpgrade"
				/>
				<N8nSwitch
					v-else
					v-model="autoRefresh"
					data-test-id="execution-auto-refresh-switch"
					:label="i18n.baseText('executionsList.autoRefresh')"
					@update:model-value="onAutoRefreshToggle"
				/>
				<div :class="$style.execHeaderRight">
					<ExecutionStopAllText :executions="props.executions" />
					<ExecutionsSelfHealingButton />
					<ExecutionsFilter
						:initial-filters="props.filters"
						:workflows="workflows"
						class="execFilter"
						@filter-changed="onFilterChanged"
					/>
				</div>
			</div>
		</Teleport>
		<div :class="$style.execList">
			<div :class="$style.execTable">
				<N8nTableBase>
					<thead>
						<tr>
							<th style="width: 50px">
								<N8nCheckbox
									:model-value="allVisibleSelected"
									:disabled="total < 1"
									data-test-id="select-visible-executions-checkbox"
									class="mb-0"
									@update:model-value="handleCheckAllVisibleChange"
								/>
							</th>
							<th>
								{{ i18n.baseText('generic.workflow') }}
							</th>
							<th>{{ i18n.baseText('executionsList.status') }}</th>
							<th>
								{{ i18n.baseText('executionsList.startedAt') }}
							</th>
							<th>
								{{ i18n.baseText('executionsList.runTime') }}
							</th>

							<th>{{ i18n.baseText('executionsList.id') }}</th>

							<th></th>
							<th style="width: 69px"></th>
							<th style="width: 50px"></th>
						</tr>
					</thead>
					<tbody>
						<GlobalExecutionsListItem
							v-for="execution in executions"
							:key="execution.id"
							:execution="execution"
							:workflow-name="getExecutionWorkflowName(execution)"
							:workflow-permissions="getExecutionWorkflowPermissions(execution)"
							:execution-permissions="getExecutionPermissions(execution)"
							:selected="selectedItems[execution.id] || allExistingSelected"
							:concurrency-cap="settingsStore.concurrency"
							:is-cloud-deployment="settingsStore.isCloudDeployment"
							:can-fix-with-assistant="assistantReady"
							data-test-id="global-execution-list-item"
							@stop="stopExecution"
							@delete="deleteExecution"
							@select="toggleSelectExecution"
							@retry-saved="retrySavedExecution"
							@retry-original="retryOriginalExecution"
							@fix-with-assistant="fixWithAssistant"
							@go-to-upgrade="goToUpgrade"
						/>
						<template v-if="isInitialLoad && executionsStore.loading && !executions.length">
							<tr v-for="item in executionsStore.itemsPerPage" :key="item">
								<td v-for="col in 9" :key="col">
									<ElSkeletonItem />
								</td>
							</tr>
						</template>
						<tr>
							<td colspan="9" style="text-align: center">
								<!-- The placeholder rows stand for the list while it loads, so say nothing yet. -->
								<template v-if="isInitialLoad && executionsStore.loading && !executions.length" />
								<template v-else-if="!executions.length">
									<span data-test-id="execution-list-empty">
										{{ i18n.baseText('executionsList.empty') }}
									</span>
								</template>
								<template v-else-if="executionsStore.hasMoreExecutions">
									<N8nButton
										ref="loadMoreButton"
										icon="refresh-cw"
										:title="i18n.baseText('executionsList.loadMore')"
										:label="i18n.baseText('executionsList.loadMore')"
										:loading="executionsStore.loading"
										data-test-id="load-more-button"
										@click="loadMore()"
									/>
								</template>
								<template v-else>
									{{ i18n.baseText('executionsList.loadedAll') }}
								</template>
							</td>
						</tr>
					</tbody>
				</N8nTableBase>
			</div>
			<N8nSelectedItemsInfo
				:selected-count="selectedCount"
				@delete-selected="handleDeleteSelected"
				@clear-selection="handleClearSelection"
			>
				<template #actions>
					<N8nButton
						v-if="showSelectAllExisting"
						variant="outline"
						data-test-id="select-all-executions-button"
						:label="
							i18n.baseText('executionsList.selectAll', { interpolate: { count: `${total}` } })
						"
						@click="handleSelectAllExisting"
					/>
					<N8nButton
						variant="solid"
						data-test-id="delete-selected-button"
						:label="i18n.baseText('generic.delete')"
						@click="handleDeleteSelected"
					/>
				</template>
			</N8nSelectedItemsInfo>
		</div>
	</div>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/breakpoints';

.execListWrapper {
	padding: var(--spacing--lg) var(--spacing--2xl);
	display: flex;
	flex-direction: column;
	overflow: hidden;
	width: 100%;
	max-width: var(--content-container--width);

	@include breakpoints.breakpoint('sm-and-down') {
		padding: var(--spacing--sm) var(--spacing--sm) 0;
	}
}

.execList {
	flex-shrink: 1; /* Allows shrinking when needed */
	max-height: 100%; /* Prevents overflowing the parent */
	overflow: auto; /* Scroll only when needed */
}

.execListHeaderControls {
	display: flex;
	align-items: center;
	justify-content: flex-start;
	margin-bottom: var(--spacing--sm);
}

.execTable {
	height: 100%;
	flex: 0 1 auto;
}

.execHeaderRight {
	display: flex;
	align-items: center;
	margin-left: auto;
	gap: var(--spacing--sm);
}

// In the page header, the controls use the gap of the other header controls.
.inPageHeader {
	gap: var(--resource-list-toolbar--gap, var(--spacing--2xs));
	margin-bottom: 0;

	.execHeaderRight {
		gap: var(--resource-list-toolbar--gap, var(--spacing--2xs));
	}
}
</style>
