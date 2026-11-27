<script setup lang="ts">
import { ref } from 'vue';
import { N8nButton, N8nInput, N8nText } from '@n8n/design-system';

const name = ref('');
const error = ref('');

/** Shows an error when the user saves without a name. */
function save() {
  error.value = name.value.trim() ? '' : 'Enter a name for the workflow.';
}
</script>

<template>
  <div class="demo-text">
    <N8nText tag="label" for="workflow-name" step="sm" bold>Workflow name</N8nText>
    <N8nInput id="workflow-name" v-model="name" placeholder="My workflow" />
    <N8nText v-if="error" step="sm" color="danger" role="alert">{{ error }}</N8nText>
    <div>
      <N8nButton @click="save">Save</N8nButton>
    </div>
  </div>
</template>

<style scoped>
.demo-text {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--2xs);
  width: 100%;
  max-width: 320px;
}
</style>
