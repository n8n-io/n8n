<script setup lang="ts">
import { ref } from 'vue';
import type { DialogSize } from '@n8n/design-system';
import {
  N8nButton,
  N8nDialog,
  N8nDialogBody,
  N8nDialogDescription,
} from '@n8n/design-system';

const sizes: DialogSize[] = ['small', 'medium', 'large', 'xlarge', '2xlarge', 'fit', 'full', 'cover'];

const open = ref(false);
const size = ref<DialogSize>('medium');

/** Opens the dialog with the selected size. */
function openWithSize(value: DialogSize) {
  size.value = value;
  open.value = true;
}
</script>

<template>
  <div :class="$style.buttons">
    <N8nButton
      v-for="item in sizes"
      :key="item"
      variant="outline"
      :label="item"
      @click="openWithSize(item)"
    />
  </div>
  <N8nDialog v-model:open="open" :header="`Size: ${size}`" :size="size">
    <N8nDialogBody>
      <N8nDialogDescription>Select a size that fits the content.</N8nDialogDescription>
    </N8nDialogBody>
  </N8nDialog>
</template>

<style module lang="scss">
.buttons {
  display: flex;
  flex-wrap: wrap;
  gap: var(--spacing--2xs);
}
</style>
