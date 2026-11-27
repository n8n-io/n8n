<script setup lang="ts">
import { N8nBadge, N8nStatusDot, N8nText, N8nIcon } from "@n8n/design-system";

const workflows = [
  { id: 1, name: "Sync CRM contacts", published: true },
  { id: 2, name: "Daily Slack digest", published: false },
  { id: 3, name: "Invoice reminders", published: true },
];
</script>

<template>
  <ul :class="$style.list">
    <li v-for="workflow in workflows" :key="workflow.id" :class="$style.item">
      <div :class="$style.container">
        <N8nIcon icon="workflow" />
        <N8nText bold>{{ workflow.name }}</N8nText>
      </div>
      <N8nBadge v-if="workflow.published" :class="$style.indicator">
        <template #leading>
          <N8nStatusDot variant="success" />
        </template>
        Published
      </N8nBadge>
    </li>
  </ul>
</template>

<style module lang="scss">
.list {
  width: 100%;
  max-width: 420px;
  margin: 0;
  padding: 0;
  list-style: none;
  border: var(--border);
  border-radius: var(--radius--lg);
  background-color: var(--background--surface);
  box-shadow: var(--shadow--xs);
  background-clip: padding-box;
}

.item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: var(--height--xl);
  padding: var(--spacing--xs) var(--spacing--sm);

  .container {
    display: flex;
    align-items: center;
    gap: var(--spacing--xs);
    user-select: none;
  }

  & + & {
    border-top: var(--border);
  }
}

.indicator {
  gap: var(--spacing--3xs);
}
</style>
