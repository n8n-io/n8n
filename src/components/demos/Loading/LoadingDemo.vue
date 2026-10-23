<script setup lang="ts">
import { N8nLoading2 } from '@n8n/design-system';
</script>

<template>
  <div class="demo-loading" role="status" aria-label="Loading workflow details">
    <N8nLoading2 variant="p" :rows="3" :loading="true" :animated="false" />
  </div>
</template>

<style scoped>
.demo-loading {
  width: 100%;
}
</style>
