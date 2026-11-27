<script setup lang="ts">
import { ref } from 'vue';
import { N8nButton, N8nIconPicker, N8nInput, type IconOrEmoji } from '@n8n/design-system';

interface Prompt {
  icon?: IconOrEmoji;
  text: string;
}

const DEFAULT_PROMPT_ICON: IconOrEmoji = { type: 'icon', value: 'message-circle' };

const prompts = ref<Prompt[]>([
  { icon: { type: 'emoji', value: '📊' }, text: 'Summarize last week\'s failed executions' },
  { text: 'Draft a reply to the latest support ticket' },
]);

/** Store the full icon object for one prompt row. */
function updateIcon(index: number, value: IconOrEmoji | undefined) {
  prompts.value[index].icon = value;
}

/** Remove one prompt row. */
function removePrompt(index: number) {
  prompts.value.splice(index, 1);
}

/** Add an empty prompt row. */
function addPrompt() {
  prompts.value.push({ text: '' });
}
</script>

<template>
  <div :class="$style.container">
    <div v-for="(prompt, index) in prompts" :key="index" :class="$style.row">
      <N8nIconPicker
        :model-value="prompt.icon ?? DEFAULT_PROMPT_ICON"
        button-tooltip="Select a prompt icon"
        @update:model-value="updateIcon(index, $event)"
      />
      <N8nInput v-model="prompt.text" placeholder="Enter a suggested prompt" :class="$style.input" />
      <N8nButton variant="ghost" icon="x" size="small" aria-label="Remove prompt" @click="removePrompt(index)" />
    </div>
    <N8nButton variant="outline" icon="plus" size="small" :class="$style.add" @click="addPrompt">
      Add prompt
    </N8nButton>
  </div>
</template>

<style module lang="scss">
.container {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--2xs);
  width: 100%;
  max-width: 480px;
}

.row {
  display: flex;
  align-items: center;
  gap: var(--spacing--2xs);
}

.input {
  flex: 1;
}

.add {
  align-self: flex-start;
}
</style>
