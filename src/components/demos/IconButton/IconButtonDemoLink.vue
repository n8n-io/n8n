<script setup lang="ts">
import { N8nIconButton, N8nText } from '@n8n/design-system';
</script>

<template>
  <div class="row">
    <N8nIconButton
      icon="arrow-left"
      variant="ghost"
      href="#icon-button-link"
      aria-label="Back to workflows"
    />
    <N8nText size="medium" color="text-dark">My workflow 2</N8nText>
  </div>
</template>

<style scoped>
.row {
  display: flex;
  align-items: center;
  gap: var(--spacing--2xs);
}
</style>
