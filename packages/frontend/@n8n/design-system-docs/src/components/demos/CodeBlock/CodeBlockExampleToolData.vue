<script setup lang="ts">
import { N8nCodeBlock, N8nText } from "@n8n/design-system";

const output = JSON.stringify(
  {
    status: 200,
    data: [
      { id: 1, email: "ana@example.com", plan: "pro" },
      { id: 2, email: "ben@example.com", plan: "starter" },
    ],
  },
  null,
  2,
);
</script>

<template>
  <div :class="$style.tool">
    <N8nText size="small" color="text-light">Output</N8nText>
    <N8nCodeBlock :code="output" language="json" :class="$style.block" />
  </div>
</template>

<style module lang="scss">
.tool {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--3xs);
  width: 100%;
}
.block {
  background-color: var(--background--surface);
}
</style>
