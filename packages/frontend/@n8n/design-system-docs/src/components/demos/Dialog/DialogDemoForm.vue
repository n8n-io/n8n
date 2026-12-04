<script setup lang="ts">
import { ref } from 'vue';
import {
  N8nButton,
  N8nDialog,
  N8nDialogBody,
  N8nDialogFooter,
  N8nInput,
  N8nInputLabel,
} from '@n8n/design-system';

const open = ref(false);
const name = ref('My workflow');

/** Puts focus on the first input when the dialog opens. */
function onOpenAutoFocus(event: Event) {
  event.preventDefault();
  document.getElementById('dialog-demo-name')?.focus();
}

/** Saves the name and closes the dialog. */
function onSubmit() {
  open.value = false;
}
</script>

<template>
  <N8nButton label="Rename workflow" @click="open = true" />
  <N8nDialog
    v-model:open="open"
    header="Rename workflow"
    size="small"
    @open-auto-focus="onOpenAutoFocus"
  >
    <form novalidate @submit.prevent="onSubmit">
      <N8nDialogBody>
        <N8nInputLabel label="Name" input-name="dialog-demo-name">
          <N8nInput id="dialog-demo-name" v-model="name" />
        </N8nInputLabel>
      </N8nDialogBody>
      <N8nDialogFooter>
        <N8nButton variant="outline" label="Cancel" @click="open = false" />
        <N8nButton type="submit" label="Save" :disabled="!name.trim()" />
      </N8nDialogFooter>
    </form>
  </N8nDialog>
</template>
