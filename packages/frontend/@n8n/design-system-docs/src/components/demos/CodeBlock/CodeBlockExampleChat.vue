<script setup lang="ts">
import { N8nCodeBlock, N8nText } from "@n8n/design-system";

const code = `const items = $input.all();

return items.map((item) => ({
  json: { ...item.json, processed: true },
}));`;
</script>

<template>
  <div :class="$style.message">
    <N8nText size="medium"
      >Add a Code node with this JavaScript to mark each item as
      processed:</N8nText
    >
    <N8nCodeBlock :code="code" language="typescript" :class="$style.block" />
  </div>
</template>

<style module lang="scss">
.message {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--xs);
  width: 100%;
}
.block {
  background-color: var(--background--surface);
}
</style>
