<script setup lang="ts">
import { N8nButton } from "@n8n/design-system";
</script>

<template>
  <div class="demo-row">
    <N8nButton size="xsmall" label="xsmall" />
    <N8nButton size="small" label="small" />
    <N8nButton size="medium" label="medium" />
    <N8nButton size="large" label="large" />
    <N8nButton size="xlarge" label="xlarge" />
  </div>
</template>

<style scoped>
.demo-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--spacing--sm);
}
</style>
