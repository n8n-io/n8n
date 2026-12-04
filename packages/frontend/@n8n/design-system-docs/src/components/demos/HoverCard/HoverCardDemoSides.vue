<script setup lang="ts">
import { N8nButton, N8nHoverCard, N8nText } from "@n8n/design-system";

const sides = ["top", "right", "bottom", "left"] as const;
</script>

<template>
  <div class="sides">
    <N8nHoverCard v-for="side in sides" :key="side" :side="side">
      <template #trigger>
        <N8nButton variant="outline" :label="side" />
      </template>
      <template #content>
        <N8nText tag="p" step="xs" class="content">Shown on the {{ side }}</N8nText>
      </template>
    </N8nHoverCard>
  </div>
</template>

<style scoped>
.sides {
  display: flex;
  flex-wrap: wrap;
  gap: var(--spacing--xs);
}

.content {
  margin: 0;
  padding: var(--spacing--xs);
}
</style>
