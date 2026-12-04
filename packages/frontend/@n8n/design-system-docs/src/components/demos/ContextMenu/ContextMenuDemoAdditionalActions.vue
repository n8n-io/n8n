<script setup lang="ts">
import { ref } from "vue";
import {
  N8nButton,
  N8nContextMenu,
  N8nDialog,
  N8nDialogBody,
  N8nDialogDescription,
  N8nDialogFooter,
  N8nIcon,
  N8nIconButton,
  N8nText,
  type ContextMenuNode,
} from "@n8n/design-system";

type Skill = { id: string; label: string; description: string };

const skills: Skill[] = [
  {
    id: "component-library",
    label: "Component Library",
    description: "Uses the design system components and their documented props.",
  },
  {
    id: "design-principles",
    label: "Design Principles",
    description: "Follows the team's principles for layout, copy, and accessibility.",
  },
  {
    id: "ux-patterns",
    label: "UX Patterns",
    description: "Applies common patterns for forms, menus, and empty states.",
  },
];

const activeSkill = ref<Skill | null>(null);
const isDialogOpen = ref(false);

function openSkill(skill: Skill) {
  activeSkill.value = skill;
  isDialogOpen.value = true;
}

function closeSkill() {
  isDialogOpen.value = false;
}

const contextItems: ContextMenuNode[] = [
  { type: "item", id: "open", label: "Open", icon: { type: "icon", value: "external-link" } },
  { type: "item", id: "rename", label: "Rename", icon: { type: "icon", value: "pencil" } },
  { type: "item", id: "duplicate", label: "Duplicate", icon: { type: "icon", value: "copy" } },
  {
    type: "group",
    id: "danger",
    children: [
      {
        type: "item",
        id: "remove",
        label: "Remove",
        icon: { type: "icon", value: "trash-2" },
        variant: "destructive",
      },
    ],
  },
];
</script>

<template>
  <section :class="$style.card">
    <div :class="$style.header">
      <N8nText bold>Skills</N8nText>
      <N8nText step="sm" color="text-base">How this agent handles specific tasks</N8nText>
    </div>
    <ul :class="$style.skills">
      <li v-for="skill in skills" :key="skill.id">
        <N8nContextMenu :id="`context-menu-skill-${skill.id}`" :items="contextItems">
          <template #trigger>
            <button type="button" :class="$style.chip" @click="openSkill(skill)">
              <N8nIcon icon="book-open" size="small" />
              {{ skill.label }}
            </button>
          </template>
        </N8nContextMenu>
      </li>
      <li>
        <N8nIconButton variant="ghost" icon="plus" aria-label="Add skill" />
      </li>
    </ul>
  </section>
  <N8nDialog v-model:open="isDialogOpen" :header="activeSkill?.label" size="medium">
    <N8nDialogBody>
      <N8nDialogDescription>{{ activeSkill?.description }}</N8nDialogDescription>
    </N8nDialogBody>
    <N8nDialogFooter>
      <div :class="$style.footer">
        <N8nButton variant="destructive" icon="trash-2" label="Remove" @click="closeSkill" />
        <div :class="$style.footerActions">
          <N8nButton variant="outline" icon="copy" label="Duplicate" @click="closeSkill" />
          <N8nButton variant="outline" icon="pencil" label="Rename" @click="closeSkill" />
          <N8nButton icon="external-link" label="Open" @click="closeSkill" />
        </div>
      </div>
    </N8nDialogFooter>
  </N8nDialog>
</template>

<style module>
.card {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--sm);
  width: 100%;
  padding: var(--spacing--md);
  border: var(--border);
  border-radius: var(--radius--lg);
  background-color: var(--background--surface);
}

.header {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--4xs);
}

.skills {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--spacing--2xs);
  margin: 0;
  padding: 0;
  list-style: none;
}

.chip {
  display: inline-flex;
  align-items: center;
  gap: var(--spacing--3xs);
  padding: var(--spacing--3xs) var(--spacing--sm);
  border: var(--border);
  border-radius: var(--radius--full);
  background: transparent;
  color: var(--text-color);
  font-size: var(--font-size--sm);
  cursor: pointer;
}

.chip:hover,
.chip:focus-visible,
.chip[data-state="open"] {
  background-color: var(--background--hover);
}

.footer {
  display: flex;
  justify-content: space-between;
  gap: var(--spacing--xs);
  width: 100%;
}

.footerActions {
  display: flex;
  gap: var(--spacing--2xs);
}
</style>
