<script setup lang="ts">
import { N8nIconButton, N8nTooltip } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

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

const i18n = useI18n();
</script>

<template>
	<div :class="[$style.title, { [$style.disabled]: disabled }]">
		<span v-if="nested" :class="$style.connector" aria-hidden="true">└─</span>
		<!-- Only the title is in the label, so the help button does not add to the control name. -->
		<label v-if="labelFor" :for="labelFor" :class="$style.text">{{ title }}</label>
		<span v-else :class="$style.text">{{ title }}</span>
		<slot />
		<N8nTooltip v-if="tooltip || $slots.tooltip" as-child placement="top">
			<template #content>
				<slot name="tooltip">
					<div>{{ tooltip }}</div>
				</slot>
			</template>
			<N8nIconButton
				variant="ghost"
				size="xsmall"
				icon="circle-help"
				icon-size="medium"
				:class="$style.help"
				:aria-label="i18n.baseText('workflowSettings.helpIcon.label', { interpolate: { title } })"
				data-test-id="workflow-settings-help-icon"
			/>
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

// The help icon shows only when the pointer is on the title or the icon has keyboard focus,
// to keep the list quiet.
.help {
	flex-shrink: 0;
	opacity: 0;
	transition: opacity 0.3s ease;

	.title:hover &,
	&:focus-visible {
		opacity: 1;
	}
}
</style>
