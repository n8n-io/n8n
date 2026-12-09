<script setup lang="ts">
import { N8nText } from '@n8n/design-system';
</script>

<template>
	<div :class="$style.demoText">
		<N8nText tag="p" color="text-dark">Slack: send message</N8nText>
		<N8nText tag="p" color="text-base">Sends a message to a channel or user.</N8nText>
		<N8nText tag="p" step="sm" color="text-light">Last updated 3 weeks ago</N8nText>
		<N8nText tag="p" step="sm" color="success">All changes are saved.</N8nText>
		<N8nText tag="p" step="sm" color="warning">This credential expires in 2 days.</N8nText>
		<N8nText tag="p" step="sm" color="danger">The workflow could not be saved.</N8nText>
	</div>
</template>

<style module>
.demoText {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	width: 100%;
}

.demoText > * {
	margin: 0;
}
</style>
