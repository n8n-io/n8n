<script setup lang="ts">
import { N8nIconButton, N8nTooltip } from "@n8n/design-system";
</script>

<template>
  <div :class="$style.row">
    <N8nTooltip content="Edit">
      <N8nIconButton icon="pencil" variant="ghost" aria-label="Edit" />
    </N8nTooltip>
    <N8nTooltip content="Duplicate">
      <N8nIconButton icon="copy" variant="ghost" aria-label="Duplicate" />
    </N8nTooltip>
    <N8nTooltip content="Delete">
      <N8nIconButton icon="trash-2" variant="ghost" aria-label="Delete" />
    </N8nTooltip>
  </div>
</template>

<style module>
.row {
  display: flex;
  gap: var(--spacing--4xs);
}
</style>
