<script setup lang="ts">
import { N8nButton, N8nDropdownMenu, N8nIcon } from "@n8n/design-system";

const items = [
  { id: "rename", label: "Rename", icon: { type: "icon", value: "pencil" } },
  {
    id: "duplicate",
    label: "Duplicate",
    icon: { type: "icon", value: "copy" },
  },
  { id: "archive", label: "Archive", icon: { type: "icon", value: "archive" } },
  {
    id: "trash",
    label: "Move to Trash",
    icon: { type: "icon", value: "trash-2" },
    destructive: true,
    divided: true,
  },
] as const;
</script>

<template>
  <N8nDropdownMenu :items="[...items]" placement="bottom-start">
    <template #trigger
      ><N8nButton variant="outline" label="Agent actions"
    /></template>
    <template #footer>
      <ul :class="$style.sessionMetadata">
        <li><N8nIcon icon="bolt-filled" :size="12" />Preview</li>
        <li :class="$style.metrics">
          <span>1,250 tokens · $0.01</span>
          <span> • </span>2.4s
        </li>
        <li>Last message sent yesterday at 1:36 PM</li>
      </ul>
    </template>
  </N8nDropdownMenu>
</template>

<style module lang="scss">
.metrics {
  font-variant-numeric: tabular-nums;
}

.sessionMetadata {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--4xs);
  padding: var(--spacing--xs);
  border-top: var(--border);
  color: var(--text-color--subtler);
  font-size: var(--font-size--xs);
  list-style: none;

  li {
    display: flex;
    align-items: center;
    gap: var(--spacing--3xs);
    margin: 0;
    user-select: none;
  }
}
</style>
