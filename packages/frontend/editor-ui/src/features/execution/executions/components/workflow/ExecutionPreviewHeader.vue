<script lang="ts" setup>
import VoteButtons from './VoteButtons.vue';
import { useExecutionDebugging } from '@/features/execution/executions/composables/useExecutionDebugging';
import {
	useExecutionHelpers,
	type IExecutionUIData,
} from '@/features/execution/executions/composables/useExecutionHelpers';
import type { ExecutionRetryMode } from '@/features/execution/executions/executions.types';
import type { WorkflowVersion } from '@n8n/rest-api-client/api/workflowHistory';
import { useI18n } from '@n8n/i18n';
import type { PermissionsRecord } from '@n8n/permissions';
import { useMessage } from '@/app/composables/useMessage';
import { EnterpriseEditionFeature, MODAL_CONFIRM } from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import { convertToDisplayDate } from '@/app/utils/formatters/dateFormatter';
import { formatBytes } from '@n8n/utils/number/bytes';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { useCollaborationStore } from '@/features/collaboration/collaboration/collaboration.store';
import { createExecutionDataId, useExecutionDataStore } from '@/app/stores/executionData.store';
import { useWorkflowHistoryStore } from '@/features/workflows/workflowHistory/workflowHistory.store';
import type { AnnotationVote, ExecutionSummary } from 'n8n-workflow';
import { computed, ref, watch } from 'vue';
import {
	N8nButton,
	N8nDropdownMenu,
	N8nIconButton,
	N8nSpinner,
	N8nText,
	N8nTooltip,
	type DropdownMenuExposed,
} from '@n8n/design-system';

const props = defineProps<{
	execution: ExecutionSummary;
	workflowPermissions: PermissionsRecord['workflow'];
	executionPermissions: PermissionsRecord['execution'];
	/** Set to `_blank` to open the links in a new browser tab instead of the current one. */
	linkTarget?: '_blank';
}>();

const emit = defineEmits<{
	retry: [mode: ExecutionRetryMode];
	delete: [];
	stop: [];
	vote: [vote: AnnotationVote | null];
}>();

defineSlots<{
	/** Extra details next to the execution status. */
	statusDetails?: () => unknown;
	/** Content below the execution details, such as annotation tags. */
	tags?: () => unknown;
	/** Extra actions before the delete button. */
	actions?: () => unknown;
}>();

const locale = useI18n();
const executionHelpers = useExecutionHelpers();
const message = useMessage();
const executionDebugging = useExecutionDebugging();
const workflowsListStore = useWorkflowsListStore();
const sourceControlStore = useSourceControlStore();
const collaborationStore = useCollaborationStore();
const settingsStore = useSettingsStore();
const workflowHistoryStore = useWorkflowHistoryStore();
const retryDropdownRef = ref<DropdownMenuExposed | null>(null);

const executionUIDetails = computed<IExecutionUIData>(() =>
	executionHelpers.getUIDetails(props.execution),
);
const isPending = computed(() => ['new', 'running'].includes(executionUIDetails.value.name));
const debugButtonData = computed(() =>
	props.execution.status === 'success'
		? {
				text: locale.baseText('executionsList.debug.button.copyToEditor'),
				type: 'secondary' as const,
			}
		: {
				text: locale.baseText('executionsList.debug.button.debugInEditor'),
				type: 'primary' as const,
			},
);
const isRetriable = computed(() => executionHelpers.isExecutionRetriable(props.execution));
const retryItems = computed<Array<{ id: ExecutionRetryMode; label: string }>>(() => [
	{
		id: 'current-workflow',
		label: locale.baseText('executionsList.retryWithCurrentlySavedWorkflow'),
	},
	{
		id: 'original-workflow',
		label: locale.baseText('executionsList.retryWithOriginalWorkflow'),
	},
]);

// Read from the per-execution data store that ExecutionPreviewHost already
// fills, so no extra request is needed. Keyed by execution id, not by document scope.
const redactionInfo = computed(
	() =>
		useExecutionDataStore(createExecutionDataId(props.execution.id)).execution?.data?.redactionInfo,
);
// Copying to the editor pins the fetched items. Without a reveal, the fetch
// returns empty placeholders, so pinning would erase real node data. The reason
// is deliberately not named: end-user credential data is unrevealable to
// everyone but the executing user, so no scope can unblock it.
const pinBlockedByRedaction = computed(
	() => redactionInfo.value?.isRedacted === true && redactionInfo.value.canReveal !== true,
);
const debugDisabledReason = computed(() => {
	if (props.workflowPermissions.update) {
		if (workflowsListStore.getWorkflowById(props.execution.workflowId)?.isArchived) {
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

const isAnnotationEnabled = computed(
	() => settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.AdvancedExecutionFilters],
);

const vote = computed(() => props.execution.annotation?.vote ?? null);

const hasAnnotation = computed(
	() =>
		!!props.execution.annotation &&
		(props.execution.annotation.vote || props.execution.annotation.tags.length > 0),
);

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

const executionMetaText = computed(() => {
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
	const total = (props.execution.jsonSizeBytes ?? 0) + (props.execution.binaryDataSizeBytes ?? 0);
	return total > 0 ? formatBytes(total) : null;
});

watch(
	() => props.execution.workflowVersionId,
	async (versionId) => {
		workflowVersion.value = null;
		if (!versionId || !props.execution.workflowId) return;
		try {
			const version = await workflowHistoryStore.getWorkflowVersion(
				props.execution.workflowId,
				versionId,
			);
			// Guard against stale response if execution changed during fetch
			if (props.execution.workflowVersionId === versionId) {
				workflowVersion.value = version;
			}
		} catch {
			// Version may have been pruned — silently ignore
		}
	},
	{ immediate: true },
);

async function onDeleteClick(): Promise<void> {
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
	emit('delete');
}

function onRetryButtonBlur(event: FocusEvent) {
	// Hide dropdown when clicking outside of current document
	if (retryDropdownRef.value && event.relatedTarget === null) {
		retryDropdownRef.value.close();
	}
}

function onVoteClick(voteValue: AnnotationVote) {
	emit('vote', voteValue === vote.value ? null : voteValue);
}
</script>

<template>
	<div :class="$style.executionDetails" :data-test-id="`execution-preview-details-${execution.id}`">
		<div :class="$style.executionDetailsLeft">
			<div :class="$style.executionSummary">
				<div :class="$style.executionTitle">
					<N8nText size="large" color="text-dark" :bold="true" data-test-id="execution-time">{{
						executionUIDetails.startTime
					}}</N8nText
					><VoteButtons
						v-if="isAnnotationEnabled && !isPending"
						data-test-id="execution-preview-vote-buttons"
						:vote="vote"
						:class="$style.voteButtons"
						@vote-click="onVoteClick"
					/>
				</div>
				<div :class="$style.statusLine">
					<div :class="$style.statusLineSegments">
						<span :class="$style.statusSegment">
							<N8nSpinner
								v-if="executionUIDetails.name === 'running'"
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
								v-if="executionUIDetails.showTimestamp === false"
								color="text-base"
								size="medium"
								data-test-id="execution-preview-id"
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
												:target="linkTarget"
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
												:target="linkTarget"
											>
												{{ workflowVersionLabel }}
											</RouterLink>
										</N8nTooltip>
									</N8nText>
								</template>
							</N8nText>
						</span>
						<span
							v-if="$slots.statusDetails"
							:class="[$style.statusSegment, $style.separatedSegment]"
						>
							<slot name="statusDetails" />
						</span>
					</div>
				</div>
				<div v-if="execution.mode === 'retry'" :class="$style.executionDetailsRetry">
					<N8nText color="text-base" size="small">
						{{ locale.baseText('executionDetails.retry') }}
						<RouterLink
							:class="$style.executionLink"
							data-test-id="execution-preview-retry-of-link"
							:to="{
								name: VIEWS.EXECUTION_PREVIEW,
								params: {
									workflowId: execution.workflowId,
									executionId: execution.retryOf,
								},
							}"
							:target="linkTarget"
						>
							#{{ execution.retryOf }}
						</RouterLink>
					</N8nText>
				</div>
			</div>
			<slot name="tags" />
		</div>

		<div v-if="isPending" :class="$style.actions">
			<N8nButton
				variant="outline"
				size="medium"
				:disabled="!workflowPermissions.execute"
				data-test-id="execution-preview-stop-button"
				@click="emit('stop')"
			>
				{{ locale.baseText('executionsList.stopExecution') }}
			</N8nButton>
		</div>
		<div v-else :class="$style.actions">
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
						:target="linkTarget"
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
				@select="emit('retry', $event)"
			>
				<template #trigger>
					<span class="retry-button">
						<N8nIconButton
							variant="outline"
							size="medium"
							:title="locale.baseText('executionsList.retryExecution')"
							:disabled="!workflowPermissions.execute"
							icon="redo-2"
							data-test-id="execution-preview-retry-button"
							@blur="onRetryButtonBlur"
						/>
					</span>
				</template>
			</N8nDropdownMenu>

			<slot name="actions" />

			<N8nIconButton
				variant="outline"
				:title="locale.baseText('executionDetails.deleteExecution')"
				:disabled="!executionPermissions.delete"
				icon="trash-2"
				size="medium"
				data-test-id="execution-preview-delete-button"
				@click="onDeleteClick"
			/>
		</div>
	</div>
</template>

<style module lang="scss">
.executionDetails {
	flex-shrink: 0;
	padding: var(--spacing--md);
	width: 100%;
	display: flex;
	flex-wrap: wrap;
	justify-content: space-between;
	align-items: flex-start;
	gap: var(--spacing--md);
	background-color: var(--background--surface);
}

.executionDetailsLeft {
	flex: 1 1 16rem;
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

// Hide the separator when its segment wraps to the start of a line.
.statusLine {
	overflow: hidden;
}

.statusLineSegments {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	row-gap: var(--spacing--4xs);
	margin-inline-start: calc(-1 * var(--spacing--xs));
}

.statusSegment {
	padding-inline-start: var(--spacing--xs);
}

.separatedSegment {
	position: relative;
	display: inline-flex;
	align-items: center;

	&::before {
		content: '|';
		position: absolute;
		inset-inline-start: var(--spacing--4xs);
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

.debugLink {
	a > span {
		display: block;
		padding: var(--button--padding--vertical, var(--spacing--xs))
			var(--button--padding--horizontal, var(--spacing--md));
	}
}

.actions {
	display: flex;
	flex-wrap: wrap;
	flex-shrink: 0;
	max-width: 100%;
	align-items: center;
	gap: var(--spacing--2xs);
	margin-inline-start: auto;
}

.versionLink {
	color: var(--color--text--tint-1);
	text-decoration: none;

	&:hover {
		text-decoration: underline;
	}
}
</style>
