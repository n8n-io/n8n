<script setup lang="ts">
import { N8nButton, N8nCallout } from "@n8n/design-system";
</script>

<template>
  <N8nCallout theme="info" :class="$style.callout">
    A new version of this community node is available.
    <template #trailingContent>
      <N8nButton variant="outline" size="xsmall">Update</N8nButton>
    </template>
  </N8nCallout>
</template>

<style module lang="scss">
.callout {
  width: 100%;
  max-width: 420px;
}
</style>
