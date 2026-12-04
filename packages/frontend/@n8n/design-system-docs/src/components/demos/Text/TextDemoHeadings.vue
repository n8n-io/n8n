<script setup lang="ts">
import { N8nText } from '@n8n/design-system';
</script>

<template>
  <div class="demo-text">
    <N8nText tag="h2" step="xl" bold>Credentials</N8nText>
    <N8nText tag="p">Credentials let n8n connect to your apps and services.</N8nText>
    <N8nText tag="h3" step="md" bold>Shared with you</N8nText>
    <N8nText tag="p" step="sm" color="text-light">
      Other members of this project can use these credentials.
    </N8nText>
  </div>
</template>

<style scoped>
.demo-text {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--2xs);
  width: 100%;
}

.demo-text > * {
  margin: 0;
}
</style>
