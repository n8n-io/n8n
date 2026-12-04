<script setup lang="ts">
import { N8nSpinner } from '@n8n/design-system';
</script>

<template>
  <div class="demo-spinner">
    <div class="demo-spinner__example">
      <N8nSpinner />
      <span>Grid (default)</span>
    </div>
    <div class="demo-spinner__example">
      <N8nSpinner type="dots" />
      <span>Dots</span>
    </div>
    <div class="demo-spinner__example">
      <N8nSpinner type="ring" />
      <span>Ring</span>
    </div>
  </div>
</template>

<style scoped>
.demo-spinner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--spacing--xl);
}

.demo-spinner__example {
  display: flex;
  align-items: center;
  gap: var(--spacing--xs);
}
</style>
