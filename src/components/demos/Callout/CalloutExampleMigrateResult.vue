<script setup lang="ts">
import { N8nCallout } from "@n8n/design-system";
</script>

<template>
  <div :class="$style.stack">
    <N8nCallout theme="success" icon="circle-check">
      "Customer sync" was migrated and saved as a new version.
    </N8nCallout>
    <N8nCallout theme="warning">
      Review 1 change before you publish this version.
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
</style>
