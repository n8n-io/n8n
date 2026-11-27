<script setup lang="ts">
import { N8nSpinner, N8nText } from "@n8n/design-system";
</script>

<template>
  <div :class="$style.column">
    <div :class="$style.row">
      <N8nSpinner size="small" />
      <N8nText size="small">Loading...</N8nText>
    </div>
    <div :class="$style.row" role="status">
      <N8nSpinner type="dots" size="small" />
      <N8nText size="small">Saving workflow...</N8nText>
    </div>
  </div>
</template>

<style module lang="scss">
.column {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--sm);
}

.row {
  display: flex;
  align-items: center;
  gap: var(--spacing--2xs);
}
</style>
