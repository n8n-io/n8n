<script lang="ts" setup>
import WorkflowExecutionAnnotationPanel from './WorkflowExecutionAnnotationPanel.ee.vue';
import WorkflowExecutionAnnotationTags from './WorkflowExecutionAnnotationTags.ee.vue';
import ExecutionPreviewHeader from './ExecutionPreviewHeader.vue';
import ExecutionPreviewHost from './ExecutionPreviewHost.vue';
import ExecutionRunBy from '@/features/execution/executions/components/ExecutionRunBy.vue';
import { createExecutionDataId, useExecutionDataStore } from '@/app/stores/executionData.store';
import type { IExecutionUIData } from '@/features/execution/executions/composables/useExecutionHelpers';
import { useExecutionHelpers } from '@/features/execution/executions/composables/useExecutionHelpers';
import type { ExecutionRetryMode } from '@/features/execution/executions/executions.types';
import { useI18n } from '@n8n/i18n';
import { useToast } from '@n8n/composables/useToast';
import { EnterpriseEditionFeature } from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import { LOCAL_STORAGE_EXECUTIONS_EXPAND_GROUPS } from '@/app/constants/localStorage';
import { useInjectWorkflowId } from '@/app/composables/useInjectWorkflowId';
import { getResourcePermissions } from '@n8n/permissions';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import type { AnnotationVote, ExecutionSummary } from 'n8n-workflow';
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useLocalStorage } from '@vueuse/core';
import { useExecutionsStore } from '@/features/execution/executions/executions.store';
import { useEvaluationsWizardSidepanelStore } from '@/features/ai/evaluation.ee/wizardSidepanel.store';
import { useAddExecutionToDataset } from '@/features/ai/evaluation.ee/composables/useAddExecutionToDataset';
import { useInstanceAiReady } from '@/features/ai/instanceAi/composables/useInstanceAiAvailability';
import { useFixExecutionWithAssistant } from '@/features/execution/executions/composables/useFixExecutionWithAssistant';
import { isFailedExecutionStatus } from '@/features/execution/executions/executions.utils';
import { useSelfHealingEntry } from '@/features/shared/selfHealing/useSelfHealingEntry';
import { useSelfHealingStatus } from '@/features/shared/selfHealing/useSelfHealingStatus';

import {
	N8nButton,
	N8nPopover,
	N8nSpinner,
	N8nSwitch,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';

const props = defineProps<{
	execution?: ExecutionSummary;
}>();

const emit = defineEmits<{
	deleteCurrentExecution: [];
	retryExecution: Array<{ execution: ExecutionSummary; command: string }>;
	stopExecution: [];
}>();

const route = useRoute();
const router = useRouter();
const locale = useI18n();
const { showError } = useToast();
const expandGroupsByDefault = useLocalStorage(LOCAL_STORAGE_EXECUTIONS_EXPAND_GROUPS, false, {
	writeDefaults: false,
});
const isViewOptionsOpen = ref(false);

const executionHelpers = useExecutionHelpers();
const workflowsListStore = useWorkflowsListStore();
const settingsStore = useSettingsStore();
const executionsStore = useExecutionsStore();
const evaluationsWizardStore = useEvaluationsWizardSidepanelStore();
const workflowId = useInjectWorkflowId();
const workflowPermissions = computed(
	() =>
		getResourcePermissions(workflowsListStore.getWorkflowById(workflowId.value)?.scopes).workflow,
);
const executionPermissions = computed(
	() =>
		getResourcePermissions(workflowsListStore.getWorkflowById(workflowId.value)?.scopes).execution,
);
const executionId = computed(() => route.params.executionId as string);
const nodeId = computed(() => route.params.nodeId as string);
const executionUIDetails = computed<IExecutionUIData | null>(() =>
	props.execution ? executionHelpers.getUIDetails(props.execution) : null,
);

const { isFeatureEnabled: isAddToDatasetFeatureEnabled } = useAddExecutionToDataset(workflowId);

const assistantReady = useInstanceAiReady();
const { fixWithAssistant } = useFixExecutionWithAssistant('execution_preview');
const { openInboxFix } = useSelfHealingEntry();
const { getExecutionStatus } = useSelfHealingStatus();
const isFailed = computed(
	() => !!props.execution && isFailedExecutionStatus(props.execution.status),
);
// The sidebar fetches the statuses of the failed executions that it lists.
const fixStatus = computed(() =>
	props.execution ? getExecutionStatus(props.execution.id) : undefined,
);

async function onFixWithAssistant() {
	if (!props.execution) return;
	await fixWithAssistant(props.execution);
}

async function onViewFix() {
	if (!props.execution) return;
	await openInboxFix({
		source: 'execution_preview_header',
		target: fixStatus.value,
		workflowId: props.execution.workflowId,
		executionId: props.execution.id,
	});
}

const showAddToDataset = computed(
	() =>
		isAddToDatasetFeatureEnabled.value &&
		props.execution?.status === 'success' &&
		// Don't offer to add an evaluation run back into the dataset it came from.
		props.execution?.mode !== 'evaluation',
);

// Seed a new test case from this execution and navigate to the editor. The
// Tests panel is opened editor-side (NodeView) off the pending seed, so the
// handoff survives the route change instead of relying on focus-panel state set
// here, on a route that never renders the panel.
async function onAddToDatasetClick() {
	if (!props.execution) return;
	try {
		const full = await executionsStore.fetchExecution(props.execution.id);
		if (!full) return;
		evaluationsWizardStore.setPendingSeedExecution(full);
		await router.push({ name: VIEWS.WORKFLOW, params: { workflowId: workflowId.value } });
	} catch (error) {
		showError(error, locale.baseText('evaluations.tests.seedFromExecution.error'));
	}
}

const isAnnotationEnabled = computed(
	() => settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.AdvancedExecutionFilters],
);

const agentRun = computed(
	() => useExecutionDataStore(createExecutionDataId(executionId.value)).execution?.agentRun,
);

const activeExecution = computed(() => {
	return executionsStore.activeExecution as ExecutionSummary & {
		customData?: Record<string, string>;
	};
});

// The store updates `activeExecution` after a vote, so the header shows its annotation.
const headerExecution = computed(() => {
	if (!props.execution || activeExecution.value?.id !== props.execution.id) {
		return props.execution;
	}
	return { ...props.execution, annotation: activeExecution.value.annotation };
});

function onRetry(command: ExecutionRetryMode) {
	if (props.execution) {
		emit('retryExecution', { execution: props.execution, command });
	}
}

function handleStopClick() {
	emit('stopExecution');
}

async function onVote(vote: AnnotationVote | null) {
	if (!activeExecution.value) {
		return;
	}

	try {
		await executionsStore.annotateExecution(activeExecution.value.id, { vote });
	} catch (e) {
		showError(e, 'executionAnnotationView.vote.error');
	}
}
</script>

<template>
	<div v-if="executionUIDetails?.name === 'new'" :class="$style.newInfo">
		<N8nText :class="$style.newMessage" color="text-light">
			{{ locale.baseText('executionDetails.newMessage') }}
		</N8nText>
		<N8nButton variant="outline" class="mt-l" @click="handleStopClick">
			{{ locale.baseText('executionsList.stopExecution') }}
		</N8nButton>
	</div>
	<div v-else-if="executionUIDetails?.name === 'running'" :class="$style.runningInfo">
		<div>
			<N8nSpinner type="brand" size="xxlarge" />
		</div>
		<N8nText :class="$style.runningMessage" color="text-light">
			{{ locale.baseText('executionDetails.runningMessage') }}
		</N8nText>
		<N8nButton
			variant="outline"
			data-test-id="stop-execution"
			class="mt-l"
			:disabled="!workflowPermissions.execute"
			@click="handleStopClick"
		>
			{{ locale.baseText('executionsList.stopExecution') }}
		</N8nButton>
	</div>
	<div v-else-if="executionUIDetails" :class="$style.previewContainer">
		<ExecutionPreviewHeader
			v-if="headerExecution"
			:execution="headerExecution"
			:workflow-permissions="workflowPermissions"
			:execution-permissions="executionPermissions"
			@retry="onRetry"
			@delete="emit('deleteCurrentExecution')"
			@stop="handleStopClick"
			@vote="onVote"
		>
			<template v-if="agentRun" #statusDetails>
				<ExecutionRunBy :agent-run="agentRun" data-test-id="execution-preview-agent-run" />
			</template>
			<template v-if="isAnnotationEnabled" #tags>
				<WorkflowExecutionAnnotationTags :execution="headerExecution" />
			</template>
			<template #actions>
				<!-- A ready fix replaces "Fix with Assistant", so the two never show together. -->
				<N8nButton
					v-if="isFailed && fixStatus"
					variant="outline"
					size="medium"
					icon="inbox"
					data-test-id="execution-preview-view-fix-button"
					data-attr="execution-preview-view-fix-button"
					@click="onViewFix"
				>
					{{ locale.baseText('executionsList.selfHealing.viewFix') }}
				</N8nButton>
				<N8nButton
					v-else-if="isFailed && assistantReady"
					variant="outline"
					size="medium"
					icon="n8n-assistant"
					data-test-id="execution-preview-fix-with-assistant-button"
					data-attr="execution-preview-fix-with-assistant-button"
					@click="onFixWithAssistant"
				>
					{{ locale.baseText('executionsList.fixWithAssistant') }}
				</N8nButton>
				<N8nButton
					v-if="showAddToDataset"
					variant="outline"
					size="medium"
					icon="list-plus"
					:disabled="!workflowPermissions.update"
					data-test-id="execution-preview-add-to-dataset-button"
					@click="onAddToDatasetClick"
				>
					{{ locale.baseText('evaluations.addToDataset.button.label') }}
				</N8nButton>

				<WorkflowExecutionAnnotationPanel
					v-if="isAnnotationEnabled && activeExecution"
					:execution="activeExecution"
				/>

				<N8nPopover
					v-model:open="isViewOptionsOpen"
					side="bottom"
					align="end"
					:enable-scrolling="false"
					:content-class="$style.viewOptions"
				>
					<template #trigger>
						<N8nTooltip
							:content="locale.baseText('executionDetails.viewOptions.title')"
							placement="bottom"
							:disabled="isViewOptionsOpen"
							as-child
						>
							<N8nButton
								variant="outline"
								icon="sliders-horizontal"
								icon-only
								:aria-label="locale.baseText('executionDetails.viewOptions.title')"
								data-test-id="execution-preview-view-options"
							/>
						</N8nTooltip>
					</template>
					<template #content>
						<N8nSwitch
							v-model="expandGroupsByDefault"
							:label="locale.baseText('executionDetails.viewOptions.expandGroups')"
							data-test-id="execution-preview-expand-groups"
						/>
					</template>
				</N8nPopover>
			</template>
		</ExecutionPreviewHeader>

		<ExecutionPreviewHost
			:class="$style.previewHost"
			:workflow-id="workflowId"
			:execution-id="executionId"
			:node-id="nodeId"
			:expand-groups-by-default="expandGroupsByDefault"
		/>
	</div>
</template>

<style module lang="scss">
.previewContainer {
	display: flex;
	flex-direction: column;
	height: 100%;
	overflow: hidden;
}

.previewHost {
	flex: 1;
	min-height: 0;
}

.newInfo,
.runningInfo {
	display: flex;
	flex-direction: column;
	align-items: center;
	margin-top: var(--spacing--4xl);
}

.newMessage,
.runningMessage {
	width: 240px;
	margin-top: var(--spacing--lg);
	text-align: center;
}

.viewOptions {
	display: flex;
	padding: var(--spacing--xs);
}
</style>
