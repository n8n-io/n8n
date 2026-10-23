<script setup lang="ts">
import { N8nButton } from '@n8n/design-system';
</script>

<template>
  <div class="demo-row">
    <N8nButton variant="brand" label="Primary" />
    <N8nButton variant="solid" label="Solid" />
    <N8nButton variant="ghost" label="Ghost" />
    <N8nButton variant="outline" label="Outline" />
    <N8nButton variant="destructive" label="Destructive" />
    <N8nButton variant="success" label="Success" />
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
