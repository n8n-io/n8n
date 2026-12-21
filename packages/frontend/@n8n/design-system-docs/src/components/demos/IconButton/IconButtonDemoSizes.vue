<script setup lang="ts">
import { N8nIconButton, N8nTooltip } from '@n8n/design-system';
</script>

<template>
	<div :class="$style.sizes">
		<N8nTooltip content="Close panel">
			<N8nIconButton icon="x" size="xsmall" variant="ghost" aria-label="Close panel" />
		</N8nTooltip>
		<N8nTooltip content="Close panel">
			<N8nIconButton icon="x" size="small" variant="ghost" aria-label="Close panel" />
		</N8nTooltip>
		<N8nTooltip content="Close panel">
			<N8nIconButton icon="x" size="medium" variant="ghost" aria-label="Close panel" />
		</N8nTooltip>
		<N8nTooltip content="Close panel">
			<N8nIconButton icon="x" size="large" variant="ghost" aria-label="Close panel" />
		</N8nTooltip>
	</div>
</template>

<style module>
.sizes {
	display: flex;
	align-items: center;
	gap: var(--spacing--sm);
}
</style>
