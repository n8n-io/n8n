<script setup lang="ts">
import { N8nButton } from '@n8n/design-system';
</script>

<template>
	<div :class="$style.demoRow">
		<N8nButton size="xsmall">xsmall</N8nButton>
		<N8nButton size="small">small</N8nButton>
		<N8nButton size="medium">medium</N8nButton>
		<N8nButton size="large">large</N8nButton>
		<N8nButton size="xlarge">xlarge</N8nButton>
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
