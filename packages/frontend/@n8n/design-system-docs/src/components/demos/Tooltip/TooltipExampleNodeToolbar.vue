<script setup lang="ts">
import { N8nIconButton, N8nTooltip } from "@n8n/design-system";

const actions = [
  { icon: "node-play", label: "Execute step" },
  { icon: "node-power", label: "Deactivate" },
  { icon: "node-trash", label: "Delete" },
  { icon: "node-ellipsis", label: "More actions" },
] as const;
</script>

<template>
  <div :class="$style.toolbar" role="toolbar" aria-label="Node actions">
    <N8nTooltip
      v-for="action in actions"
      :key="action.icon"
      placement="top"
      :content="action.label"
    >
      <N8nIconButton
        variant="ghost"
        size="small"
        :icon="action.icon"
        :aria-label="action.label"
      />
    </N8nTooltip>
  </div>
</template>

<style module>
.toolbar {
  display: flex;
  gap: var(--spacing--5xs);
  padding: var(--spacing--5xs);
  border: var(--border);
  border-radius: var(--radius);
  background-color: var(--background--surface);
}
</style>
