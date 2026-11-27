<script setup lang="ts">
import { N8nSpinner, N8nText } from "@n8n/design-system";
</script>

<template>
  <div :class="$style.wrapper" role="status">
    <N8nSpinner type="ring" />
    <N8nText size="small" color="text-light">Loading workflow...</N8nText>
  </div>
</template>

<style module lang="scss">
.wrapper {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--spacing--sm);
  width: 100%;
  min-height: 240px;
  background-color: var(--color--background--light-2);
}
</style>
