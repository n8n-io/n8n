<script setup lang="ts">
import { N8nHoverCard, N8nText } from "@n8n/design-system";
</script>

<template>
  <N8nHoverCard side="bottom">
    <template #trigger>
      <a href="#" class="link">@n8n-io</a>
    </template>
    <template #content>
      <div class="content">
        <N8nText step="sm" bold>n8n</N8nText>
        <N8nText step="xs" color="text-base">
          Workflow automation for technical teams.
        </N8nText>
      </div>
    </template>
  </N8nHoverCard>
</template>

<style scoped>
.link {
  color: var(--text-color);
  text-decoration: underline;
}

.content {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--4xs);
  padding: var(--spacing--xs);
}
</style>
