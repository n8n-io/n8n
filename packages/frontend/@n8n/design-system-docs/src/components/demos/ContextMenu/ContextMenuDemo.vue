<script setup lang="ts">
import { ref } from 'vue';
import { N8nContextMenu, type ContextMenuNode } from '@n8n/design-system';

const selected = ref('');
const items: Array<ContextMenuNode<string>> = [
	{ type: 'item', id: 'copy', label: 'Copy' },
	{ type: 'item', id: 'duplicate', label: 'Duplicate' },
];

function select(action: string) {
	selected.value = action;
}
</script>

<template>
	<div>
		<N8nContextMenu :items="items" @select="select">
			<template #trigger>
				<div :class="$style.target" tabindex="0">Right-click to view workflow actions.</div>
			</template>
		</N8nContextMenu>
		<p v-if="selected" role="status">Selected action: {{ selected }}</p>
	</div>
</template>

<style module>
.target {
	padding: var(--spacing--lg);
	border: var(--border);
	border-radius: var(--radius);
}
</style>
