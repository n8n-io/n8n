<script setup lang="ts">
import { N8nButton, N8nHoverCard, N8nText } from "@n8n/design-system";
</script>

<template>
  <N8nHoverCard side="top" max-width="18rem">
    <template #trigger>
      <N8nButton variant="outline" label="Publish" />
    </template>
    <template #content>
      <N8nText tag="p" step="xs" color="text-base" class="content">
        Publishing makes this workflow run on its trigger.
        <a href="https://docs.n8n.io/workflows/components/nodes/" target="_blank" rel="noopener noreferrer">
          Learn about publishing
        </a>
      </N8nText>
    </template>
  </N8nHoverCard>
</template>

<style scoped>
.content {
  margin: 0;
  padding: var(--spacing--xs);
}

.content a {
  color: var(--text-color);
  text-decoration: underline;
}
</style>
