<script setup lang="ts">
import { N8nBadge, N8nNewBadge } from "@n8n/design-system";
</script>

<template>
  <div :class="$style.row">
    <N8nBadge size="xsmall">Read only</N8nBadge>
    <N8nNewBadge size="xsmall" />
    <N8nBadge size="xsmall" variant="success">Active</N8nBadge>
  </div>
</template>

<style module lang="scss">
.row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--spacing--xs);
}
</style>
