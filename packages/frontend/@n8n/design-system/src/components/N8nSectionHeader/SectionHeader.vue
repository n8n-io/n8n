<script setup lang="ts">
import N8nText from '../N8nText';

export interface Props {
	/**
	 * The title/label for the section
	 */
	title: string;
	/**
	 * Whether to show a bottom border
	 */
	bordered?: boolean;
}

withDefaults(defineProps<Props>(), {
	bordered: false,
});
</script>

<template>
	<div :class="[$style.header, { [$style.bordered]: bordered }]">
		<N8nText
			:class="$style.title"
			size="small"
			weight="bold"
			color="text-dark"
			data-test-id="section-header-title"
		>
			{{ title }}
		</N8nText>
		<span v-if="$slots.titleSuffix" :class="$style.titleSuffix">
			<slot name="titleSuffix" />
		</span>
		<div v-if="$slots.actions" :class="$style.actions">
			<slot name="actions" />
		</div>
	</div>
</template>

<style lang="scss" module>
.header {
	display: flex;
	align-items: center;
	justify-content: space-between;
	min-height: 26px;
	padding-bottom: var(--spacing--4xs);
}

.bordered {
	border-bottom: var(--border);
}

.title {
	flex: 0 0 auto;
}

.titleSuffix {
	display: inline-flex;
	align-items: center;
	margin-inline: var(--spacing--3xs) auto;

	// A consumer can pass the slot and render nothing in it
	&:empty {
		display: none;
	}
}

.actions {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
	margin-left: auto;
	padding-left: var(--spacing--xs);

	// Style all buttons and action dropdowns to have consistent icon colors
	:global(.n8n-icon-button),
	:global(.action-dropdown-container .button) {
		color: var(--color--text--shade-1);

		&:hover {
			color: var(--color--primary);
		}
	}
}
</style>
