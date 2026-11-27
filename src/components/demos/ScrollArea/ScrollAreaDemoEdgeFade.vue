<script setup lang="ts">
import { N8nScrollArea, N8nText } from "@n8n/design-system";

const fades = ["top", "bottom", "y"] as const;
</script>

<template>
  <div :class="$style.grid">
    <div v-for="fade in fades" :key="fade" :class="$style.column">
      <N8nText size="small" bold>edge-fade="{{ fade }}"</N8nText>
      <N8nScrollArea :edge-fade="fade" type="auto" max-height="140px" :class="$style.container">
        <ul :class="$style.list">
          <li v-for="item in 12" :key="item">Workflow {{ item }}</li>
        </ul>
      </N8nScrollArea>
    </div>
    <div :class="$style.column">
      <N8nText size="small" bold>--scroll-area--fade-size</N8nText>
      <N8nScrollArea edge-fade="y" type="auto" max-height="140px" :class="[$style.container, $style.deep]">
        <ul :class="$style.list">
          <li v-for="item in 12" :key="item">Workflow {{ item }}</li>
        </ul>
      </N8nScrollArea>
    </div>
  </div>
</template>

<style module>
.grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--spacing--sm);
  width: 100%;
}
.column {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--2xs);
}
.container {
  background-color: var(--background--surface);
  border: 1px solid var(--border-color);
  border-radius: var(--radius--sm);
}
.deep {
  --scroll-area--fade-size: var(--spacing--2xl);
}
.list {
  margin: 0;
  padding: var(--spacing--2xs) var(--spacing--sm);
  list-style: none;
  font-size: var(--font-size--2xs);
}
.list li {
  padding-block: var(--spacing--4xs);
}
</style>
