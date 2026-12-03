<script lang="ts" setup>
import WorkflowExecutionAnnotationPanel from './WorkflowExecutionAnnotationPanel.ee.vue';
import WorkflowExecutionAnnotationTags from './WorkflowExecutionAnnotationTags.ee.vue';
import ExecutionPreviewHost from './ExecutionPreviewHost.vue';
import ExecutionRunBy from '@/features/execution/executions/components/ExecutionRunBy.vue';
import { useExecutionDebugging } from '../../composables/useExecutionDebugging';
import type { IExecutionUIData } from '../../composables/useExecutionHelpers';
import { useExecutionHelpers } from '../../composables/useExecutionHelpers';
import type { WorkflowVersion } from '@n8n/rest-api-client/api/workflowHistory';
import { useI18n } from '@n8n/i18n';
import { useToast } from '@n8n/composables/useToast';
import { useMessage } from '@/app/composables/useMessage';
import { EnterpriseEditionFeature, MODAL_CONFIRM } from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import { convertToDisplayDate } from '@/app/utils/formatters/dateFormatter';
import { formatBytes } from '@n8n/utils/number/bytes';
import { useInjectWorkflowId } from '@/app/composables/useInjectWorkflowId';
import { getResourcePermissions } from '@n8n/permissions';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { useCollaborationStore } from '@/features/collaboration/collaboration/collaboration.store';
import { createExecutionDataId, useExecutionDataStore } from '@/app/stores/executionData.store';
import type { AnnotationVote, ExecutionSummary } from 'n8n-workflow';
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useExecutionsStore } from '../../executions.store';
import { useEvaluationsWizardSidepanelStore } from '@/features/ai/evaluation.ee/wizardSidepanel.store';
import { useWorkflowHistoryStore } from '@/features/workflows/workflowHistory/workflowHistory.store';
import { useAddExecutionToDataset } from '@/features/ai/evaluation.ee/composables/useAddExecutionToDataset';
import { useInstanceAiReady } from '@/features/ai/instanceAi/composables/useInstanceAiAvailability';
import { useFixExecutionWithAssistant } from '@/features/execution/executions/composables/useFixExecutionWithAssistant';
import { isFailedExecutionStatus } from '@/features/execution/executions/executions.utils';
import { useSelfHealingEntry } from '@/features/shared/selfHealing/useSelfHealingEntry';
import { useSelfHealingStatus } from '@/features/shared/selfHealing/useSelfHealingStatus';

import {
	N8nButton,
	N8nDropdownMenu,
	N8nIconButton,
	N8nSpinner,
	N8nText,
	N8nTooltip,
	type DropdownMenuExposed,
} from '@n8n/design-system';
import VoteButtons from './VoteButtons.vue';

const props = defineProps<{
	execution?: ExecutionSummary;
}>();

const emit = defineEmits<{
	deleteCurrentExecution: [];
	retryExecution: Array<{ execution: ExecutionSummary; command: string }>;
	stopExecution: [];
}>();

const route = useRoute();
const locale = useI18n();
const { showError } = useToast();

const executionHelpers = useExecutionHelpers();
const message = useMessage();
const executionDebugging = useExecutionDebugging();
const workflowsListStore = useWorkflowsListStore();
const sourceControlStore = useSourceControlStore();
const collaborationStore = useCollaborationStore();
const settingsStore = useSettingsStore();
const retryDropdownRef = ref<DropdownMenuExposed | null>(null);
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
const debugButtonData = computed(() =>
	props.execution?.status === 'success'
		? {
				text: locale.baseText('executionsList.debug.button.copyToEditor'),
				type: 'secondary' as const,
			}
		: {
				text: locale.baseText('executionsList.debug.button.debugInEditor'),
				type: 'primary' as const,
			},
);
const isRetriable = computed(
	() => !!props.execution && executionHelpers.isExecutionRetriable(props.execution),
);
const retryItems = computed(() => [
	{
		id: 'current-workflow',
		label: locale.baseText('executionsList.retryWithCurrentlySavedWorkflow'),
	},
	{
		id: 'original-workflow',
		label: locale.baseText('executionsList.retryWithOriginalWorkflow'),
	},
]);

// Read from the per-execution data store that ExecutionPreviewHost below already
// fills, so no extra request is needed. Keyed by execution id, not by document scope.
const redactionInfo = computed(
	() =>
		useExecutionDataStore(createExecutionDataId(executionId.value)).execution?.data?.redactionInfo,
);
// Copying to the editor pins the fetched items. Without a reveal, the fetch
// returns empty placeholders, so pinning would erase real node data. The reason
// is deliberately not named: end-user credential data is unrevealable to
// everyone but the executing user, so no scope can unblock it.
const pinBlockedByRedaction = computed(
	() => redactionInfo.value?.isRedacted === true && redactionInfo.value.canReveal !== true,
);
const debugDisabledReason = computed(() => {
	if (workflowPermissions.value.update) {
		if (workflowsListStore.getWorkflowById(workflowId.value)?.isArchived) {
			return locale.baseText('executionsList.debug.button.archived.tooltip');
		}
		if (sourceControlStore.preferences.branchReadOnly) {
			return locale.baseText('readOnlyEnv.showMessage.workflows.message');
		}
		if (collaborationStore.shouldBeReadOnly) {
			return locale.baseText('executionsList.debug.button.collaborationReadOnly.tooltip');
		}
	}
	if (pinBlockedByRedaction.value) {
		return locale.baseText('executionsList.debug.button.redacted.tooltip');
	}
	return undefined;
});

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

async function onViewFix() {
	if (!props.execution) return;
	await openInboxFix({
		source: 'execution_preview_header',
		target: fixStatus.value,
		workflowId: props.execution.workflowId,
		executionId: props.execution.id,
	});
}

const router = useRouter();
const evaluationsWizardStore = useEvaluationsWizardSidepanelStore();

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

const hasAnnotation = computed(
	() =>
		!!props.execution?.annotation &&
		(props.execution?.annotation.vote || props.execution?.annotation.tags.length > 0),
);

const executionsStore = useExecutionsStore();
const workflowHistoryStore = useWorkflowHistoryStore();

const workflowVersion = ref<WorkflowVersion | null>(null);

const workflowVersionLabel = computed(() => {
	if (!workflowVersion.value) return undefined;

	return workflowVersion.value.name ?? locale.baseText('executionDetails.versionAutosave');
});

const workflowVersionTooltip = computed(() => {
	if (!workflowVersion.value) return undefined;

	const { date, time } = convertToDisplayDate(workflowVersion.value.createdAt);

	return locale.baseText('executionDetails.versionTooltip', {
		interpolate: { date: `${date} ${time}` },
	});
});

const workflowVersionRoute = computed(() => {
	if (!workflowVersion.value) return null;

	return {
		name: VIEWS.WORKFLOW_HISTORY,
		params: {
			workflowId: workflowVersion.value.workflowId,
			versionId: workflowVersion.value.versionId,
		},
	};
});

// Read from the per-execution data store, like `redactionInfo` above.
const agentRun = computed(
	() => useExecutionDataStore(createExecutionDataId(executionId.value)).execution?.agentRun,
);

const executionMetaText = computed(() => {
	if (!executionUIDetails.value) return null;

	if (executionUIDetails.value.showTimestamp === false) {
		return null;
	}

	if (executionUIDetails.value.name === 'running') {
		return locale.baseText('executionDetails.runningTimeRunning', {
			interpolate: { time: executionUIDetails.value.runningTime },
		});
	}

	if (executionUIDetails.value.name !== 'waiting') {
		return locale.baseText('executionDetails.runningTimeFinished', {
			interpolate: { time: executionUIDetails.value.runningTime ?? 'unknown' },
		});
	}

	return null;
});

const executionDataSize = computed(() => {
	if (!props.execution) return null;
	const total = (props.execution.jsonSizeBytes ?? 0) + (props.execution.binaryDataSizeBytes ?? 0);
	return total > 0 ? formatBytes(total) : null;
});

watch(
	() => props.execution?.workflowVersionId,
	async (versionId) => {
		workflowVersion.value = null;
		if (!versionId || !props.execution?.workflowId) return;
		try {
			const version = await workflowHistoryStore.getWorkflowVersion(
				props.execution.workflowId,
				versionId,
			);
			// Guard against stale response if execution changed during fetch
			if (props.execution?.workflowVersionId === versionId) {
				workflowVersion.value = version;
			}
		} catch {
			// Version may have been pruned — silently ignore
		}
	},
	{ immediate: true },
);

const activeExecution = computed(() => {
	return executionsStore.activeExecution as ExecutionSummary & {
		customData?: Record<string, string>;
	};
});

const vote = computed(() => activeExecution.value?.annotation?.vote || null);

async function onDeleteExecution(): Promise<void> {
	// Prepend the message with a note about annotations if they exist
	const confirmationText = [
		hasAnnotation.value && locale.baseText('executionDetails.confirmMessage.annotationsNote'),
		locale.baseText('executionDetails.confirmMessage.message'),
	]
		.filter(Boolean)
		.join(' ');

	const deleteConfirmed = await message.confirm(
		confirmationText,
		locale.baseText('executionDetails.confirmMessage.headline'),
		{
			type: 'warning',
			confirmButtonText: locale.baseText('executionDetails.confirmMessage.confirmButtonText'),
			cancelButtonText: '',
		},
	);
	if (deleteConfirmed !== MODAL_CONFIRM) {
		return;
	}
	emit('deleteCurrentExecution');
}

function handleRetryClick(command: string) {
	if (props.execution) {
		emit('retryExecution', { execution: props.execution, command });
	}
}

function handleStopClick() {
	emit('stopExecution');
}

function onRetryButtonBlur(event: FocusEvent) {
	// Hide dropdown when clicking outside of current document
	if (retryDropdownRef.value && event.relatedTarget === null) {
		retryDropdownRef.value.close();
	}
}

const onVoteClick = async (voteValue: AnnotationVote) => {
	if (!activeExecution.value) {
		return;
	}

	const voteToSet = voteValue === vote.value ? null : voteValue;

	try {
		await executionsStore.annotateExecution(activeExecution.value.id, { vote: voteToSet });
	} catch (e) {
		showError(e, 'executionAnnotationView.vote.error');
	}
};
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
		<div
			v-if="execution"
			:class="$style.executionDetails"
			:data-test-id="`execution-preview-details-${executionId}`"
		>
			<div :class="$style.executionDetailsLeft">
				<div :class="$style.executionSummary">
					<div :class="$style.executionTitle">
						<N8nText size="large" color="text-dark" :bold="true" data-test-id="execution-time">{{
							executionUIDetails?.startTime
						}}</N8nText
						><VoteButtons
							v-if="isAnnotationEnabled && execution"
							data-test-id="execution-preview-vote-buttons"
							:vote="vote"
							:class="$style.voteButtons"
							@vote-click="onVoteClick"
						/>
					</div>
					<!-- Clips the separator of a segment that wraps to the start of a line -->
					<div :class="$style.statusLine">
						<div :class="$style.statusLineSegments">
							<span :class="$style.statusSegment">
								<N8nSpinner
									v-if="executionUIDetails?.name === 'running'"
									size="small"
									class="mr-4xs"
								/>
								<N8nText
									size="medium"
									:class="[$style.status, $style[executionUIDetails.name]]"
									data-test-id="execution-preview-label"
								>
									{{ executionUIDetails.label }}
								</N8nText>
								{{ ' ' }}
								<N8nText
									v-if="executionUIDetails?.showTimestamp === false"
									color="text-base"
									size="medium"
								>
									<template v-if="executionDataSize">| {{ executionDataSize }}</template>
									| ID#{{ execution.id }}
									<template v-if="workflowVersionLabel && workflowVersionRoute">
										|
										<N8nText color="text-light">
											<N8nTooltip :content="workflowVersionTooltip" placement="bottom">
												<RouterLink
													:class="$style.versionLink"
													data-test-id="execution-preview-version-link"
													:to="workflowVersionRoute"
												>
													{{ workflowVersionLabel }}
												</RouterLink>
											</N8nTooltip>
										</N8nText>
									</template>
								</N8nText>
								<N8nText
									v-else-if="executionMetaText"
									color="text-base"
									size="medium"
									data-test-id="execution-preview-id"
								>
									{{ executionMetaText }}
									<template v-if="executionDataSize">| {{ executionDataSize }}</template>
									| ID#{{ execution.id }}
									<template v-if="workflowVersionLabel && workflowVersionRoute">
										|
										<N8nText color="text-light">
											<N8nTooltip :content="workflowVersionTooltip" placement="bottom">
												<RouterLink
													:class="$style.versionLink"
													data-test-id="execution-preview-version-link"
													:to="workflowVersionRoute"
												>
													{{ workflowVersionLabel }}
												</RouterLink>
											</N8nTooltip>
										</N8nText>
									</template>
								</N8nText>
							</span>
							<span
								v-if="agentRun"
								:class="[$style.statusSegment, $style.separatedSegment]"
								data-test-id="execution-preview-agent-run"
							>
								<ExecutionRunBy :agent-run="agentRun" />
							</span>
						</div>
					</div>
					<div v-if="execution.mode === 'retry'" :class="$style.executionDetailsRetry">
						<N8nText color="text-base" size="small">
							{{ locale.baseText('executionDetails.retry') }}
							<RouterLink
								:class="$style.executionLink"
								:to="{
									name: VIEWS.EXECUTION_PREVIEW,
									params: {
										workflowId: execution.workflowId,
										executionId: execution.retryOf,
									},
								}"
							>
								#{{ execution.retryOf }}
							</RouterLink>
						</N8nText>
					</div>
				</div>
				<WorkflowExecutionAnnotationTags
					v-if="isAnnotationEnabled && execution"
					:execution="execution"
				/>
			</div>

			<div :class="$style.actions">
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
					@click="fixWithAssistant(execution)"
				>
					{{ locale.baseText('executionsList.fixWithAssistant') }}
				</N8nButton>
				<RouterLink
					v-slot="{ href, navigate }"
					custom
					:to="{
						name: VIEWS.EXECUTION_DEBUG,
						params: {
							workflowId: execution.workflowId,
							executionId: execution.id,
						},
					}"
				>
					<N8nTooltip as-child :content="debugDisabledReason" :disabled="!debugDisabledReason">
						<template #content>{{ debugDisabledReason }}</template>
						<N8nButton
							size="medium"
							variant="outline"
							:class="$style.debugLink"
							:href="workflowPermissions.update && !debugDisabledReason ? href : undefined"
							:disabled="!workflowPermissions.update || !!debugDisabledReason"
							:focusable-when-disabled="!!debugDisabledReason"
							data-test-id="execution-debug-button"
							@click="
								executionDebugging.handleDebugLinkClick($event);
								navigate($event);
							"
						>
							{{ debugButtonData.text }}
						</N8nButton>
					</N8nTooltip>
				</RouterLink>

				<N8nDropdownMenu
					v-if="isRetriable"
					ref="retryDropdownRef"
					:items="retryItems"
					placement="bottom-end"
					@select="handleRetryClick"
				>
					<template #trigger>
						<span class="retry-button">
							<N8nIconButton
								variant="outline"
								size="medium"
								:title="locale.baseText('executionsList.retryExecution')"
								:disabled="!workflowPermissions.update"
								icon="redo-2"
								data-test-id="execution-preview-retry-button"
								@blur="onRetryButtonBlur"
							/>
						</span>
					</template>
				</N8nDropdownMenu>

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

				<N8nIconButton
					variant="outline"
					:title="locale.baseText('executionDetails.deleteExecution')"
					:disabled="!executionPermissions.delete"
					icon="trash-2"
					size="medium"
					data-test-id="execution-preview-delete-button"
					@click="onDeleteExecution"
				/>
			</div>
		</div>

		<ExecutionPreviewHost
			:class="$style.previewHost"
			:workflow-id="workflowId"
			:execution-id="executionId"
			:node-id="nodeId"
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

.executionDetails {
	flex-shrink: 0;
	padding: var(--spacing--md);
	width: 100%;
	display: flex;
	justify-content: space-between;
	align-items: flex-start;
	gap: var(--spacing--md);
	background-color: var(--background--surface);

	> div:last-child {
		display: flex;
		align-items: center;
	}
}

.previewHost {
	flex: 1;
	min-height: 0;
}

.executionDetailsLeft {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	min-width: 0;
}

.executionSummary {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
}

// A wrapped segment starts in the negative margin, so `overflow` hides its separator.
.statusLine {
	overflow: hidden;
}

.statusLineSegments {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	row-gap: var(--spacing--4xs);
	margin-left: calc(-1 * var(--spacing--xs));
}

.statusSegment {
	padding-left: var(--spacing--xs);
}

.separatedSegment {
	position: relative;
	display: inline-flex;
	align-items: center;

	&::before {
		content: '|';
		position: absolute;
		left: var(--spacing--4xs);
		color: var(--text-color--subtle);
		font-size: var(--font-size--sm);
		line-height: var(--line-height--lg);
	}
}

.executionDetailsRetry {
	line-height: var(--line-height--lg);
}

.executionLink {
	color: var(--text-color);
	text-decoration: none;

	&:hover {
		text-decoration: underline;
	}
}

.executionTitle {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
}

.voteButtons {
	margin-bottom: 2px;
}

.running {
	color: var(--color--warning);
}

.waiting {
	color: var(--color--secondary);
}

.success {
	color: var(--color--success);
}

.error {
	color: var(--color--danger);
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

.debugLink {
	a > span {
		display: block;
		padding: var(--button--padding--vertical, var(--spacing--xs))
			var(--button--padding--horizontal, var(--spacing--md));
	}
}

.actions {
	display: flex;
	flex-shrink: 0;
	gap: var(--spacing--2xs);
}

.highlightDataButton {
	height: 30px;
	width: 30px;
}

.highlightDataButtonActive {
	width: auto;
}

.highlightDataButtonOpen {
	color: var(--color--primary);
	background-color: var(--button--color--background--secondary--hover);
	border-color: var(--button--border-color--secondary--hover-active-focus);
}

.versionLink {
	color: var(--color--text--tint-1);
	text-decoration: none;

	&:hover {
		text-decoration: underline;
	}
}

.badge {
	border: 0;
}
</style>
