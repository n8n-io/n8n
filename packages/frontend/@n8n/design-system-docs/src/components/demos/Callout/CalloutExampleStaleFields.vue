<script setup lang="ts">
import { N8nButton, N8nCallout } from "@n8n/design-system";
</script>

<template>
  <N8nCallout theme="info" iconless :class="$style.callout">
    Refresh to see the updated fields
    <template #trailingContent>
      <N8nButton variant="outline" size="xsmall" icon="refresh-cw">
        Refresh
      </N8nButton>
    </template>
  </N8nCallout>
</template>

<style module lang="scss">
.callout {
  width: 100%;
  max-width: 420px;
}
</style>
