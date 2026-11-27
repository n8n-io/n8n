<script setup lang="ts">
import { N8nDropdownMenu, N8nIconButton, N8nText } from "@n8n/design-system";

const items = [
  { id: "rename", label: "Rename", icon: { type: "icon", value: "pencil" } },
  {
    id: "duplicate",
    label: "Duplicate",
    icon: { type: "icon", value: "copy" },
  },
  {
    id: "settings",
    label: "Settings",
    icon: { type: "icon", value: "settings" },
  },
  {
    id: "archive",
    label: "Archive",
    icon: { type: "icon", value: "archive" },
    destructive: true,
    divided: true,
  },
] as const;
</script>

<template>
  <header class="header">
    <N8nDropdownMenu :items="[...items]" placement="bottom-start">
      <template #trigger>
        <N8nIconButton
          variant="outline"
          size="medium"
          icon="ellipsis"
          icon-size="large"
          aria-label="More actions"
        />
      </template>
    </N8nDropdownMenu>
  </header>
</template>

<style scoped>
.header {
  display: flex;
  align-items: center;
  gap: var(--spacing--xs);
}
</style>
