<script setup lang="ts">
import { ref } from 'vue';
import { N8nSwitch2 } from '@n8n/design-system';

const ignoreSsl = ref(false);
const savePastExecutions = ref(true);
</script>

<template>
	<div :class="$style.stack">
		<N8nSwitch2
			id="switch-sizes-small"
			v-model="ignoreSsl"
			label="Ignore SSL issues"
			size="small"
		/>
		<N8nSwitch2
			id="switch-sizes-large"
			v-model="savePastExecutions"
			label="Save successful executions"
			size="large"
		/>
	</div>
</template>

<style module lang="scss">
.stack {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}
</style>
