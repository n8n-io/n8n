<script setup lang="ts">
import { N8nButton, N8nTooltip } from "@n8n/design-system";
</script>

<template>
  <N8nTooltip content="Only project admins can publish workflows">
    <N8nButton variant="solid" disabled focusable-when-disabled>Publish</N8nButton>
  </N8nTooltip>
</template>
