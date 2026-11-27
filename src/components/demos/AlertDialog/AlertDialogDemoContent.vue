<script setup lang="ts">
import { ref } from 'vue';
import { N8nAlertDialog, N8nButton, N8nText } from '@n8n/design-system';

const open = ref(false);

const workflows = ['Lead enrichment', 'Weekly report', 'Slack alerts'];

function disconnect() {
  open.value = false;
}
</script>

<template>
  <N8nButton label="Disconnect credential" @click="open = true" />
  <N8nAlertDialog
    v-model:open="open"
    title="Disconnect Slack account?"
    description="These workflows use this credential. They will fail until you connect a new account."
    action-label="Disconnect"
    action-variant="destructive"
    size="medium"
    @action="disconnect"
  >
    <ul :class="$style.list">
      <li v-for="workflow in workflows" :key="workflow">
        <N8nText size="small">{{ workflow }}</N8nText>
      </li>
    </ul>
  </N8nAlertDialog>
</template>

<style module lang="scss">
.list {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--3xs);
  margin: 0;
  padding-left: var(--spacing--md);
}
</style>
