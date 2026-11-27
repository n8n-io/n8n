<script setup lang="ts">
import { ref } from 'vue';
import { N8nCard, N8nText } from '@n8n/design-system';

const opened = ref('');

/** Open the workflow. The card calls this for click, Enter, and Space. */
function openWorkflow(name: string) {
	opened.value = name;
}
</script>

<template>
	<div :class="$style.wrapper">
		<N8nCard
			hoverable
			role="button"
			tabindex="0"
			@click="openWorkflow('Daily sales report')"
			@keydown.enter.prevent="openWorkflow('Daily sales report')"
			@keydown.space.prevent="openWorkflow('Daily sales report')"
		>
			<template #header>
				<N8nText tag="h3" bold>Daily sales report</N8nText>
			</template>
			<N8nText size="small" color="text-light">Last updated 3 weeks ago</N8nText>
		</N8nCard>
		<N8nText size="small" color="text-light" aria-live="polite">
			{{ opened ? `Opened: ${opened}` : 'Click the card or focus it and press Enter.' }}
		</N8nText>
	</div>
</template>

<style module lang="scss">
.wrapper {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	width: 100%;
}
</style>
