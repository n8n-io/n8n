<script setup lang="ts">
import { ref } from 'vue';
import { N8nButton, N8nPopover } from '@n8n/design-system';

const open = ref(false);
</script>

<template>
  <N8nPopover v-model:open="open">
    <template #trigger>
      <N8nButton label="Schedule details" />
    </template>
    <template #content="{ close }">
      <div class="details">
        <p>This workflow runs every day at 09:00 UTC.</p>
        <N8nButton label="Got it" @click="close" />
      </div>
    </template>
  </N8nPopover>
</template>

<style scoped>
.details {
  padding: var(--spacing--sm);
}
</style>
