<script setup lang="ts">
import { ref } from "vue";
import {
  N8nDropdownMenu,
  N8nButton,
  type DropdownMenuItemProps,
} from "@n8n/design-system";

const items: DropdownMenuItemProps<string>[] = [
  { id: "rename", label: "Rename", icon: { type: "icon", value: "pencil" } },
  {
    id: "edit-description-and-tags",
    label: "Edit description and tags",
    icon: { type: "icon", value: "tags" },
  },
  { id: "favorite", label: "Favorite", icon: { type: "icon", value: "star" } },
  {
    id: "duplicate",
    label: "Duplicate",
    icon: { type: "icon", value: "copy" },
    divided: true,
  },
  {
    id: "export-json",
    label: "Export JSON",
    icon: { type: "icon", value: "upload" },
    divided: true,
  },
  {
    id: "import",
    label: "Import",
    icon: { type: "icon", value: "download" },
    children: [
      { id: "import-from-file", label: "From file" },
      { id: "import-from-url", label: "From URL" },
    ],
  },
  {
    id: "version-history",
    label: "Version history",
    icon: { type: "icon", value: "history" },
    divided: true,
  },
  {
    id: "settings",
    label: "Settings",
    icon: { type: "icon", value: "settings" },
  },
  {
    id: "production-checklist",
    label: "Production checklist",
    icon: { type: "icon", value: "list-checks" },
  },
  {
    id: "archive",
    label: "Archive",
    icon: { type: "icon", value: "archive" },
    destructive: true,
    divided: true,
  },
];

function onAction(id: string) {
  /** @select passes the id so you can route your actions */
  switch (id) {
    case "archive":
      return window.alert("Are you sure?");
    // More actions
    default:
      return window.alert(
        `You clicked ${items.find((i) => i.id === id)?.label ?? "An Action"}`,
      );
  }
}
</script>

<template>
  <N8nDropdownMenu
    :items="items"
    aria-label="Workflow actions"
    @select="onAction"
    placement="bottom-start"
  >
    <template #trigger>
      <N8nButton icon-only icon="ellipsis" variant="outline" />
    </template>
  </N8nDropdownMenu>
</template>
