<script setup lang="ts">
import { N8nIcon, N8nSpinner, N8nText } from "@n8n/design-system";

const items = [
  { id: "1", label: "Search the web", status: "success" },
  { id: "2", label: "Read Google Sheet", status: "running" },
  { id: "3", label: "Send Slack message", status: "error" },
] as const;
</script>

<template>
  <ul :class="$style.list">
    <li v-for="item in items" :key="item.id" :class="$style.item">
      <span :class="$style.icon">
        <N8nSpinner v-if="item.status === 'running'" />
        <N8nIcon v-else-if="item.status === 'error'" icon="circle-x" color="danger" />
        <N8nIcon v-else icon="circle-check" color="success" />
      </span>
      <N8nText size="small">{{ item.label }}</N8nText>
    </li>
  </ul>
</template>

<style module lang="scss">
.list {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--2xs);
  margin: 0;
  padding: 0;
  list-style: none;
}

.item {
  display: flex;
  align-items: center;
  gap: var(--spacing--xs);
  padding: var(--spacing--2xs) var(--spacing--xs);
  border: var(--border);
  border-radius: var(--radius);
}

.icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: var(--spacing--md);
}
</style>
