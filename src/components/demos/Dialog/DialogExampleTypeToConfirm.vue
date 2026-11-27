<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  N8nButton,
  N8nDialog,
  N8nDialogBody,
  N8nDialogDescription,
  N8nDialogFooter,
  N8nInput,
  N8nInputLabel,
} from '@n8n/design-system';

const keyword = 'delete';
const open = ref(false);
const confirmOpen = ref(false);
const typed = ref('');
const canConfirm = computed(() => typed.value.trim() === keyword);

/** Opens the confirmation with an empty field. */
function openConfirm() {
  typed.value = '';
  confirmOpen.value = true;
}

/** Deletes the credential and closes both dialogs. */
function onConfirm() {
  if (!canConfirm.value) return;
  confirmOpen.value = false;
  open.value = false;
}
</script>

<template>
  <N8nButton label="Open credential" @click="open = true" />
  <N8nDialog v-model:open="open" header="Postgres account" size="large">
    <N8nDialogBody>
      <N8nDialogDescription>Connected to db.internal:5432 as n8n_user.</N8nDialogDescription>
    </N8nDialogBody>
    <N8nDialogFooter>
      <N8nButton variant="destructive" label="Delete" @click="openConfirm" />
    </N8nDialogFooter>
  </N8nDialog>
  <N8nDialog v-model:open="confirmOpen" header="Delete credential" size="medium" stacked>
    <N8nDialogBody>
      <N8nDialogDescription>
        12 workflows use this credential. They will fail on their next run.
      </N8nDialogDescription>
      <N8nInputLabel :label="`Type '${keyword}' to confirm`">
        <N8nInput v-model="typed" @keyup.enter="onConfirm" />
      </N8nInputLabel>
    </N8nDialogBody>
    <N8nDialogFooter>
      <N8nButton variant="outline" label="Cancel" @click="confirmOpen = false" />
      <N8nButton
        variant="destructive"
        label="Delete credential"
        :disabled="!canConfirm"
        @click="onConfirm"
      />
    </N8nDialogFooter>
  </N8nDialog>
</template>
