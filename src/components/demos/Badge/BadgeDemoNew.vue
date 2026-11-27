<script setup lang="ts">
import { N8nNewBadge, N8nPreviewBadge } from "@n8n/design-system";
</script>

<template>
  <div :class="$style.row">
    <N8nNewBadge />
    <N8nPreviewBadge />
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
