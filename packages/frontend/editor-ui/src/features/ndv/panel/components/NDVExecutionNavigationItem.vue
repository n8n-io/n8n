<script setup lang="ts">
import { computed } from 'vue';
import type { ExecutionSummary } from 'n8n-workflow';
import { useI18n } from '@n8n/i18n';
import { N8nIcon, N8nSpinner, N8nText, N8nTooltip } from '@n8n/design-system';
import type { IconColor, IconName } from '@n8n/design-system';
import type { ExecutionNavigationDirection } from '@/app/constants/injectionKeys';
import { useExecutionHelpers } from '@/features/execution/executions/composables/useExecutionHelpers';

const props = defineProps<{
	direction: ExecutionNavigationDirection;
	/** The execution to open. Without it, the item loads older executions. */
	execution?: ExecutionSummary;
}>();

const emit = defineEmits<{ navigate: [direction: ExecutionNavigationDirection] }>();

const i18n = useI18n();
const executionHelpers = useExecutionHelpers();

const uiDetails = computed(() =>
	props.execution ? executionHelpers.getUIDetails(props.execution) : undefined,
);

const label = computed(() => {
	if (!props.execution) {
		return i18n.baseText('ndv.executionNavigation.loadOlder');
	}

	return props.direction === 'newer'
		? i18n.baseText('ndv.executionNavigation.newer')
		: i18n.baseText('ndv.executionNavigation.older');
});

const statusIcon = computed<{ icon: IconName; color: IconColor }>(() => {
	switch (props.execution?.status) {
		case 'success':
			return { icon: 'status-completed', color: 'success' };
		case 'error':
		case 'crashed':
			return { icon: 'status-error', color: 'danger' };
		case 'waiting':
			return { icon: 'status-waiting', color: 'secondary' };
		case 'canceled':
			return { icon: 'status-canceled', color: 'text-light' };
		case 'new':
			return { icon: 'status-new', color: 'text-light' };
		default:
			return { icon: 'status-unknown', color: 'text-light' };
	}
});
</script>

<template>
	<li :class="$style.item">
		<N8nTooltip
			:placement="direction === 'newer' ? 'bottom' : 'top'"
			:teleported="false"
			:offset="16"
		>
			<template #content>
				<div>{{ label }}</div>
				<div v-if="uiDetails">{{ uiDetails.label }}</div>
			</template>
			<button
				type="button"
				:class="$style.box"
				:aria-label="label"
				:data-test-id="`ndv-${direction}-execution`"
				:data-attr="`ndv-${direction}-execution`"
				:data-execution-id="execution?.id"
				@click="emit('navigate', direction)"
			>
				<template v-if="execution && uiDetails">
					<N8nSpinner v-if="execution.status === 'running'" size="small" />
					<N8nIcon v-else :icon="statusIcon.icon" :color="statusIcon.color" size="medium" />
					<N8nText size="small" color="text-dark" bold>{{ uiDetails.startTime }}</N8nText>
					<N8nText v-if="uiDetails.runningTime" size="small" color="text-light">
						{{ uiDetails.runningTime }}
					</N8nText>
				</template>
				<template v-else>
					<N8nIcon icon="chevron-down" color="text-light" size="medium" />
					<N8nText size="small" color="text-base">{{ label }}</N8nText>
				</template>
			</button>
		</N8nTooltip>
	</li>
</template>

<style lang="scss" module>
.item {
	display: flex;
	pointer-events: all;
}

.box {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	padding: var(--spacing--3xs) var(--spacing--xs);
	border: var(--border);
	border-radius: var(--radius--lg);
	background-color: var(--node--color--background);
	white-space: nowrap;
	cursor: pointer;
	transform: scale(0.9);
	transition: transform 0.2s cubic-bezier(0.19, 1, 0.22, 1);

	&:hover,
	&:focus-visible {
		transform: scale(1);
	}
}
</style>
