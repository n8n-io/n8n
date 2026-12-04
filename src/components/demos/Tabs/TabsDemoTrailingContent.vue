<script setup lang="ts">
import { ref } from "vue";
import { N8nTabs } from "@n8n/design-system";
import type { TabOptions } from "@n8n/design-system";

const selected = ref("general");
const options: Array<TabOptions<string>> = [
  { label: "General", value: "general" },
  {
    label: "Credentials",
    value: "credentials",
    icon: "triangle-alert",
    iconPosition: "right",
    iconColor: "warning",
    tooltip: "One credential is not set up",
  },
  { label: "Sharing", value: "sharing" },
];
</script>

<template>
  <N8nTabs v-model="selected" :options="options" />
</template>
