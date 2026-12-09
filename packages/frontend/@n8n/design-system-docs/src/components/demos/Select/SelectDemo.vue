<script setup lang="ts">
import { ref } from 'vue';
import { N8nSelect2 } from '@n8n/design-system';

const environment = ref('staging');
const items = [
	{ label: 'Development', value: 'development' },
	{ label: 'Staging', value: 'staging' },
	{ label: 'Production', value: 'production' },
];
</script>

<template>
	<N8nSelect2
		v-model="environment"
		:items="items"
		placeholder="Select environment"
		aria-label="Environment"
	/>
</template>
