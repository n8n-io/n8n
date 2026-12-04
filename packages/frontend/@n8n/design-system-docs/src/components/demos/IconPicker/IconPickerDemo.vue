<script setup lang="ts">
import { ref } from 'vue';
import { N8nIconPicker, type IconOrEmoji } from '@n8n/design-system';

const icon = ref<IconOrEmoji>({ type: 'icon', value: 'smile' });
</script>

<template>
  <N8nIconPicker v-model="icon" button-tooltip="Select a project icon" />
</template>
