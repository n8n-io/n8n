<script setup lang="ts">
import { ref } from "vue";
import { N8nMenuItem, N8nText, type IMenuItem } from "@n8n/design-system";

const items: IMenuItem[] = [
  { id: "mcp", label: "Instance-level MCP", icon: "mcp" },
  { id: "assistant", label: "Assistant", icon: "sparkle" },
  { id: "agents", label: "Agents", icon: "robot", preview: true },
  { id: "context", label: "Context", icon: "brain", preview: true },
  { id: "chat", label: "Chat", icon: "message-circle", new: true },
];

const activeId = ref("agents");

/** Marks the clicked menu item as active. */
function selectItem(id: string) {
  activeId.value = id;
}
</script>

<template>
  <nav :class="$style.menu" aria-label="AI settings">
    <N8nText size="small" color="text-light" :class="$style.heading">AI</N8nText>
    <N8nMenuItem
      v-for="item in items"
      :key="item.id"
      :item="item"
      :active="activeId === item.id"
      @click="selectItem(item.id)"
    />
  </nav>
</template>

<style module lang="scss">
@use "@n8n/design-system/css/mixins/mixins" as mixins;

.menu {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--5xs);
  width: 240px;
  padding: var(--spacing--lg) var(--spacing--xs);
  background: var(--background--surface);
  border-inline: var(--border);
  @include mixins.scroll-mask(y, var(--spacing--lg));
}

.heading {
  padding: var(--spacing--3xs) var(--spacing--3xs) var(--spacing--2xs);
}
</style>
