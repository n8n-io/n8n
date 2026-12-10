<script setup lang="ts">
import { N8nEmptyState } from '@n8n/design-system';
</script>

<template>
	<div :class="$style.row">
		<N8nEmptyState
			:class="$style.item"
			:icon="{ type: 'icon', value: 'folder' }"
			heading="No folders yet"
			description="Use folders to group your workflows."
		/>
		<N8nEmptyState
			:class="$style.item"
			:icon="{ type: 'emoji', value: '🚀' }"
			heading="Launch your project"
			description="Add a workflow to get started."
		/>
	</div>
</template>

<style module lang="scss">
.row {
	display: flex;
	flex-wrap: wrap;
	gap: var(--spacing--md);
	width: 100%;
}

.item {
	flex: 1 1 240px;
}
</style>
