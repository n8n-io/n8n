<script setup lang="ts">
import { ref } from 'vue';
import { N8nSelect2, N8nText } from '@n8n/design-system';

const errorWorkflow = ref<string | number | undefined>('alert-on-failure');
const clearCount = ref(0);

const items = [
  { label: 'Alert on failure', value: 'alert-on-failure' },
  { label: 'Post to Slack', value: 'post-to-slack' },
  { label: 'Create Jira ticket', value: 'create-jira-ticket' },
];

/** Count how many times the user removes the value. */
function onClear() {
  clearCount.value += 1;
}
</script>

<template>
  <div :class="$style.field">
    <N8nSelect2
      v-model="errorWorkflow"
      :items="items"
      clearable
      placeholder="No error workflow"
      aria-label="Error workflow"
      size="medium"
      @clear="onClear"
    />
    <N8nText size="small" color="text-light">Cleared {{ clearCount }} times</N8nText>
  </div>
</template>

<style module lang="scss">
.field {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--2xs);
  width: 260px;
}
</style>
