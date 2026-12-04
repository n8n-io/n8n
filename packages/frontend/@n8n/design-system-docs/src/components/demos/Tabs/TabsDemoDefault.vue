<script setup lang="ts">
import { ref } from "vue";
import { N8nTabs } from "@n8n/design-system";

const selected = ref("workflows");
const options = [
  { label: "Workflows", value: "workflows" },
  { label: "Credentials", value: "credentials" },
  { label: "Executions", value: "executions" },
];
</script>

<template>
  <N8nTabs v-model="selected" :options="options" />
</template>
