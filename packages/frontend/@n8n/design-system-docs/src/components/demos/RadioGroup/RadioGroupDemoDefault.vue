<script setup lang="ts">
import { N8nRadioGroup, N8nRadioGroupItem } from "@n8n/design-system";
</script>

<template>
  <N8nRadioGroup default-value="none" aria-label="Error workflow">
    <N8nRadioGroupItem id="radio-default-none" value="none" label="None" />
    <N8nRadioGroupItem id="radio-default-alerts" value="alerts" label="Send alerts" />
    <N8nRadioGroupItem id="radio-default-retry" value="retry" label="Retry and notify" />
  </N8nRadioGroup>
</template>
