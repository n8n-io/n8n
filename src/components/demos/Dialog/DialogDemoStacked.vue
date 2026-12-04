<script setup lang="ts">
import { ref } from "vue";
import {
  N8nAlertDialog,
  N8nButton,
  N8nDialog,
  N8nDialogBody,
  N8nDialogFooter,
  N8nIconButton,
  N8nInput,
  N8nInputLabel,
  N8nTooltip,
} from "@n8n/design-system";

const open = ref(false);
const confirmOpen = ref(false);
const name = ref("Anthropic account");
const apiKey = ref("sk-ant-api03-xxxxxxxxxxxxxxxxxxxxxxxx");

/** Saves the credential and closes the dialog. */
function onSubmit() {
  open.value = false;
}

/** Closes both dialogs after the user confirms the removal. */
function onConfirm() {
  confirmOpen.value = false;
  open.value = false;
}
</script>

<template>
  <N8nButton label="Edit credential" @click="open = true" />
  <N8nDialog v-model:open="open" header="Anthropic account" size="medium">
    <form novalidate @submit.prevent="onSubmit">
      <N8nDialogBody>
        <div :class="$style.form">
          <N8nInputLabel label="Name" input-name="stacked-demo-name" required>
            <N8nInput id="stacked-demo-name" v-model="name" />
          </N8nInputLabel>
          <N8nInputLabel
            label="API key"
            input-name="stacked-demo-api-key"
            required
          >
            <N8nInput
              id="stacked-demo-api-key"
              v-model="apiKey"
              type="password"
            />
          </N8nInputLabel>
        </div>
      </N8nDialogBody>
      <N8nDialogFooter :class="$style.footer">
        <N8nTooltip content="Remove credential">
          <N8nIconButton
            icon="trash-2"
            variant="ghost"
            aria-label="Remove credential"
            @click="confirmOpen = true"
          />
        </N8nTooltip>
        <div :class="$style.actions">
          <N8nButton variant="outline" label="Cancel" @click="open = false" />
          <N8nButton
            type="submit"
            label="Save"
            :disabled="!name.trim() || !apiKey.trim()"
          />
        </div>
      </N8nDialogFooter>
    </form>
  </N8nDialog>
  <!-- Important to add stacked, so dialogs stack properly when teleported -->
  <N8nAlertDialog
    v-model:open="confirmOpen"
    title="Remove credential?"
    description="3 workflows use this credential. They will stop working."
    action-label="Remove"
    action-variant="destructive"
    :stacked="true"
    @action="onConfirm"
  />
</template>

<style module lang="scss">
.form {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--sm);
}

.footer {
  justify-content: space-between;
}

.actions {
  display: flex;
  gap: var(--spacing--2xs);
  margin-left: auto;
}
</style>
