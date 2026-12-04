<script setup lang="ts">
import { nextTick, ref } from "vue";
import { N8nButton, N8nScrollArea } from "@n8n/design-system";

const scrollArea = ref<InstanceType<typeof N8nScrollArea> | null>(null);
const messages = ref([
  "Create a workflow that sends new leads to Slack.",
  "I added a Webhook trigger and a Slack node.",
  "Add a filter for leads from Germany.",
  "I added a Filter node after the trigger.",
  "Now send a weekly summary by email.",
  "I added a Schedule trigger and a Gmail node.",
]);

/** Adds a message and moves the view to the newest message. */
async function addMessage() {
  messages.value.push(`Message ${messages.value.length + 1}: workflow updated.`);
  await nextTick();
  await scrollArea.value?.scrollToBottom({ smooth: true });
}

/** Moves the view to the first message. */
async function goToTop() {
  await scrollArea.value?.scrollToTop({ smooth: true });
}
</script>

<template>
  <div :class="$style.wrapper">
    <N8nScrollArea ref="scrollArea" type="auto" max-height="200px" :class="$style.container">
      <ul :class="$style.messages" aria-label="Chat messages">
        <li v-for="(message, index) in messages" :key="index">{{ message }}</li>
      </ul>
    </N8nScrollArea>
    <div :class="$style.actions">
      <N8nButton variant="outline" size="small" @click="goToTop">Scroll to top</N8nButton>
      <N8nButton size="small" @click="addMessage">Add message</N8nButton>
    </div>
  </div>
</template>

<style module>
.wrapper {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--sm);
  width: 100%;
  max-width: 420px;
}
.container {
  background-color: var(--background--surface);
  border: 1px solid var(--border-color);
  border-radius: var(--radius--sm);
}
.messages {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--xs);
  margin: 0;
  padding: var(--spacing--sm);
  list-style: none;
  font-size: var(--font-size--sm);
}
.actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--spacing--2xs);
}
</style>
