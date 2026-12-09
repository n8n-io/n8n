<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { IWorkflowDb, UserAction } from '@/Interface';
import type {
	WorkflowVersion,
	WorkflowHistoryActionTypes,
} from '@n8n/rest-api-client/api/workflowHistory';
import WorkflowPreviewHost from '@/app/components/WorkflowPreviewHost.vue';
import { createWorkflowDocumentId } from '@/app/stores/workflowDocument.store';
import { useI18n } from '@n8n/i18n';
import type { IUser } from 'n8n-workflow';

import {
	N8nActionDropdown,
	N8nButton,
	N8nIcon,
	N8nLink,
	N8nText,
	N8nTooltip,
	type ActionDropdownItem,
} from '@n8n/design-system';
import { formatTimestamp, getVersionLabel } from '@/features/workflows/workflowHistory/utils';
import type { WorkflowHistoryAction } from '@/features/workflows/workflowHistory/types';
import WorkflowVersionEngineBadge from './WorkflowVersionEngineBadge.vue';
import omit from 'lodash/omit';

const i18n = useI18n();

const props = defineProps<{
	workflow: IWorkflowDb | null;
	workflowVersion: WorkflowVersion | null;
	actions: Array<UserAction<IUser>>;
	isPublished?: boolean;
	isListLoading?: boolean;
	isFirstItemShown?: boolean;
	pendingVersionId?: string | null;
}>();

const emit = defineEmits<{
	action: [value: WorkflowHistoryAction];
}>();

const workflowVersionPreview = computed<IWorkflowDb | undefined>(() => {
	if (!props.workflowVersion || !props.workflow) {
		return;
	}
	const workflowWithoutPinData = omit(props.workflow, 'pinData');
	return {
		...workflowWithoutPinData,
		nodeGroups: props.workflowVersion.nodeGroups,
		nodes: props.workflowVersion.nodes,
		connections: props.workflowVersion.connections,
	};
});

// Synthetic preview document id, distinct from the editor's `{id}@latest` and
// from the history diff's `{id}@{versionId}` stores.
const previewDocumentId = computed(() =>
	createWorkflowDocumentId(
		props.workflow?.id ?? '',
		`history-preview-${props.workflowVersion?.versionId ?? ''}`,
	),
);

const formattedCreatedAt = computed<string>(() => {
	if (!props.workflowVersion) {
		return '';
	}
	const { date, time } = formatTimestamp(props.workflowVersion.createdAt);
	return i18n.baseText('workflowHistory.item.createdAt', { interpolate: { date, time } });
});

const versionNameDisplay = computed(() => {
	if (!props.workflowVersion) {
		return '';
	}

	return getVersionLabel({
		workflowHistory: props.workflowVersion,
		currentVersionId: props.workflow?.versionId,
	});
});

const MAX_DESCRIPTION_LENGTH = 200;
const isDescriptionExpanded = ref(false);

const description = computed(() => props.workflowVersion?.description ?? '');
const isDescriptionLong = computed(() => description.value.length > MAX_DESCRIPTION_LENGTH);
const displayDescription = computed(() => {
	if (!isDescriptionLong.value || isDescriptionExpanded.value) {
		return description.value;
	}
	return description.value.substring(0, MAX_DESCRIPTION_LENGTH) + '... ';
});

const toggleDescription = () => {
	isDescriptionExpanded.value = !isDescriptionExpanded.value;
};

const actions = computed<Array<ActionDropdownItem<string>>>(() => {
	let filteredActions = props.actions;

	if (props.isFirstItemShown) {
		filteredActions = filteredActions.filter((action) => action.value !== 'restore');
	}

	if (props.isPublished) {
		filteredActions = filteredActions.filter((action) => action.value !== 'publish');
	} else {
		filteredActions = filteredActions.filter((action) => action.value !== 'unpublish');
	}

	return filteredActions.map((action) => ({
		id: action.value,
		label: action.label,
		disabled: action.disabled,
		divided: action.divided,
		tooltip: action.tooltip,
		trailingIcon: action.type === 'external-link' ? 'external-link' : undefined,
	}));
});

const isLoading = computed(
	() =>
		Boolean(props.pendingVersionId) && props.pendingVersionId === props.workflowVersion?.versionId,
);

const onAction = (value: string) => {
	if (!props.workflowVersion) {
		return;
	}
	const action = value as WorkflowHistoryActionTypes[number];
	emit('action', {
		action,
		id: props.workflowVersion.versionId,
		data: {
			formattedCreatedAt: formattedCreatedAt.value,
			versionName: versionNameDisplay.value,
			description: description.value,
		},
	});
};

watch(
	() => props.workflowVersion,
	() => {
		isDescriptionExpanded.value = false;
	},
);
</script>

<template>
	<div :class="$style.content">
		<WorkflowPreviewHost
			v-if="workflowVersionPreview && !props.isListLoading"
			:document-id="previewDocumentId"
			:workflow="workflowVersionPreview"
		/>
		<div v-if="props.workflowVersion" :class="$style.info">
			<div :class="$style.card">
				<div :class="$style.descriptionBox">
					<N8nTooltip v-if="versionNameDisplay" placement="right" :show-after="300">
						<template #content>
							{{ formattedCreatedAt }}
						</template>
						<div :class="$style.titleRow">
							<N8nText :class="$style.mainLine" bold color="text-dark">{{
								versionNameDisplay
							}}</N8nText>
							<WorkflowVersionEngineBadge
								:settings="props.workflowVersion.settings"
								size="xxsmall"
							/>
						</div>
					</N8nTooltip>
					<N8nText v-if="description" size="small" color="text-base">
						{{ displayDescription }}
						<N8nLink v-if="isDescriptionLong" size="small" @click="toggleDescription">
							{{
								isDescriptionExpanded
									? i18n.baseText('generic.showLess')
									: i18n.baseText('generic.showMore')
							}}
						</N8nLink>
					</N8nText>
				</div>
				<div :class="$style.actions" data-test-id="workflow-history-content-actions">
					<N8nActionDropdown
						:items="actions"
						placement="bottom-end"
						:modal="false"
						@select="onAction"
					>
						<template #activator>
							<N8nButton
								variant="outline"
								size="large"
								:loading="isLoading"
								data-test-id="action-toggle-button"
							>
								{{ i18n.baseText('workflowHistory.content.actions') }}
								<N8nIcon class="ml-3xs" icon="chevron-down" size="small" />
							</N8nButton>
						</template>
					</N8nActionDropdown>
				</div>
			</div>
		</div>
	</div>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/utils';

.content {
	position: absolute;
	display: block;
	left: 0;
	top: 0;
	width: 100%;
	height: 100%;
	overflow: auto;
}

.info {
	position: absolute;
	z-index: 1;
	top: 0;
	left: 0;
	width: 100%;
}

$descriptionBoxMaxWidth: 330px;

.card {
	display: flex;
	align-items: start;
	justify-content: space-between;
	padding: var(--spacing--sm) var(--spacing--lg) 0;
}

.descriptionBox {
	display: flex;
	flex-direction: column;
	max-width: $descriptionBoxMaxWidth;
	gap: var(--spacing--3xs);
	margin-top: var(--spacing--3xs);
	padding: var(--spacing--xs);
	border: var(--border-width) var(--border-style) var(--color--foreground);
	border-radius: var(--radius);
	background-color: var(--color--background--light-3);
}

.titleRow {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	min-width: 0;
}

.mainLine {
	display: block;
	@include utils.utils-ellipsis;
	cursor: default;
}

.actions {
	display: block;
	padding: var(--spacing--3xs);
}
</style>
