<script setup lang="ts">
import { ref } from "vue";
import { N8nButton, N8nIcon, N8nSpinner, N8nText } from "@n8n/design-system";

const isRunning = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;

/** Starts a fake execution that completes after two seconds. */
function runExecution() {
  isRunning.value = true;
  clearTimeout(timer);
  timer = setTimeout(function complete() {
    isRunning.value = false;
  }, 2000);
}
</script>

<template>
  <div :class="$style.row">
    <N8nButton
      variant="outline"
      label="Execute workflow"
      :disabled="isRunning"
      @click="runExecution"
    />
    <span :class="$style.status">
      <N8nSpinner v-if="isRunning" size="small" />
      <N8nIcon v-else icon="circle-check" size="small" color="success" />
      <N8nText size="small">{{ isRunning ? "Running" : "Succeeded" }}</N8nText>
    </span>
  </div>
</template>

<style module lang="scss">
.row {
  display: flex;
  align-items: center;
  gap: var(--spacing--md);
}

.status {
  display: flex;
  align-items: center;
  gap: var(--spacing--2xs);
}
</style>
