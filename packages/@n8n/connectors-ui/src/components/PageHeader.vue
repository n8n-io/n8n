<script setup lang="ts">
import { N8nHeading, N8nText } from '@n8n/design-system';

defineProps<{ title: string; description?: string }>();
</script>

<template>
	<header :class="$style.header">
		<div :class="$style.text">
			<slot name="before" />
			<N8nHeading tag="h1" size="2xlarge">{{ title }}</N8nHeading>
			<N8nText v-if="description" color="text-light">{{ description }}</N8nText>
		</div>
		<div v-if="$slots.actions" :class="$style.actions">
			<slot name="actions" />
		</div>
	</header>
</template>

<style module>
.header {
	display: flex;
	align-items: flex-start;
	justify-content: space-between;
	gap: var(--spacing--md);
	margin-bottom: var(--spacing--lg);
}

.text {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
}

.actions {
	display: flex;
	flex-shrink: 0;
	gap: var(--spacing--2xs);
}
</style>
