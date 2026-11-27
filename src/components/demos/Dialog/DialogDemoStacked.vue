<script setup lang="ts">
import { ref } from 'vue';
import {
  N8nButton,
  N8nDialog,
  N8nDialogBody,
  N8nDialogDescription,
  N8nDialogFooter,
} from '@n8n/design-system';

const open = ref(false);
const confirmOpen = ref(false);

/** Closes both dialogs after the user confirms. */
function onConfirm() {
  confirmOpen.value = false;
  open.value = false;
}
</script>

<template>
  <N8nButton label="Edit credential" @click="open = true" />
  <N8nDialog v-model:open="open" header="Slack account" size="medium">
    <N8nDialogBody>
      <N8nDialogDescription>3 workflows use this credential.</N8nDialogDescription>
    </N8nDialogBody>
    <N8nDialogFooter>
      <N8nButton variant="destructive" label="Delete" @click="confirmOpen = true" />
    </N8nDialogFooter>
  </N8nDialog>
  <N8nDialog v-model:open="confirmOpen" header="Delete credential?" size="small" stacked>
    <N8nDialogBody>
      <N8nDialogDescription>The 3 workflows that use it will stop working.</N8nDialogDescription>
    </N8nDialogBody>
    <N8nDialogFooter>
      <N8nButton variant="outline" label="Cancel" @click="confirmOpen = false" />
      <N8nButton variant="destructive" label="Delete" @click="onConfirm" />
    </N8nDialogFooter>
  </N8nDialog>
</template>
