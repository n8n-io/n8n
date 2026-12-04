<script setup lang="ts">
import { N8nCodeBlock } from "@n8n/design-system";

const json = JSON.stringify(
  { name: "Example workflow", active: true },
  null,
  2,
);
</script>

<template>
  <div :class="$style.stack">
    <N8nCodeBlock
      :code="json"
      language="json"
      :class="$style.block"
      aria-label="JSON example"
    />
  </div>
</template>

<style module lang="scss">
.stack {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--sm);
  width: 100%;
}
.block {
  background-color: var(--background--surface);
}
</style>
