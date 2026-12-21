<script setup lang="ts">
import { N8nText } from '@n8n/design-system';
</script>

<template>
	<div :class="$style.demoText">
		<N8nText tag="p" step="lg" bold>Workflow details</N8nText>
		<N8nText tag="p">Connect your apps and automate a task.</N8nText>
		<N8nText tag="p" step="sm" color="text-light"> Last updated a few minutes ago. </N8nText>
		<N8nText tag="p" step="sm" color="success"> All changes are saved. </N8nText>
	</div>
</template>

<style module>
.demoText {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	width: 100%;
}

.demoText > * {
	margin: 0;
}
</style>
