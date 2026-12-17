<script setup lang="ts">
import { computed, ref, onMounted } from 'vue';
import type { ActionDropdownItem, UserAction } from '@n8n/design-system';
import type {
	WorkflowHistory,
	WorkflowVersionId,
	WorkflowHistoryActionTypes,
} from '@n8n/rest-api-client/api/workflowHistory';
// Experiment cleanup (169_clarify_publishing): restore `useI18n` from '@n8n/i18n' and `const i18n = useI18n();`
import { useClarifyPublishingI18n } from '@/experiments/clarifyPublishing/composables/useClarifyPublishingI18n';
// EOF Experiment cleanup
import type { IUser } from 'n8n-workflow';

import { N8nActionDropdown, N8nIconButton, N8nTooltip, N8nText } from '@n8n/design-system';
import {
	getLastPublishedVersion,
	formatTimestamp,
	getVersionLabel,
} from '@/features/workflows/workflowHistory/utils';
import { useUsersStore } from '@n8n/stores/users.store';
import type {
	WorkflowHistoryAction,
	WorkflowHistoryVersionStatus,
} from '@/features/workflows/workflowHistory/types';
import WorkflowVersionStatusIndicator from './WorkflowVersionStatusIndicator.vue';
import WorkflowHistoryPublishedTooltip from './WorkflowHistoryPublishedTooltip.vue';
import WorkflowVersionEngineBadge from './WorkflowVersionEngineBadge.vue';

const props = withDefaults(
	defineProps<{
		item: WorkflowHistory;
		index: number;
		compareWith?: { name: string; versionId: WorkflowVersionId } | null;
		actions: Array<UserAction<IUser>>;
		isSelected?: boolean;
		isPublished?: boolean;
		isGrouped?: boolean;
		isPending?: boolean;
		isWorkflowDiffsEnabled?: boolean;
	}>(),
	{
		compareWith: null,
		isSelected: false,
		isPublished: false,
		isGrouped: false,
		isPending: false,
		isWorkflowDiffsEnabled: false,
	},
);
const emit = defineEmits<{
	action: [value: WorkflowHistoryAction];
	preview: [value: { event: MouseEvent; id: WorkflowVersionId }];
	mounted: [value: { index: number; offsetTop: number; isSelected: boolean }];
	compare: [value: { id: WorkflowVersionId }];
}>();

// Experiment cleanup (169_clarify_publishing)
const i18n = useClarifyPublishingI18n();
// EOF Experiment cleanup
const usersStore = useUsersStore();

const actionsVisible = ref(false);
const itemElement = ref<HTMLElement | null>(null);

const formattedCreatedAt = computed<string>(() => {
	const { date, time } = formatTimestamp(props.item.createdAt);
	return i18n.baseText('workflowHistory.item.createdAt', { interpolate: { date, time } });
});

const authorLabel = computed<string>(() => {
	const allAuthors = props.item.authors.split(', ');
	let displayLabel = allAuthors[0];

	if (allAuthors.length > 1) {
		displayLabel = `${displayLabel} + ${allAuthors.length - 1}`;
	}

	return displayLabel;
});

const versionName = computed(() => {
	const currentVersionId = props.index === 0 ? props.item.versionId : undefined;

	return getVersionLabel({
		workflowHistory: props.item,
		currentVersionId,
	});
});

const versionStatus = computed<WorkflowHistoryVersionStatus>(() => {
	if (props.isPublished) {
		return 'published';
	}

	return props.index === 0 ? 'latest' : 'default';
});

const getPublishedUserName = (userId: string | undefined | null) => {
	if (!userId) {
		return null;
	}
	const user = usersStore.usersById[userId];
	return user?.fullName ?? user?.email ?? null;
};

const wrapperProps = computed(() => {
	const lastPublishedVersion = getLastPublishedVersion(props.item.workflowPublishHistory);
	if (!lastPublishedVersion) {
		return null;
	}

	const publishedBy = getPublishedUserName(lastPublishedVersion.userId);
	return {
		label: versionName.value,
		status: versionStatus.value,
		publishInfo: {
			publishedBy,
			publishedAt: lastPublishedVersion.createdAt,
			isCurrentlyPublished: props.isPublished,
		},
	};
});

const isCompareDisabled = computed(() => !props.compareWith?.versionId);

const compareTooltipLines = computed(() => {
	if (!props.compareWith?.name) {
		return null;
	}

	const compareName = props.isSelected ? versionName.value : props.compareWith.name;
	const withName = props.isSelected ? props.compareWith.name : versionName.value;

	return {
		compareLine: i18n.baseText('workflowHistory.item.compareTooltip.compareLine', {
			interpolate: { name: compareName },
		}),
		withLine: i18n.baseText('workflowHistory.item.compareTooltip.withLine', {
			interpolate: { name: withName },
		}),
	};
});

const dropdownItems = computed<Array<ActionDropdownItem<string>>>(() =>
	props.actions.map((action) => ({
		id: action.value,
		label: action.label,
		disabled: action.disabled,
		divided: action.divided,
		tooltip: action.tooltip,
		trailingIcon: action.type === 'external-link' ? 'external-link' : undefined,
	})),
);

const onAction = (value: string) => {
	const action = value as WorkflowHistoryActionTypes[number];
	emit('action', {
		action,
		id: props.item.versionId,
		data: {
			formattedCreatedAt: formattedCreatedAt.value,
			versionName: versionName.value,
			description: props.item.description,
		},
	});
};

const onVisibleChange = (visible: boolean) => {
	actionsVisible.value = visible;
};

const onItemClick = (event: MouseEvent) => {
	emit('preview', { event, id: props.item.versionId });
};

const onCompareClick = () => {
	if (!props.compareWith?.versionId) {
		return;
	}
	emit('compare', { id: props.compareWith.versionId });
};

onMounted(() => {
	emit('mounted', {
		index: props.index,
		offsetTop: itemElement.value?.offsetTop ?? 0,
		isSelected: props.isSelected,
	});
});
</script>
<template>
	<component
		:is="wrapperProps ? WorkflowHistoryPublishedTooltip : 'span'"
		v-bind="wrapperProps ?? {}"
	>
		<li
			ref="itemElement"
			data-test-id="workflow-history-list-item"
			role="button"
			:class="{
				[$style.item]: true,
				[$style.selected]: props.isSelected,
				[$style.actionsVisible]: actionsVisible,
				[$style.grouped]: props.isGrouped,
				[$style.firstItem]: props.index === 0,
			}"
			@click="onItemClick"
		>
			<!-- Timeline column -->
			<span :class="$style.timelineColumn">
				<WorkflowVersionStatusIndicator v-if="!props.isGrouped" :status="versionStatus" />
			</span>

			<div :class="$style.wrapper">
				<div :class="$style.content">
					<div :class="$style.mainRow">
						<N8nText size="small" :bold="true" color="text-dark" :class="$style.mainLine">
							{{ versionName }}
							<template v-if="props.isPublished">
								({{ i18n.baseText('workflowHistory.item.active') }})
							</template>
						</N8nText>
						<WorkflowVersionEngineBadge :settings="props.item.settings" />
					</div>
					<div :class="$style.metaRow">
						<N8nText size="small" color="text-base" :class="$style.metaAuthor">
							{{ authorLabel }},
						</N8nText>
						<N8nText tag="time" size="small" color="text-base" :class="$style.metaTime">
							{{ formattedCreatedAt }}
						</N8nText>
					</div>
				</div>
				<N8nTooltip
					v-if="props.isWorkflowDiffsEnabled"
					:disabled="isCompareDisabled"
					placement="top"
					:content-class="$style.compareTooltipContent"
				>
					<template v-if="compareTooltipLines" #content>
						<div :class="$style.compareTooltip">
							<span :class="$style.compareTooltipLine">{{ compareTooltipLines.compareLine }}</span>
							<span :class="$style.compareTooltipLine">{{ compareTooltipLines.withLine }}</span>
						</div>
					</template>
					<N8nIconButton
						variant="ghost"
						icon="file-diff"
						:disabled="isCompareDisabled"
						:class="$style.compareButton"
						data-test-id="workflow-history-compare-item-button"
						@click.stop="onCompareClick"
					/>
				</N8nTooltip>
				<!-- Replaces the menu while an action on this version runs, so the row shows progress. -->
				<span v-if="props.isPending" :class="$style.actions" @click.stop>
					<N8nIconButton
						variant="ghost"
						icon="ellipsis-12"
						size="small"
						icon-size="small"
						loading
						:aria-label="i18n.baseText('workflowHistory.content.actions')"
						data-test-id="workflow-history-list-item-pending"
					/>
				</span>
				<span
					v-else
					:class="$style.actions"
					data-test-id="workflow-history-list-item-actions"
					@click.stop
				>
					<N8nActionDropdown
						:items="dropdownItems"
						activator-icon="ellipsis-12"
						activator-size="small"
						activator-icon-size="small"
						placement="bottom-end"
						:modal="false"
						@select="onAction"
						@visible-change="onVisibleChange"
					/>
				</span>
			</div>
		</li>
	</component>
</template>
<style module lang="scss">
@use './timeline' as *;

$hoverBackground: var(--color--background--light-1);

.item {
	display: flex;
	position: relative;
	align-items: center;
	justify-content: space-between;
	padding: 0 var(--spacing--3xs);
	line-height: var(--line-height--xl);
	border-radius: var(--radius);
	cursor: pointer;

	&:not(.grouped) {
		&.selected,
		&:hover {
			background-color: $hoverBackground;
		}
	}

	// The gap above the item. The timeline line spans it.
	--timeline-gap: var(--spacing--lg);
	margin-top: var(--timeline-gap);

	&.firstItem {
		margin-top: 0;
	}

	// Grouped items have a smaller gap
	&.grouped {
		--timeline-gap: var(--spacing--xs);

		.wrapper {
			border-radius: var(--radius);
		}

		&.selected .wrapper,
		&:hover .wrapper {
			background-color: $hoverBackground;
		}
	}
}

.wrapper {
	display: flex;
	flex: 1;
	align-items: center;
	min-width: 0;
}

.timelineColumn {
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	width: var(--spacing--lg);
	min-width: var(--spacing--lg);
	position: relative;
	align-self: stretch;

	@include timeline-line;

	// Grouped items have no dot, so the line runs through.
	.item:not(.grouped) & {
		--timeline-hole: var(--spacing--2xs);
	}

	// Nothing is above the first item, so no line runs above its dot.
	.firstItem &::before {
		display: none;
	}
}

.content {
	display: flex;
	flex-direction: column;
	padding: var(--spacing--3xs);
	flex: 1 1 auto;
	min-width: 0;
}

.mainRow {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.mainLine {
	// Fill the row so the engine badge sits at the right edge.
	flex: 1 1 auto;
	min-width: 0;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}

.metaRow {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: var(--spacing--5xs);
	margin-top: var(--spacing--5xs);
	min-width: 0;
}

.metaAuthor {
	min-width: 0;
	overflow-wrap: anywhere;
}

.metaTime {
	white-space: nowrap;
	flex-shrink: 0;
}

.actions {
	display: block;
	padding: var(--spacing--3xs);
	flex-shrink: 0;
	align-self: center;
}

.compareButton {
	flex-shrink: 0;
}

.compareTooltip {
	text-align: start;
}

.compareTooltipContent {
	max-width: min(32ch, 80vw);
}

.compareTooltipLine {
	display: block;
}
</style>
