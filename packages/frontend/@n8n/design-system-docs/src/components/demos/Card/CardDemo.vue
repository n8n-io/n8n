<script setup lang="ts">
import { N8nCard } from '@n8n/design-system';
</script>

<template>
  <N8nCard>
    <template #header><strong>Daily sales report</strong></template>
    <p>Send a summary of new orders to the sales team each morning.</p>
    <template #footer>Runs every day at 09:00</template>
  </N8nCard>
</template>
