<script setup lang="ts">
import { ref } from 'vue';
import { N8nSwitch2 } from '@n8n/design-system';

const parameters = ref([
  { name: 'ignoreResponseCode', label: 'Never error', value: false },
  { name: 'allowUnauthorizedCerts', label: 'Ignore SSL issues', value: true },
  { name: 'fullResponse', label: 'Include response headers and status', value: false },
]);
</script>

<template>
  <div :class="$style.panel">
    <N8nSwitch2
      v-for="parameter in parameters"
      :id="`switch-node-parameters-${parameter.name}`"
      :key="parameter.name"
      v-model="parameter.value"
      :label="parameter.label"
      size="small"
    />
  </div>
</template>

<style module lang="scss">
.panel {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--xs);
  width: 100%;
  padding: var(--spacing--sm);
  border: var(--border);
  border-radius: var(--radius--lg);
  background-color: var(--color--background--light-3);
}
</style>
