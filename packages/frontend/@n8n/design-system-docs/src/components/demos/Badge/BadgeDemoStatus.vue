<script setup lang="ts">
import { N8nBadge, N8nStatusDot } from "@n8n/design-system";
</script>

<template>
  <div :class="$style.row">
    <N8nBadge variant="success" leading-icon="circle-check">Succeeded</N8nBadge>
    <N8nBadge variant="info" leading-icon="info">Queued</N8nBadge>
    <N8nBadge variant="warning" leading-icon="triangle-alert">Needs setup</N8nBadge>
    <N8nBadge variant="danger" leading-icon="circle-x">Failed</N8nBadge>
    <N8nBadge>
      <template #leading>
        <N8nStatusDot variant="success" />
      </template>
      Published
    </N8nBadge>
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
