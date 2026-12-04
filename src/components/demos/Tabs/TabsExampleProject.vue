<script setup lang="ts">
import { ref } from "vue";
import { N8nTabs } from "@n8n/design-system";

const selected = ref("workflows");
const options = [
  { label: "Workflows", value: "workflows" },
  { label: "Credentials", value: "credentials" },
  { label: "Executions", value: "executions" },
  { label: "Variables", value: "variables" },
  { label: "Project settings", value: "settings" },
];
</script>

<template>
  <div :class="$style.frame">
    <N8nTabs v-model="selected" :options="options" show-border />
  </div>
</template>

<style module>
.frame {
  width: 100%;
  min-width: 480px;
}
</style>
