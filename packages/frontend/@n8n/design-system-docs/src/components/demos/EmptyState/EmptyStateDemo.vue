<script setup lang="ts">
import { N8nEmptyState } from '@n8n/design-system';
</script>

<template>
	<N8nEmptyState
		:icon="{ type: 'icon', value: 'network' }"
		heading="Create your first workflow"
		description="Automate your tasks with a workflow."
		button-text="Create workflow"
		button-variant="solid"
		button-icon="plus"
	/>
</template>
