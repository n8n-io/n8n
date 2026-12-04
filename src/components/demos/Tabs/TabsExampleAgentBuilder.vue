<script setup lang="ts">
import { ref } from "vue";
import { N8nTabs } from "@n8n/design-system";
import type { TabOptions } from "@n8n/design-system";

type AgentTab = "agent" | "knowledge" | "sessions" | "settings";

const selected = ref<AgentTab>("agent");
const options: Array<TabOptions<AgentTab>> = [
  { label: "Agent", value: "agent" },
  { label: "Knowledge", value: "knowledge" },
  {
    label: "Sessions",
    value: "sessions",
    icon: "circle-alert",
    iconColor: "danger",
    tooltip: "2 executions failed",
  },
  { label: "Settings", value: "settings" },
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
