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

const open = ref(false);
const password = ref('');
const canConfirm = computed(() => password.value.length > 0);

/** Opens the dialog with an empty field. */
function openDialog() {
  password.value = '';
  open.value = true;
}

/** Puts focus on the password field when the dialog opens. */
function onOpenAutoFocus(event: Event) {
  event.preventDefault();
  document.getElementById('example-confirm-password')?.focus();
}

/** Confirms the password and closes the dialog. */
function onSubmit() {
  if (!canConfirm.value) return;
  open.value = false;
}
</script>

<template>
  <N8nButton label="Change email" @click="openDialog" />
  <N8nDialog
    v-model:open="open"
    header="Confirm your password"
    size="medium"
    @open-auto-focus="onOpenAutoFocus"
  >
    <form novalidate @submit.prevent="onSubmit">
      <N8nDialogBody>
        <N8nDialogDescription>
          Enter your current password to change your email address.
        </N8nDialogDescription>
        <N8nInputLabel label="Current password" input-name="example-confirm-password">
          <N8nInput
            id="example-confirm-password"
            v-model="password"
            type="password"
            autocomplete="current-password"
          />
        </N8nInputLabel>
      </N8nDialogBody>
      <N8nDialogFooter>
        <N8nButton variant="outline" label="Cancel" @click="open = false" />
        <N8nButton type="submit" label="Confirm" :disabled="!canConfirm" />
      </N8nDialogFooter>
    </form>
  </N8nDialog>
</template>
