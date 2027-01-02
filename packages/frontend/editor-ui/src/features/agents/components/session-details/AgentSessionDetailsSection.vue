<script setup lang="ts">
import { N8nScrollArea, N8nText } from '@n8n/design-system';

/** One group of the session details. The container draws a line between groups. **/
const props = defineProps<{
	header?: string;
}>();

defineSlots<{
	default(): unknown;
	/** The end of the header row, such as a total. **/
	action?(): unknown;
}>();
</script>

<template>
	<section :class="$style.section">
		<div v-if="props.header || $slots.action" :class="$style.header">
			<N8nText v-if="props.header" tag="h3" step="sm" :class="$style.title">
				{{ props.header }}
			</N8nText>
			<span v-if="$slots.action" :class="$style.action">
				<slot name="action" />
			</span>
		</div>
		<N8nScrollArea type="hover" edge-fade="y" :class="$style.body">
			<slot />
		</N8nScrollArea>
	</section>
</template>

<style module lang="scss">
/** Shrinks with the card. The body then scrolls, and the header stays. **/
.section {
	position: relative;
	display: flex;
	flex-direction: column;
	min-height: 0;
	padding: var(--spacing--2xs);

	&:first-child {
		padding-top: calc(var(--spacing--2xs) + var(--spacing--3xs));
	}

	& + & {
		padding-top: var(--spacing--sm);
	}

	& + &::before {
		content: '';
		position: absolute;
		inset-block-start: 0;
		inset-inline: 0;
		border-top: var(--border-width) var(--border-style) var(--border-color--subtle);
	}
}

.body {
	flex: 1 1 auto;
	min-height: 0;
	height: auto;
}

.header {
	flex-shrink: 0;
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--2xs);
	margin-bottom: var(--spacing--2xs);
	padding: 0 var(--spacing--2xs);
}

.title {
	color: var(--text-color--subtler);
}

.action {
	display: flex;
	align-items: center;
	margin-inline-start: auto;
	font-variant-numeric: tabular-nums;
}
</style>
