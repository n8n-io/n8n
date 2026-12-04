<script setup lang="ts">
import { N8nButton, N8nHoverCard, N8nIcon, N8nText } from "@n8n/design-system";
</script>

<template>
  <N8nHoverCard side="bottom" align="end">
    <template #trigger>
      <N8nButton
        variant="ghost"
        size="medium"
        icon="circle-help"
        icon-only
        aria-label="Documentation"
        href="https://blog.n8n.io/introducing-n8n-agents/"
        target="_blank"
      />
    </template>
    <template #content>
      <a
        href="https://blog.n8n.io/introducing-n8n-agents/"
        target="_blank"
        rel="noopener noreferrer"
        :class="$style.link"
      >
        <N8nText step="sm" :class="$style.title">
          Documentation
          <N8nIcon icon="arrow-up-right" size="small" />
        </N8nText>
        <N8nText step="xs" color="text-base">
          Learn how to build, test, and publish agents.
        </N8nText>
      </a>
    </template>
  </N8nHoverCard>
</template>

<style module>
.link {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--4xs);
  padding: var(--spacing--xs);
  border-radius: var(--radius--xs);
  color: var(--text-color);
  text-decoration: none;
}

.link:hover,
.link:focus-visible {
  background-color: var(--background--hover);
}

.title {
  display: flex;
  align-items: center;
  gap: var(--spacing--4xs);
}
</style>
