<script setup lang="ts">
import { ref } from 'vue';
import { N8nIconPicker, N8nText, type IconOrEmoji } from '@n8n/design-system';

const icon = ref<IconOrEmoji>({ type: 'icon', value: 'layers', color: '--node--icon--color--purple' });
</script>

<template>
  <div :class="$style.stack">
    <N8nIconPicker v-model="icon" button-tooltip="Select a project icon" show-color-picker />
    <N8nText size="small" color="text-light">
      <code>{{ JSON.stringify(icon) }}</code>
    </N8nText>
  </div>
</template>

<style module lang="scss">
.stack {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--spacing--xs);
}
</style>
