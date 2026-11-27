<script setup lang="ts">
import { N8nCopyInput, N8nIconButton, N8nInputLabel, N8nTooltip } from '@n8n/design-system';

const webhookUrl = 'https://example.app.n8n.cloud/webhook/orders';
</script>

<template>
  <div class="field">
    <N8nInputLabel label="Webhook URL" />
    <N8nCopyInput
      :value="webhookUrl"
      label="Webhook URL"
      size="medium"
      copy-label="Copy URL"
      copied-label="URL copied"
    >
      <template #actions>
        <N8nTooltip content="Open URL in new tab">
          <N8nIconButton
            icon="external-link"
            variant="ghost"
            size="small"
            :href="webhookUrl"
            target="_blank"
            aria-label="Open URL in new tab"
          />
        </N8nTooltip>
      </template>
    </N8nCopyInput>
  </div>
</template>

<style scoped>
.field {
  display: grid;
  gap: var(--spacing--3xs);
  width: 100%;
  max-width: 420px;
}
</style>
