<script setup lang="ts">
import { N8nScrollArea, N8nText } from "@n8n/design-system";

const sections = [
  { id: "account", title: "Account", items: ["Personal", "Usage and plan", "Users", "Project roles"] },
  { id: "security", title: "Security", items: ["API", "SSO", "LDAP", "Two-factor authentication"] },
  { id: "instance", title: "Instance", items: ["Environments", "External secrets", "Log streaming", "Workers"] },
  { id: "advanced", title: "Advanced", items: ["Community nodes", "Variables", "Chat", "MCP access"] },
];
</script>

<template>
  <nav :class="$style.sidebar" aria-label="Settings">
    <a href="#" :class="$style.back">Back to overview</a>
    <N8nScrollArea edge-fade="y" :class="$style.scrollArea">
      <div v-for="section in sections" :key="section.id" :class="$style.section">
        <N8nText tag="div" size="small" bold color="text-light" :class="$style.title">
          {{ section.title }}
        </N8nText>
        <a v-for="item in section.items" :key="item" href="#" :class="$style.item">{{ item }}</a>
      </div>
    </N8nScrollArea>
  </nav>
</template>

<style module>
.sidebar {
  display: flex;
  flex-direction: column;
  width: 220px;
  height: 280px;
  background-color: var(--background--surface);
  border: 1px solid var(--border-color);
  border-radius: var(--radius--sm);
}
.back {
  padding: var(--spacing--sm);
  font-size: var(--font-size--sm);
  color: var(--color--text);
  text-decoration: none;
}
.scrollArea {
  flex: 1;
  min-height: 0;
}
.section {
  display: flex;
  flex-direction: column;
  padding: 0 var(--spacing--2xs) var(--spacing--sm);
}
.title {
  padding: var(--spacing--2xs) var(--spacing--xs);
}
.item {
  padding: var(--spacing--3xs) var(--spacing--xs);
  border-radius: var(--radius--sm);
  font-size: var(--font-size--sm);
  color: var(--color--text);
  text-decoration: none;
}
.item:hover,
.item:focus-visible {
  background-color: var(--color--background--light-1);
}
</style>
