<script setup lang="ts">
import { N8nBadge } from "@n8n/design-system";
</script>

<template>
  <div :class="$style.row">
    <N8nBadge leading-icon="user">Personal</N8nBadge>
    <N8nBadge leading-icon="layers">Marketing</N8nBadge>
    <N8nBadge variant="filled" leading-icon="lock">Read only</N8nBadge>
    <N8nBadge variant="filled" leading-icon="archive">Archived</N8nBadge>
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
