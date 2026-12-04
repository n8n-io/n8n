<script setup lang="ts">
import { ref } from "vue";
import {
  N8nButton,
  N8nDialog,
  N8nDialogBody,
  N8nTabs,
  N8nText,
} from "@n8n/design-system";

const open = ref(false);
const tab = ref("general");

const tabs = [
  { label: "General", value: "general" },
  { label: "Sharing", value: "sharing" },
  { label: "History", value: "history" },
];
</script>

<template>
  <N8nButton label="Workflow settings" @click="open = true" />
  <N8nDialog v-model:open="open" header="Workflow settings" size="large">
    <N8nDialogBody :class="$style.body">
      <N8nTabs v-model="tab" :options="tabs" show-border />
      <div :class="$style.panel">
        <N8nText v-if="tab === 'general'"
          >The workflow runs in the project time zone.</N8nText
        >
        <N8nText v-else-if="tab === 'sharing'"
          >Only the project members can see this workflow.</N8nText
        >
        <N8nText v-else>The workflow has 12 saved versions.</N8nText>
      </div>
    </N8nDialogBody>
  </N8nDialog>
</template>

<style module lang="scss">
.panel {
  min-height: var(--height--5xl, 8rem);
  padding: var(--spacing--md);
}
.body {
  padding: 0;
}
</style>
