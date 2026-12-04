<script setup lang="ts">
import { ref } from 'vue';
import { N8nSelect2, N8nText } from '@n8n/design-system';

const view = ref('all');

const items = [
  { label: 'All executions', value: 'all' },
  { label: 'Successful', value: 'success' },
  { label: 'Failed', value: 'error' },
  { label: 'Waiting', value: 'waiting' },
];
</script>

<template>
  <div :class="$style.header">
    <N8nText tag="h3" bold>Executions</N8nText>
    <N8nSelect2 v-model="view" :items="items" variant="ghost" size="small" aria-label="Filter executions" />
  </div>
</template>

<style module lang="scss">
.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--spacing--sm);
  width: 100%;
  max-width: 420px;
  padding: var(--spacing--2xs) var(--spacing--sm);
  border-bottom: var(--border);
}
</style>
