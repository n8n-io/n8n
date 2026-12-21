<script setup lang="ts">
import { ref } from 'vue';
import { N8nButton } from '@n8n/design-system';

const count = ref(0);

function increment() {
	count.value += 1;
}
</script>

<template>
	<div :class="$style.demoRow">
		<N8nButton label="Run workflow" @click="increment" />
		<span role="status">Runs: {{ count }}</span>
	</div>
</template>

<style module>
.demoRow {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--sm);
}
</style>
