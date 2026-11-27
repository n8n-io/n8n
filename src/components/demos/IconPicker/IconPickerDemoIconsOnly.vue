<script setup lang="ts">
import { ref } from 'vue';
import { N8nIconPicker, type IconOrEmoji } from '@n8n/design-system';

const icon = ref<IconOrEmoji>({ type: 'icon', value: 'bot' });
</script>

<template>
  <N8nIconPicker
    v-model="icon"
    button-tooltip="Change agent icon"
    button-size="xlarge"
    icons-only
    fallback-icon="bot"
  />
</template>
