<script setup lang="ts">
import { ref } from 'vue';
import { N8nButton, N8nDialog, N8nDialogBody, N8nText } from '@n8n/design-system';

const open = ref(false);
</script>

<template>
  <N8nButton label="Preview image" @click="open = true" />
  <N8nDialog v-model:open="open" aria-label="Image preview" size="large">
    <N8nDialogBody>
      <div :class="$style.preview">
        <N8nText color="text-light">invoice-2024-03.png</N8nText>
      </div>
    </N8nDialogBody>
  </N8nDialog>
</template>

<style module lang="scss">
.preview {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 240px;
  border-radius: var(--radius);
  background-color: var(--color--background);
}
</style>
