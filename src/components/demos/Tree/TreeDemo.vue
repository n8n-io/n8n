<script setup lang="ts">
import { ref } from 'vue';
import { N8nTree2, type TreeBranch } from '@n8n/design-system';

const selected = ref<string[]>([]);
const items: TreeBranch[] = [
  {
    id: 'workflows',
    label: 'Workflows',
    children: [
      { id: 'daily-report', label: 'Daily report' },
      { id: 'customer-sync', label: 'Customer sync' },
    ],
  },
  { id: 'credentials', label: 'Credentials' },
];
</script>

<template>
  <N8nTree2 v-model="selected" :items="items" :default-expanded="['workflows']" aria-label="Project files" />
</template>
