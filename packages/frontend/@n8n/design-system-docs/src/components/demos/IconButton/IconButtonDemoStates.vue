<script setup lang="ts">
import { N8nIconButton, N8nTooltip } from '@n8n/design-system';
</script>

<template>
	<div :class="$style.states">
		<N8nTooltip content="Refresh results">
			<N8nIconButton icon="refresh-cw" variant="outline" aria-label="Refresh results" />
		</N8nTooltip>
		<N8nTooltip content="Refreshing results">
			<N8nIconButton
				icon="refresh-cw"
				variant="outline"
				loading
				aria-label="Refreshing results"
				aria-busy="true"
			/>
		</N8nTooltip>
		<N8nIconButton icon="refresh-cw" variant="outline" disabled aria-label="Refresh results" />
	</div>
</template>

<style module>
.states {
	display: flex;
	gap: var(--spacing--sm);
}
</style>
