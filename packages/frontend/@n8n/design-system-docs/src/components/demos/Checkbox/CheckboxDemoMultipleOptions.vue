<script setup lang="ts">
import { ref } from 'vue';
import { N8nCheckbox } from '@n8n/design-system';

const events = ref({
	started: true,
	succeeded: true,
	failed: false,
});
</script>

<template>
	<div role="group" aria-labelledby="checkbox-demo-events" :class="$style.stack">
		<span id="checkbox-demo-events" :class="$style.title">Workflow events</span>
		<N8nCheckbox
			id="checkbox-multiple-started"
			v-model="events.started"
			label="Execution started"
		/>
		<N8nCheckbox
			id="checkbox-multiple-succeeded"
			v-model="events.succeeded"
			label="Execution succeeded"
		/>
		<N8nCheckbox id="checkbox-multiple-failed" v-model="events.failed" label="Execution failed" />
	</div>
</template>

<style module lang="scss">
.stack {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
}

.title {
	font-size: var(--font-size--sm);
	font-weight: var(--font-weight--bold);
}
</style>
