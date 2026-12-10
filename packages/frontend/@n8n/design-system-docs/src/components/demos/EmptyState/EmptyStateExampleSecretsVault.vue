<script setup lang="ts">
import { N8nButton, N8nEmptyState, N8nIcon } from '@n8n/design-system';
</script>

<template>
	<N8nEmptyState
		:icon="{
			type: 'cards',
			center: 'vault',
			sides: ['cloud', 'server', 'lock', 'database', 'shield'],
		}"
		heading="Add an external secrets vault"
		description="Manage credentials across multiple environments by adding an external secrets store. Keep sensitive credential information in your vault for added security."
	>
		<template #additionalContent>
			<N8nButton variant="ghost" class="mr-2xs">
				Learn more <N8nIcon icon="arrow-up-right" />
			</N8nButton>
			<N8nButton variant="solid">Add secrets store</N8nButton>
		</template>
	</N8nEmptyState>
</template>
