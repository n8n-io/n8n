<script setup lang="ts">
import { ref } from 'vue';
import { N8nInput, N8nInputLabel, N8nText } from '@n8n/design-system';

const MAX_LENGTH = 200;

const notes = ref('');
const prompt = ref('Summarize the new support tickets from today.');
</script>

<template>
  <div :class="$style.stack">
    <N8nInputLabel input-name="textarea-demo-notes" label="Notes">
      <N8nInput
        id="textarea-demo-notes"
        v-model="notes"
        type="textarea"
        :rows="4"
        :maxlength="MAX_LENGTH"
      />
      <N8nText size="small" color="text-light">{{ notes.length }} / {{ MAX_LENGTH }}</N8nText>
    </N8nInputLabel>
    <N8nInputLabel input-name="textarea-demo-prompt" label="Prompt">
      <N8nInput
        id="textarea-demo-prompt"
        v-model="prompt"
        type="textarea"
        :autosize="{ minRows: 2, maxRows: 6 }"
      />
    </N8nInputLabel>
  </div>
</template>

<style module lang="scss">
.stack {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--md);
  width: 320px;
}
</style>
