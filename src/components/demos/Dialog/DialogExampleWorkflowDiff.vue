<script setup lang="ts">
import { ref } from 'vue';
import { N8nButton, N8nDialog, N8nDialogBody, N8nText } from '@n8n/design-system';

const open = ref(false);

const before = ['Schedule Trigger', 'HTTP Request', 'Send email'];
const after = ['Schedule Trigger', 'HTTP Request', 'Filter', 'Slack'];
</script>

<template>
  <N8nButton label="Review changes" @click="open = true" />
  <N8nDialog
    v-model:open="open"
    aria-label="Workflow changes"
    size="cover"
    :show-close-button="false"
  >
    <N8nDialogBody>
      <div :class="$style.toolbar">
        <N8nButton variant="ghost" icon="arrow-left" label="Back" @click="open = false" />
        <N8nText bold>Workflow changes</N8nText>
      </div>
      <div :class="$style.columns">
        <section :class="$style.column">
          <N8nText bold>Before</N8nText>
          <N8nText v-for="node in before" :key="node" tag="p" color="text-base">{{ node }}</N8nText>
        </section>
        <section :class="$style.column">
          <N8nText bold>After</N8nText>
          <N8nText v-for="node in after" :key="node" tag="p" color="text-base">{{ node }}</N8nText>
        </section>
      </div>
    </N8nDialogBody>
  </N8nDialog>
</template>

<style module lang="scss">
.toolbar {
  display: flex;
  align-items: center;
  gap: var(--spacing--sm);
  margin-bottom: var(--spacing--md);
}

.columns {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--spacing--md);
}

.column {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--2xs);
  padding: var(--spacing--sm);
  border: var(--border);
  border-radius: var(--radius);
}
</style>
