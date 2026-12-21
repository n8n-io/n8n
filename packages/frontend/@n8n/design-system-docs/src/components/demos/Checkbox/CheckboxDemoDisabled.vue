<script setup lang="ts">
import { N8nCheckbox } from '@n8n/design-system';
</script>

<template>
	<div :class="$style.stack">
		<N8nCheckbox id="checkbox-disabled-retry" :model-value="false" disabled label="Retry on fail" />
		<N8nCheckbox
			id="checkbox-disabled-always-output"
			:model-value="true"
			disabled
			label="Always output data"
		/>
	</div>
</template>

<style module lang="scss">
.stack {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
}
</style>
