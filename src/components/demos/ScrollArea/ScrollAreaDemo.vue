<script setup lang="ts">
import { N8nScrollArea } from '@n8n/design-system';
</script>

<template>
  <N8nScrollArea max-height="180px" type="auto">
    <ol class="runs" aria-label="Recent workflow runs">
      <li v-for="run in 20" :key="run">Run {{ run }}: completed successfully</li>
    </ol>
  </N8nScrollArea>
</template>

<style scoped>
.runs {
  margin: 0;
  padding: var(--spacing--lg);
}
.runs li {
  padding-block: var(--spacing--xs);
}
</style>
