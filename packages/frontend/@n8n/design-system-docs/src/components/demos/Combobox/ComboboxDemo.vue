<script setup lang="ts">
import { ref } from 'vue';
import { N8nCombobox2 } from '@n8n/design-system';

const status = ref('active');
const items = [
	{ label: 'Active', value: 'active' },
	{ label: 'Inactive', value: 'inactive' },
	{ label: 'Draft', value: 'draft' },
];
</script>

<template>
	<N8nCombobox2
		v-model="status"
		:items="items"
		placeholder="Search status..."
		aria-label="Workflow status"
	/>
</template>
