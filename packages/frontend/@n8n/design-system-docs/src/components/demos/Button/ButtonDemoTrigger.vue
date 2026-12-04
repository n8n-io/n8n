<script setup lang="ts">
import {
  N8nButton,
  N8nDropdownMenu,
  N8nPopover,
  N8nText,
  type DropdownMenuItemProps,
} from "@n8n/design-system";

const items: DropdownMenuItemProps<string>[] = [
  { id: "workflow", label: "Workflow", icon: { type: "icon", value: "workflow" } },
  { id: "credential", label: "Credential", icon: { type: "icon", value: "key-round" } },
  { id: "data-table", label: "Data table", icon: { type: "icon", value: "table" } },
];
</script>

<template>
  <div class="demo-row">
    <N8nDropdownMenu :items="items" placement="bottom-start">
      <template #trigger>
        <N8nButton variant="outline" icon="plus" label="Create" />
      </template>
    </N8nDropdownMenu>

    <N8nPopover width="240px">
      <template #trigger>
        <N8nButton variant="ghost" icon="info" label="Details" />
      </template>
      <template #content>
        <div class="popover-content">
          <N8nText tag="p" step="sm" color="text-base">
            Last updated 3 weeks ago by Robin.
          </N8nText>
        </div>
      </template>
    </N8nPopover>
  </div>
</template>

<style scoped>
.demo-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--spacing--sm);
}

.popover-content {
  padding: var(--spacing--xs);
}
</style>
