<script setup lang="ts">
import { N8nIcon, N8nText } from '@n8n/design-system';
</script>

<template>
  <div class="example">
    <N8nText tag="p" size="small" bold>Options</N8nText>
    <N8nText size="small" color="danger" class="notice">
      <N8nIcon icon="triangle-alert" size="xsmall" />
      Could not load the parameters.
    </N8nText>
  </div>
</template>

<style scoped>
.example {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--2xs);
  width: 100%;
}

.example > p {
  margin: 0;
}

.notice {
  display: flex;
  align-items: center;
  gap: var(--spacing--4xs);
}
</style>
