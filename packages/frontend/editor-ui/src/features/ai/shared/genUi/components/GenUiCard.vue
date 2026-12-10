<script setup lang="ts">
import { N8nText } from '@n8n/design-system';

defineProps<{
	title?: string;
	subtitle?: string;
}>();
</script>

<template>
	<div :class="$style.card" data-test-id="gen-ui-card">
		<div v-if="title || subtitle" :class="$style.header">
			<N8nText v-if="title" step="sm" bold>{{ title }}</N8nText>
			<N8nText v-if="subtitle" step="xs" color="text-light">{{ subtitle }}</N8nText>
		</div>
		<div :class="$style.body">
			<slot />
		</div>
	</div>
</template>

<style lang="scss" module>
.card {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
	padding: var(--spacing--md);
	color: var(--text-color);
	background-color: var(--background--surface);
	background-clip: padding-box;
	border: var(--border);
	border-radius: var(--radius--md);
	box-shadow: var(--shadow--xs);
}

.header {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	min-width: 0;
}
</style>
