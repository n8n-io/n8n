<script setup lang="ts">
import { N8nCallout, N8nIconButton } from "@n8n/design-system";
import { ref } from "vue";

const successVisible = ref(true);
</script>

<template>
  <div :class="$style.stack">
    <N8nCallout v-if="successVisible" theme="success" :class="$style.success">
      "Customer sync" was migrated and saved as a new version.
      <template #trailingContent>
        <N8nIconButton
          icon="x"
          variant="ghost"
          size="xsmall"
          icon-size="small"
          aria-label="Dismiss"
          :class="$style.dismiss"
          @click="successVisible = false"
        />
      </template>
    </N8nCallout>
    <N8nCallout theme="warning">No changes to publish</N8nCallout>
    <N8nCallout theme="danger">
      This workflow uses a conflicting webhook path, so you cannot activate it.
    </N8nCallout>
  </div>
</template>

<style module lang="scss">
.stack {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 420px;
  gap: var(--spacing--xs);
}

/** Matches the dismiss icon to the success callout icon. */
.success .dismiss {
  --button--color: var(--callout--icon-color--success);
}
</style>
