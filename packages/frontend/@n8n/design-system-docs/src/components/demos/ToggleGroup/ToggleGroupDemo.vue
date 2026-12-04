<script setup lang="ts">
import { ref } from 'vue';
import { N8nToggleGroup, N8nToggle } from '@n8n/design-system';

const heading = ref('h1');
</script>

<template>
	<N8nToggleGroup v-model="heading" type="single" variant="outline" aria-label="Heading level">
		<template #default="{ variant, size, disabled }">
			<N8nToggle
				value="h1"
				label="Heading 1"
				icon="heading-1"
				:variant="variant"
				:size="size"
				:disabled="disabled"
			/>
			<N8nToggle
				value="h2"
				label="Heading 2"
				icon="heading-2"
				:variant="variant"
				:size="size"
				:disabled="disabled"
			/>
			<N8nToggle
				value="h3"
				label="Heading 3"
				icon="heading-3"
				:variant="variant"
				:size="size"
				:disabled="disabled"
			/>
		</template>
	</N8nToggleGroup>
</template>
