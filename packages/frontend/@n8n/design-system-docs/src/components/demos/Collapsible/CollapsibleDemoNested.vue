<script setup lang="ts">
import { ref } from 'vue';
import { N8nCollapsiblePanel, N8nText } from '@n8n/design-system';

const conditionsOpen = ref(true);
const combineOpen = ref(true);
const optionsOpen = ref(false);
</script>

<template>
	<div :class="$style.stack">
		<N8nCollapsiblePanel v-model="conditionsOpen" title="Conditions">
			<div :class="$style.body">
				<N8nText size="small">Route items where status is equal to "active".</N8nText>
				<N8nCollapsiblePanel v-model="combineOpen" title="Combine conditions">
					<div>
						<N8nText size="small" color="text-light">AND</N8nText>
					</div>
				</N8nCollapsiblePanel>
			</div>
		</N8nCollapsiblePanel>
		<N8nCollapsiblePanel v-model="optionsOpen" title="Options">
			<div>
				<N8nText size="small" color="text-light">Ignore case</N8nText>
			</div>
		</N8nCollapsiblePanel>
		<N8nCollapsiblePanel title="Fallback output" disabled>
			<div>
				<N8nText size="small" color="text-light">None</N8nText>
			</div>
		</N8nCollapsiblePanel>
	</div>
</template>

<style module lang="scss">
.stack {
	display: flex;
	flex-direction: column;
	width: 100%;
	max-width: 400px;
}

.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
}
</style>
