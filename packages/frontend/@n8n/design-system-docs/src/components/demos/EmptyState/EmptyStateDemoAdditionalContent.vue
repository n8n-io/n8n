<script setup lang="ts">
import { N8nButton, N8nEmptyState, N8nIcon } from '@n8n/design-system';
</script>

<template>
	<N8nEmptyState
		:icon="{ type: 'icon', value: 'key-round' }"
		heading="Add your first credential"
		description="Credentials let your workflows connect to other services."
	>
		<template #additionalContent>
			<N8nButton variant="ghost" class="mr-2xs">
				Learn more <N8nIcon icon="arrow-up-right" />
			</N8nButton>
			<N8nButton variant="solid">Add credential</N8nButton>
		</template>
	</N8nEmptyState>
</template>
