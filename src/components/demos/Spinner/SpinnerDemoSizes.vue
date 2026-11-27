<script setup lang="ts">
import { N8nSpinner, N8nText } from "@n8n/design-system";

const sizes = ["xsmall", "small", "medium", "large", "xlarge", "xxlarge"] as const;
</script>

<template>
  <div :class="$style.row">
    <div v-for="size in sizes" :key="size" :class="$style.item">
      <N8nSpinner :size="size" />
      <N8nText size="small" color="text-light">{{ size }}</N8nText>
    </div>
  </div>
</template>

<style module lang="scss">
.row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--spacing--lg);
}

.item {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--spacing--2xs);
}
</style>
