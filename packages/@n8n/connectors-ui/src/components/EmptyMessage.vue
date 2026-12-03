<script setup lang="ts">
import { N8nText } from '@n8n/design-system';

defineProps<{ message: string }>();
</script>

<template>
	<div :class="$style.empty" data-test-id="empty-message">
		<N8nText color="text-light">{{ message }}</N8nText>
		<slot />
	</div>
</template>

<style module>
.empty {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--spacing--sm);
	padding: var(--spacing--xl) var(--spacing--md);
	border: var(--border);
	border-style: dashed;
	border-radius: var(--radius--lg);
	text-align: center;
}
</style>
