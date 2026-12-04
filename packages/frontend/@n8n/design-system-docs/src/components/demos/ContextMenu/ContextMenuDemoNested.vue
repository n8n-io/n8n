<script setup lang="ts">
import { N8nContextMenu, type ContextMenuNode } from "@n8n/design-system";

const items: ContextMenuNode[] = [
  { type: "item", id: "open", label: "Open", icon: { type: "icon", value: "external-link" } },
  {
    type: "submenu",
    id: "move",
    label: "Move to",
    icon: { type: "icon", value: "folder" },
    children: [
      { type: "item", id: "personal", label: "Personal" },
      { type: "item", id: "marketing", label: "Marketing" },
      { type: "item", id: "engineering", label: "Engineering" },
    ],
  },
  {
    type: "submenu",
    id: "export",
    label: "Export as",
    icon: { type: "icon", value: "download" },
    children: [
      { type: "item", id: "json", label: "JSON" },
      { type: "item", id: "csv", label: "CSV" },
    ],
  },
];
</script>

<template>
  <N8nContextMenu id="context-menu-nested" :items="items">
    <template #trigger>
      <div class="target" tabindex="0">Right-click here</div>
    </template>
  </N8nContextMenu>
</template>

<style scoped>
.target {
  padding: var(--spacing--lg);
  border: var(--border);
  border-style: dashed;
  border-radius: var(--radius);
  color: var(--text-color--subtle);
}
</style>
