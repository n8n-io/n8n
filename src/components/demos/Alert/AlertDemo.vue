<script setup lang="ts">
import { N8nAlert } from '@n8n/design-system';
</script>

<template>
  <N8nAlert
    type="info"
    title="Workflow is inactive"
    description="Activate this workflow to run it on schedule. You can still run it manually."
    :show-icon="true"
  />
</template>
