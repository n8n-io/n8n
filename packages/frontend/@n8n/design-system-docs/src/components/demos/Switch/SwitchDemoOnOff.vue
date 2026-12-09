<script setup lang="ts">
import { ref } from 'vue';
import { N8nSwitch2 } from '@n8n/design-system';

const saveManualExecutions = ref(true);
const retryOnFail = ref(false);
</script>

<template>
	<div :class="$style.stack">
		<N8nSwitch2
			id="switch-on-off-manual"
			v-model="saveManualExecutions"
			label="Save manual executions"
		/>
		<N8nSwitch2 id="switch-on-off-retry" v-model="retryOnFail" label="Retry on fail" />
	</div>
</template>

<style module lang="scss">
.stack {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}
</style>
