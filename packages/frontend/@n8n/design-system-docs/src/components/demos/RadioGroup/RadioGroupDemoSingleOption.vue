<script setup lang="ts">
import { ref } from "vue";
import { N8nRadioGroup, N8nRadioGroupItem } from "@n8n/design-system";

const order = ref("v1");
</script>

<template>
  <div :class="$style.stack">
    <span id="radio-demo-order" :class="$style.title">Execution order</span>
    <N8nRadioGroup v-model="order" aria-labelledby="radio-demo-order">
      <N8nRadioGroupItem
        id="radio-single-v0"
        value="v0"
        label="v0 (legacy)"
        description="Runs the first node of each branch, then the second node of each branch."
      />
      <N8nRadioGroupItem
        id="radio-single-v1"
        value="v1"
        label="v1 (recommended)"
        description="Runs each branch in turn, from top to bottom."
      />
    </N8nRadioGroup>
  </div>
</template>

<style module lang="scss">
.stack {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--xs);
}

.title {
  font-size: var(--font-size--sm);
  font-weight: var(--font-weight--bold);
}
</style>
