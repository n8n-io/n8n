<script setup lang="ts">
import { ref } from 'vue';
import { N8nCollapsiblePanel, N8nText } from '@n8n/design-system';

const configOpen = ref(true);
const runOpen = ref(false);
</script>

<template>
	<div :class="$style.wrapper">
		<N8nCollapsiblePanel v-model="configOpen" title="Configuration">
			<div :class="$style.content">
				<N8nText size="small">
					When <N8nText size="small" bold>AI Agent</N8nText> receives this input:
				</N8nText>
				<N8nText size="small" color="text-light">"Summarize the last 5 support tickets."</N8nText>
			</div>
		</N8nCollapsiblePanel>
		<N8nCollapsiblePanel v-model="runOpen" title="Last run">
			<div :class="$style.content">
				<N8nText size="small">Passed in 2.4s</N8nText>
				<N8nText size="small" color="text-light">Correctness score: 0.92</N8nText>
			</div>
		</N8nCollapsiblePanel>
	</div>
</template>

<style module lang="scss">
.wrapper {
	display: flex;
	flex-direction: column;
	width: 100%;
	max-width: 480px;
}

.content {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
}
</style>
