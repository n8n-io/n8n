<script setup lang="ts">
import { N8nContextMenu, N8nIcon, type ContextMenuNode } from "@n8n/design-system";

const items: ContextMenuNode[] = [
  {
    type: "item",
    id: "add_to_chat",
    label: "Add node to chat",
    icon: { type: "icon", value: "sparkles" },
    shortcut: { altKey: true, keys: ["I"] },
  },
  {
    type: "group",
    id: "node",
    children: [
      { type: "item", id: "open", label: "Open...", shortcut: { keys: ["↵"] } },
      { type: "item", id: "execute", label: "Execute step" },
      { type: "item", id: "rename", label: "Rename", shortcut: { keys: ["Space"] } },
      { type: "item", id: "replace", label: "Replace", shortcut: { keys: ["R"] } },
      { type: "item", id: "toggle_activation", label: "Deactivate", shortcut: { keys: ["D"] } },
      { type: "item", id: "toggle_pin", label: "Pin", shortcut: { keys: ["P"] }, disabled: true },
      { type: "item", id: "copy", label: "Copy", shortcut: { metaKey: true, keys: ["C"] } },
      {
        type: "item",
        id: "duplicate",
        label: "Duplicate",
        shortcut: { metaKey: true, keys: ["D"] },
      },
    ],
  },
  {
    type: "group",
    id: "layout",
    children: [
      {
        type: "item",
        id: "tidy_up",
        label: "Tidy up workflow",
        shortcut: { shiftKey: true, altKey: true, keys: ["T"] },
      },
    ],
  },
  {
    type: "group",
    id: "structure",
    children: [
      {
        type: "item",
        id: "extract_sub_workflow",
        label: "Convert node to sub-workflow",
        shortcut: { altKey: true, keys: ["X"] },
      },
      {
        type: "item",
        id: "group",
        label: "Group node",
        shortcut: { metaKey: true, keys: ["G"] },
        disabled: true,
      },
    ],
  },
  {
    type: "group",
    id: "selection",
    children: [
      { type: "item", id: "select_all", label: "Select all", shortcut: { metaKey: true, keys: ["A"] } },
      { type: "item", id: "deselect_all", label: "Clear selection" },
    ],
  },
  {
    type: "group",
    id: "danger",
    children: [{ type: "item", id: "delete", label: "Delete", shortcut: { keys: ["Del"] } }],
  },
];
</script>

<template>
  <div :class="$style.canvas">
    <N8nContextMenu id="context-menu-example-canvas-node" :items="items">
      <template #trigger>
        <div :class="$style.node" tabindex="0" aria-label="If node">
          <div :class="$style.box">
            <N8nIcon icon="split" :size="32" />
          </div>
          <span :class="$style.label">If</span>
        </div>
      </template>
    </N8nContextMenu>
  </div>
</template>

<style module>
.canvas {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 320px;
  background-color: var(--canvas--color--background);
  background-image: radial-gradient(var(--canvas--dot--color) 1px, transparent 1px);
  background-size: 20px 20px;
  border-radius: var(--radius);
}

.node {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--spacing--3xs);
  border-radius: var(--radius--lg);
}

.node:focus-visible {
  outline: none;
}

.node:focus-visible .box {
  border-color: var(--canvas--color--selected);
}

.box {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100px;
  height: 100px;
  border: 2px solid var(--border-color);
  border-radius: var(--radius--lg);
  background-color: var(--background--surface);
  color: var(--text-color--subtle);
}

.label {
  font-size: var(--font-size--sm);
  font-weight: var(--font-weight--bold);
  color: var(--canvas--label--color, var(--text-color));
}
</style>
