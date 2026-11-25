<script setup lang="ts">
import { N8nDropdownMenu, N8nIcon, N8nIconButton, N8nText } from "@n8n/design-system";

const items = [
  { id: "rename", label: "Rename", icon: { type: "icon", value: "pencil" } },
  { id: "edit-description", label: "Edit description and tags", icon: { type: "icon", value: "tags" } },
  { id: "favorite", label: "Add to favorites", icon: { type: "icon", value: "star" } },
  { id: "change-owner", label: "Change owner", icon: { type: "icon", value: "corner-down-right" }, divided: true },
  { id: "duplicate", label: "Duplicate", icon: { type: "icon", value: "copy" } },
  { id: "share", label: "Share", icon: { type: "icon", value: "share" } },
  { id: "download", label: "Export as JSON", icon: { type: "icon", value: "arrow-block-up" }, divided: true },
  {
    id: "import",
    label: "Import",
    icon: { type: "icon", value: "arrow-block-down" },
    children: [
      { id: "import-url", label: "From URL", icon: { type: "icon", value: "link" } },
      { id: "import-file", label: "From file", icon: { type: "icon", value: "file" } },
    ],
  },
  { id: "version-history", label: "Version history", icon: { type: "icon", value: "history" }, divided: true },
  { id: "settings", label: "Settings", icon: { type: "icon", value: "settings" } },
  { id: "archive", label: "Archive", icon: { type: "icon", value: "archive" }, destructive: true, divided: true },
] as const;
</script>

<template>
  <div :class="$style.frame">
    <div :class="$style.app">
      <header :class="$style.header">
        <div :class="$style.breadcrumbs">
          <N8nText size="medium" color="text-base" :class="$style.project">
            <N8nIcon icon="user" size="small" />
            Personal
          </N8nText>
          <span :class="$style.separator">/</span>
          <N8nText size="medium" color="text-dark" :class="$style.name">My workflow 2</N8nText>
        </div>
        <N8nDropdownMenu :items="[...items]" placement="bottom-start">
          <template #trigger>
            <N8nIconButton
              variant="ghost"
              size="medium"
              icon="ellipsis"
              icon-size="large"
              aria-label="Workflow actions"
            />
          </template>
        </N8nDropdownMenu>
      </header>
      <div :class="$style.canvas" />
    </div>
  </div>
</template>

<style module lang="scss">
/** Cancel the right and bottom padding of the demo container so the app reaches its edges. */
.frame {
  flex: 1;
  align-self: stretch;
  min-width: 0;
  height: 240px;
  margin-right: calc(var(--spacing--xl) * -1);
  margin-bottom: calc(var(--spacing--xl) * -1);
  overflow: hidden;
  mask-image:
    linear-gradient(to right, #000 75%, transparent),
    linear-gradient(to bottom, #000 70%, transparent);
  mask-composite: intersect;
}

.app {
  width: 1100px;
  height: 100%;
  border-top: var(--border);
  border-left: var(--border);
  border-top-left-radius: var(--radius--lg);
  background-color: var(--color--background--light-3);
  overflow: hidden;
}

.header {
  display: flex;
  align-items: center;
  height: var(--navbar--height, 56px);
  padding: var(--spacing--xs) var(--spacing--md);
  border-bottom: var(--border-width) var(--border-style) var(--color--foreground);
}

.breadcrumbs {
  display: flex;
  align-items: center;
  margin-right: var(--spacing--sm);
}

.project {
  display: flex;
  align-items: center;
  gap: var(--spacing--4xs);
  padding: var(--spacing--3xs) var(--spacing--4xs) var(--spacing--4xs);
}

.separator {
  padding: var(--spacing--3xs) var(--spacing--4xs) var(--spacing--4xs);
  color: var(--color--foreground);
  font-size: var(--font-size--xl);
}

.name {
  padding: var(--spacing--3xs) var(--spacing--4xs) var(--spacing--4xs);
}

.canvas {
  height: 100%;
  background-color: var(--color--background--light-2, var(--color--background));
  background-image: radial-gradient(var(--color--foreground) 1px, transparent 1px);
  background-size: 20px 20px;
}
</style>
