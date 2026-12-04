<script setup lang="ts">
import { N8nButton, N8nTooltip } from "@n8n/design-system";

const placements = ["top", "right", "bottom", "left"] as const;
</script>

<template>
  <div :class="$style.row">
    <N8nTooltip
      v-for="placement in placements"
      :key="placement"
      :placement="placement"
      :content="`Placement: ${placement}`"
    >
      <N8nButton variant="outline">{{ placement }}</N8nButton>
    </N8nTooltip>
  </div>
</template>

<style module>
.row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--spacing--xs);
}
</style>
