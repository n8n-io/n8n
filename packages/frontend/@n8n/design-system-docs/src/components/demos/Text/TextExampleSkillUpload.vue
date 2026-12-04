<script setup lang="ts">
import { ref } from 'vue';
import { N8nButton, N8nText } from '@n8n/design-system';

const fileError = ref('');

/** Simulates an upload of a file that has no SKILL.md. */
function upload() {
  fileError.value = 'The folder must contain a SKILL.md file.';
}
</script>

<template>
  <div class="example">
    <div class="actions">
      <N8nButton variant="outline" @click="upload">Import folder</N8nButton>
      <N8nButton variant="outline" @click="upload">Import SKILL.md</N8nButton>
    </div>
    <N8nText v-if="fileError" size="small" color="danger" role="alert">
      {{ fileError }}
    </N8nText>
    <N8nText size="small" color="text-base">
      You can also write the skill yourself.
    </N8nText>
  </div>
</template>

<style scoped>
.example {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--xs);
  width: 100%;
}

.actions {
  display: flex;
  gap: var(--spacing--2xs);
}
</style>
