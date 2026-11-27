<script setup lang="ts">
import { N8nButton, N8nText, N8nTooltip } from "@n8n/design-system";
</script>

<template>
  <div :class="$style.row">
    <N8nText>API_BASE_URL</N8nText>
    <div :class="$style.actions">
      <N8nTooltip placement="top" content="Only the instance owner and admins can edit variables">
        <N8nButton variant="outline" size="small" disabled focusable-when-disabled>Edit</N8nButton>
      </N8nTooltip>
      <N8nTooltip placement="top" content="Only the instance owner and admins can delete variables">
        <N8nButton variant="outline" size="small" disabled focusable-when-disabled>Delete</N8nButton>
      </N8nTooltip>
    </div>
  </div>
</template>

<style module>
.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--spacing--lg);
  min-width: 320px;
  padding: var(--spacing--xs) var(--spacing--sm);
  border: var(--border);
  border-radius: var(--radius);
}
.actions {
  display: flex;
  gap: var(--spacing--2xs);
}
</style>
