<script setup lang="ts">
import { ref } from 'vue';
import { N8nDropdownMenu } from '@n8n/design-system';

const selected = ref('');
const items = [
  { id: 'rename', label: 'Rename' },
  { id: 'duplicate', label: 'Duplicate' },
];

function select(action: string) {
  selected.value = action;
}
</script>

<template>
  <N8nDropdownMenu :items="items" aria-label="Workflow actions" @select="select" />
  <p role="status">{{ selected ? `Selected action: ${selected}` : 'Choose a workflow action.' }}</p>
</template>
