<script setup lang="ts">
import { ref } from 'vue';
import { N8nCollapsiblePanel } from '@n8n/design-system';

const open = ref(false);
</script>

<template>
  <N8nCollapsiblePanel v-model="open" title="Execution details">
    <p>This workflow ran successfully and processed 12 items.</p>
  </N8nCollapsiblePanel>
</template>
