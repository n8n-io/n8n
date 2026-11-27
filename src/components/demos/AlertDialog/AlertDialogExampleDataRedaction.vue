<script setup lang="ts">
import { ref } from 'vue';
import { N8nAlertDialog, N8nSwitch2, N8nText } from '@n8n/design-system';

const enforced = ref(false);
const showEnableDialog = ref(false);
const showDisableDialog = ref(false);
const isSaving = ref(false);

/** Simulates a request to the server. */
function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Opens a confirmation instead of changing the setting at once. */
function onToggle(value: boolean) {
  if (value) {
    showEnableDialog.value = true;
  } else {
    showDisableDialog.value = true;
  }
}

async function save(value: boolean) {
  isSaving.value = true;
  await wait(1200);
  enforced.value = value;
  isSaving.value = false;
  showEnableDialog.value = false;
  showDisableDialog.value = false;
}

function confirmEnable() {
  void save(true);
}

function confirmDisable() {
  void save(false);
}
</script>

<template>
  <div :class="$style.row">
    <div :class="$style.info">
      <N8nText bold>Enforce data redaction</N8nText>
      <N8nText size="small" color="text-light">
        Redact execution data for all workflows on this instance.
      </N8nText>
    </div>
    <N8nSwitch2
      :model-value="enforced"
      aria-label="Enforce data redaction"
      @update:model-value="onToggle"
    />
  </div>
  <N8nAlertDialog
    :open="showEnableDialog"
    title="Enable data redaction enforcement"
    description="Redact execution data for production executions, or manual and production executions. This will apply to all workflows. New workflows will also inherit this setting."
    action-label="Enable"
    :loading="isSaving"
    size="medium"
    @action="confirmEnable"
    @update:open="showEnableDialog = $event"
  />
  <N8nAlertDialog
    :open="showDisableDialog"
    title="Disable data redaction enforcement"
    description="Redaction will no longer be enforced across this instance. Workflows will fall back to their own redaction settings."
    action-label="Disable"
    :loading="isSaving"
    size="medium"
    @action="confirmDisable"
    @update:open="showDisableDialog = $event"
  />
</template>

<style module lang="scss">
.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--spacing--md);
  width: 100%;
  max-width: 480px;
}

.info {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--4xs);
}
</style>
