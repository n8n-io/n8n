<script setup lang="ts">
import { N8nIcon, N8nTooltip } from '@n8n/design-system';

type WorkflowSettingsRowTitleProps = {
	title: string;
	/** Help text for the tooltip. Use the `tooltip` slot for rich content. */
	tooltip?: string;
	disabled?: boolean;
	/** The id of the control that this title labels. */
	labelFor?: string;
	/** Marks a row that depends on the row above it. */
	nested?: boolean;
};

defineProps<WorkflowSettingsRowTitleProps>();

defineSlots<{
	/** Content between the title and the help icon, for example a badge. */
	default?: () => unknown;
	/** Content after the help icon. */
	trailing?: () => unknown;
	tooltip?: () => unknown;
}>();
</script>

<template>
	<div :class="[$style.title, { [$style.disabled]: disabled }]">
		<span v-if="nested" :class="$style.connector" aria-hidden="true">└─</span>
		<label v-if="labelFor" :for="labelFor" :class="$style.text">{{ title }}</label>
		<span v-else :class="$style.text">{{ title }}</span>
		<slot />
		<N8nTooltip v-if="tooltip || $slots.tooltip" placement="top">
			<template #content>
				<slot name="tooltip">
					<div>{{ tooltip }}</div>
				</slot>
			</template>
			<N8nIcon :class="$style.help" icon="circle-help" data-test-id="workflow-settings-help-icon" />
		</N8nTooltip>
		<slot name="trailing" />
	</div>
</template>

<style module lang="scss">
.title {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
	min-width: 0;
}

.disabled {
	opacity: 0.5;
}

.text {
	min-width: 0;
}

.connector {
	flex-shrink: 0;
	color: var(--color--text--tint-1);
}

// The help icon shows only when the pointer is on the title, to keep the list quiet.
.help {
	display: inline-flex;
	flex-shrink: 0;
	opacity: 0;
	transition: opacity 0.3s ease;

	.title:hover & {
		opacity: 1;
	}
}
</style>
