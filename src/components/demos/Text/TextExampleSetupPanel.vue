<script setup lang="ts">
import { ref } from 'vue';
import { N8nSwitch2, N8nText } from '@n8n/design-system';

const showCompleted = ref(true);
</script>

<template>
  <footer class="footer">
    <N8nText tag="label" size="small" class="toggle-label">
      <N8nSwitch2 v-model="showCompleted" size="small" />
      Show completed steps
    </N8nText>
  </footer>
</template>

<style scoped>
.footer {
  display: flex;
  width: 100%;
  padding-top: var(--spacing--xs);
  border-top: var(--border);
}

.toggle-label {
  display: flex;
  align-items: center;
  gap: var(--spacing--2xs);
  cursor: pointer;
}
</style>
