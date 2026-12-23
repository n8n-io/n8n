<script setup lang="ts">
import { N8nText } from '@n8n/design-system';

/** One group of the session details. The container draws a line between groups. **/
const props = defineProps<{
	header?: string;
}>();
</script>

<template>
	<section :class="$style.section">
		<N8nText v-if="props.header" tag="h3" step="sm" :class="$style.header">
			{{ props.header }}
		</N8nText>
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
	margin-bottom: var(--spacing--2xs);
	padding: 0 var(--spacing--2xs);
	color: var(--text-color--subtler);
}
</style>
