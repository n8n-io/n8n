<script setup lang="ts">
import { N8nScrollArea } from "@n8n/design-system";
</script>

<template>
  <N8nScrollArea
    max-height="180px"
    edge-fade="y"
    type="auto"
    :class="$style.container"
  >
    <ul :class="$style.runs" aria-label="Recent workflow runs">
      <li v-for="run in 20" :key="run">
        Run {{ run }}: completed successfully
      </li>
    </ul>
  </N8nScrollArea>
</template>

<style module>
.container {
  background-color: var(--background--surface);
  border: 1px solid var(--border-color);
  background-clip: padding-box;
  box-shadow: var(--shadow--xs);
  border-radius: var(--radius--sm);
  overflow: hidden;
}
.runs {
  margin: 0;
  padding-inline: var(--spacing--lg);
}
.runs li {
  padding-block: var(--spacing--xs);
}
</style>
