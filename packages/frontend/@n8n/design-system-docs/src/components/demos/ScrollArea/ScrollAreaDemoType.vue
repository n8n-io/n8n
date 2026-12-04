<script setup lang="ts">
import { N8nScrollArea, N8nText } from "@n8n/design-system";

const types = ["hover", "auto", "always", "scroll"] as const;
</script>

<template>
  <div :class="$style.grid">
    <div v-for="type in types" :key="type" :class="$style.column">
      <N8nText size="small" bold>type="{{ type }}"</N8nText>
      <N8nScrollArea :type="type" max-height="140px" :class="$style.container">
        <ul :class="$style.list">
          <li v-for="item in 12" :key="item">Execution {{ item }}</li>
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
