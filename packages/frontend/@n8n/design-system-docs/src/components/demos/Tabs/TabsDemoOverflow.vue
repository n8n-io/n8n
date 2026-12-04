<script setup lang="ts">
import { ref } from "vue";
import { N8nTabs } from "@n8n/design-system";

const selected = ref("parameters");
const options = [
  { label: "Parameters", value: "parameters" },
  { label: "Settings", value: "settings" },
  { label: "Input data", value: "input" },
  { label: "Output data", value: "output" },
  { label: "Pinned data", value: "pinned" },
  { label: "Execution logs", value: "logs" },
  { label: "Documentation", value: "docs" },
];
</script>

<template>
  <div :class="$style.frame">
    <N8nTabs v-model="selected" :options="options" />
  </div>
</template>

<style module>
.frame {
  width: 320px;
}
</style>
