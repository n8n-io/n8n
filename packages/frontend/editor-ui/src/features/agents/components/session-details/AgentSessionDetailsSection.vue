<script setup lang="ts">
import { N8nText } from '@n8n/design-system';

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
		<slot />
	</section>
</template>

<style module lang="scss">
.section {
	position: relative;
	display: flex;
	flex-direction: column;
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
		top: 0;
		left: 0;
		right: 0;
		border-top: var(--border-width) var(--border-style) var(--border-color--subtle);
	}
}

.header {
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
	margin-left: auto;
	font-variant-numeric: tabular-nums;
}
</style>
