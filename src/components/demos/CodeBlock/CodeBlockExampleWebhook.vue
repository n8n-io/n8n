<script setup lang="ts">
import { N8nCodeBlock, N8nText } from "@n8n/design-system";

const message = JSON.stringify({ input: "Hello" }, null, 2);
const conversation = JSON.stringify({ input: "And tomorrow?", conversation: "<conversation.id>" }, null, 2);
</script>

<template>
  <div :class="$style.content">
    <section :class="$style.section">
      <N8nText size="small" bold>Send a message</N8nText>
      <N8nText size="small" color="text-light">Send a POST request with the user input.</N8nText>
      <N8nCodeBlock :code="message" language="json" :class="$style.block" />
    </section>
    <section :class="$style.section">
      <N8nText size="small" bold>Continue a conversation</N8nText>
      <N8nText size="small" color="text-light">Send the conversation ID from the last response.</N8nText>
      <N8nCodeBlock :code="conversation" language="json" :class="$style.block" />
    </section>
  </div>
</template>

<style module lang="scss">
.content {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--md);
  width: 100%;
}

.section {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--2xs);
}
.block {
  background-color: var(--background--surface);
}
</style>
