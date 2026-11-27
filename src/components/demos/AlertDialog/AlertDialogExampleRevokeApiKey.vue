<script setup lang="ts">
import { ref } from 'vue';
import { N8nAlertDialog, N8nButton, N8nText } from '@n8n/design-system';

const open = ref(false);
const loading = ref(false);
const revoked = ref(false);

/** Simulates a request to the server. */
function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function revokeKey() {
  loading.value = true;
  await wait(1200);
  loading.value = false;
  revoked.value = true;
  open.value = false;
}
</script>

<template>
  <div :class="$style.row">
    <div :class="$style.info">
      <N8nText bold>Production sync</N8nText>
      <N8nText size="small" color="text-light">
        {{ revoked ? 'Revoked' : 'Created 12 March · Expires in 30 days' }}
      </N8nText>
    </div>
    <N8nButton variant="outline" label="Revoke" :disabled="revoked" @click="open = true" />
  </div>
  <N8nAlertDialog
    v-model:open="open"
    title='Revoke "Production sync" API key?'
    description="Workflows, scripts, and integrations using this key will stop working immediately. This can't be undone."
    action-label="Revoke"
    action-variant="destructive"
    :loading="loading"
    size="medium"
    @action="revokeKey"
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
