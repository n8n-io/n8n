<script setup lang="ts">
import { ref } from 'vue';
import { N8nTabs } from '@n8n/design-system';

const selected = ref('overview');
const options = [
  { label: 'Overview', value: 'overview' },
  { label: 'Executions', value: 'executions' },
];
</script>

<template>
  <div>
    <N8nTabs v-model="selected" :options="options" />
    <p v-if="selected === 'overview'">This workflow sends a daily report.</p>
    <p v-else>The last execution completed successfully.</p>
  </div>
</template>
