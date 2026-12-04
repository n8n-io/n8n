<script setup lang="ts">
import { ref } from "vue";
import { N8nCodeBlock, N8nText } from "@n8n/design-system";

const apiKey = "n8n_api_3f9a1c7e2b4d";
const copyCount = ref(0);

/** Counts each copy so the demo shows the copy event. */
function onCopy() {
  copyCount.value += 1;
}
</script>

<template>
  <div :class="$style.stack">
    <N8nCodeBlock
      :code="apiKey"
      :class="$style.block"
      aria-label="API key"
      @copy="onCopy"
    />
    <N8nCodeBlock
      :code="apiKey"
      :copyable="false"
      :class="$style.block"
      aria-label="API key without copy"
    />
    <N8nText size="small" color="text-light"
      >Copied {{ copyCount }} times</N8nText
    >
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
