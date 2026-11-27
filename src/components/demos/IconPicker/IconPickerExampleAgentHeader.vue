<script setup lang="ts">
import { ref } from 'vue';
import { N8nIconPicker, N8nInlineTextEdit, type IconOrEmoji } from '@n8n/design-system';

const icon = ref<IconOrEmoji>({ type: 'icon', value: 'sparkles' });
const name = ref('Support triage agent');
</script>

<template>
  <div :class="$style.header">
    <N8nIconPicker
      v-model="icon"
      button-tooltip="Change agent icon"
      button-size="xlarge"
      icons-only
      fallback-icon="bot"
    />
    <N8nInlineTextEdit v-model="name" placeholder="Agent name" max-width="100%" :min-width="96" />
  </div>
</template>

<style module lang="scss">
.header {
  display: flex;
  align-items: center;
  gap: var(--spacing--sm);
}
</style>
